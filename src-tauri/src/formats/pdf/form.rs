//! 양식 (AcroForm): 값 채우기 · 모양 다시 만들기 · 새 필드 · 필드 지우기

use super::draw::{n, Draw};
use super::font::FontBook;
use super::object::{decode_text, nums, Dict, Obj};
use super::write::Store;
use super::{NewField, Rect, Rgb};

/// "12R" · "12R3" → 객체 번호
pub fn parse_id(id: &str) -> Option<u32> {
    id.split('R').next()?.parse().ok()
}

/// 위젯의 필드 (병합 위젯이면 자기, 아니면 부모)
fn field_of(store: &Store, widget: u32) -> u32 {
    let Some(w) = store.get(widget) else { return widget };
    let d = w.as_dict().cloned().unwrap_or_default();
    if d.has("T") {
        return widget;
    }
    match d.get("Parent") {
        Some(Obj::Ref(p, _)) => *p,
        _ => widget,
    }
}

/// 물려받는 값 (FT · Ff · DA · Q · Opt)
fn inherited(store: &Store, num: u32, key: &str) -> Option<Obj> {
    let mut cur = num;
    for _ in 0..16 {
        let o = store.get(cur)?;
        let d = o.as_dict()?;
        if let Some(v) = d.get(key) {
            return Some(store.resolve(v));
        }
        cur = d.get("Parent")?.as_ref()?.0;
    }
    None
}

fn widgets_of(store: &Store, field: u32) -> Vec<u32> {
    let Some(o) = store.get(field) else { return vec![] };
    let d = o.as_dict().cloned().unwrap_or_default();
    match store.dget(&d, "Kids") {
        Obj::Array(k) if !k.is_empty() => k.iter().filter_map(|x| x.as_ref().map(|r| r.0)).collect(),
        _ => vec![field],
    }
}

/// 버튼 위젯의 켜짐 상태 이름
fn on_state(store: &Store, widget: u32) -> Option<Vec<u8>> {
    let w = store.get(widget)?;
    let ap = store.dget(w.as_dict()?, "AP");
    let nn = store.dget(ap.as_dict()?, "N");
    nn.as_dict()?.0.iter().map(|(k, _)| k.clone()).find(|k| k != b"Off")
}

pub fn set_value(store: &mut Store, book: &mut FontBook, widget_id: &str, value: &serde_json::Value) {
    let Some(widget) = parse_id(widget_id) else { return };
    let field = field_of(store, widget);
    let ft = inherited(store, field, "FT").and_then(|o| o.as_name().map(|n| n.to_vec())).unwrap_or_default();
    let ff = inherited(store, field, "Ff").and_then(|o| o.as_int()).unwrap_or(0);
    match ft.as_slice() {
        b"Btn" => {
            if ff & (1 << 16) != 0 {
                return; // 누름 단추
            }
            let radio = ff & (1 << 15) != 0;
            let on = match value {
                serde_json::Value::Bool(b) => *b,
                serde_json::Value::String(s) => s != "Off" && !s.is_empty(),
                _ => false,
            };
            let name = on_state(store, widget).unwrap_or_else(|| b"Yes".to_vec());
            if radio && !on {
                return;
            }
            let v = if on { Obj::Name(name.clone()) } else { Obj::name("Off") };
            update(store, field, |d| d.set("V", v.clone()));
            for w in widgets_of(store, field) {
                let state = if on && (w == widget || on_state(store, w).as_deref() == Some(&name[..])) { Obj::Name(name.clone()) } else { Obj::name("Off") };
                update(store, w, |d| d.set("AS", state.clone()));
            }
        }
        b"Tx" => {
            let s = match value {
                serde_json::Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            update(store, field, |d| d.set("V", Obj::text(&s)));
            for w in widgets_of(store, field) {
                text_appearance(store, book, field, w, &[s.clone()], None);
            }
        }
        b"Ch" => {
            let vals: Vec<String> = match value {
                serde_json::Value::Array(a) => a.iter().map(|x| x.as_str().map(str::to_string).unwrap_or_else(|| x.to_string())).collect(),
                serde_json::Value::String(s) => vec![s.clone()],
                _ => vec![],
            };
            let opts = options(store, field);
            let v = if vals.len() == 1 { Obj::text(&vals[0]) } else { Obj::Array(vals.iter().map(|x| Obj::text(x)).collect()) };
            let idx: Vec<Obj> = vals.iter().filter_map(|v| opts.iter().position(|(e, _)| e == v)).map(Obj::from).collect();
            let combo = ff & (1 << 17) != 0;
            update(store, field, |d| {
                d.set("V", v.clone());
                if !combo && !idx.is_empty() {
                    d.set("I", Obj::Array(idx.clone()));
                } else {
                    d.remove("I");
                }
            });
            for w in widgets_of(store, field) {
                if combo {
                    let shown = vals.first().map(|v| opts.iter().find(|(e, _)| e == v).map(|(_, d)| d.clone()).unwrap_or(v.clone())).unwrap_or_default();
                    text_appearance(store, book, field, w, &[shown], None);
                } else {
                    let lines: Vec<String> = opts.iter().map(|(_, d)| d.clone()).collect();
                    let sel: Vec<usize> = vals.iter().filter_map(|v| opts.iter().position(|(e, _)| e == v)).collect();
                    text_appearance(store, book, field, w, &lines, Some(&sel));
                }
            }
        }
        _ => {}
    }
}

fn update(store: &mut Store, num: u32, f: impl FnOnce(&mut Dict)) {
    if let Some(mut o) = store.get(num) {
        if let Some(d) = o.as_dict_mut() {
            f(d);
            store.set(num, o);
        }
    }
}

/// 선택지 (내보내기 값, 보이는 글자)
fn options(store: &Store, field: u32) -> Vec<(String, String)> {
    let Some(Obj::Array(opt)) = inherited(store, field, "Opt") else { return vec![] };
    opt.iter()
        .map(|o| match store.resolve(o) {
            Obj::Array(p) if p.len() >= 2 => (decode_text(store.resolve(&p[0]).as_str().unwrap_or(&[])), decode_text(store.resolve(&p[1]).as_str().unwrap_or(&[]))),
            Obj::Str(s) => (decode_text(&s), decode_text(&s)),
            _ => (String::new(), String::new()),
        })
        .collect()
}

fn color_of(o: Option<&Obj>) -> Option<Rgb> {
    let v = o?.as_numbers()?;
    match v.len() {
        1 => Some([v[0], v[0], v[0]]),
        3 => Some([v[0], v[1], v[2]]),
        4 => Some([(1.0 - v[0]) * (1.0 - v[3]), (1.0 - v[1]) * (1.0 - v[3]), (1.0 - v[2]) * (1.0 - v[3])]),
        _ => None,
    }
}

/// DA 에서 글자 크기와 색
fn parse_da(da: &str) -> (f64, Rgb) {
    let toks: Vec<&str> = da.split_whitespace().collect();
    let mut size = 0.0;
    let mut color = [0.0, 0.0, 0.0];
    for (i, t) in toks.iter().enumerate() {
        match *t {
            "Tf" if i >= 1 => size = toks[i - 1].parse().unwrap_or(0.0),
            "g" if i >= 1 => {
                let g = toks[i - 1].parse().unwrap_or(0.0);
                color = [g, g, g];
            }
            "rg" if i >= 3 => color = [toks[i - 3].parse().unwrap_or(0.0), toks[i - 2].parse().unwrap_or(0.0), toks[i - 1].parse().unwrap_or(0.0)],
            _ => {}
        }
    }
    (size, color)
}

/// 글자 필드 · 목록 모양 (위젯마다). sel 이 있으면 목록 상자 (고른 줄 칠하기)
fn text_appearance(store: &mut Store, book: &mut FontBook, field: u32, widget: u32, lines: &[String], sel: Option<&[usize]>) {
    let Some(w) = store.get(widget) else { return };
    let Some(wd) = w.as_dict().cloned() else { return };
    let Some(r) = store.dget(&wd, "Rect").as_numbers() else { return };
    if r.len() < 4 {
        return;
    }
    let mk = store.dget(&wd, "MK").as_dict().cloned().unwrap_or_default();
    let rot = mk.get("R").and_then(Obj::as_int).unwrap_or(0).rem_euclid(360);
    let (rw, rh) = ((r[2] - r[0]).abs(), (r[3] - r[1]).abs());
    let (w, h) = if rot == 90 || rot == 270 { (rh, rw) } else { (rw, rh) };
    let da = inherited(store, field, "DA").and_then(|o| o.as_str().map(decode_text)).unwrap_or_else(|| "/Helv 0 Tf 0 g".into());
    let (mut size, color) = parse_da(&da);
    let ff = inherited(store, field, "Ff").and_then(|o| o.as_int()).unwrap_or(0);
    let multiline = ff & (1 << 12) != 0;
    let comb = ff & (1 << 24) != 0;
    let password = ff & (1 << 13) != 0;
    let q = inherited(store, field, "Q").and_then(|o| o.as_int()).unwrap_or(0) as u8;
    let max_len = inherited(store, field, "MaxLen").and_then(|o| o.as_int()).unwrap_or(0);
    let bw = store.dget(&wd, "BS").as_dict().and_then(|b| b.get("W")).and_then(Obj::as_f64).unwrap_or(if mk.has("BC") { 1.0 } else { 0.0 });
    let mut d = Draw::new();
    if let Some(bg) = color_of(mk.get("BG")) {
        d.fill_color(bg);
        d.rect_path([0.0, 0.0, w, h]);
        d.raw("f");
    }
    if let (Some(bc), true) = (color_of(mk.get("BC")), bw > 0.0) {
        d.stroke_color(bc);
        d.line_width(bw);
        d.rect_path([bw / 2.0, bw / 2.0, w - bw / 2.0, h - bw / 2.0]);
        d.raw("S");
    }
    let pad = 2.0 + bw;
    if size <= 0.0 {
        size = if multiline || sel.is_some() { 12.0 } else { ((h - pad * 2.0) * 0.75).clamp(4.0, 12.0) };
    }
    let family = "맑은 고딕";
    d.raw("/Tx BMC");
    d.raw("q");
    d.raw(&format!("{} {} {} {} re W n", n(bw), n(bw), n(w - bw * 2.0), n(h - bw * 2.0)));
    let shown: Vec<String> = lines.iter().map(|l| if password { "•".repeat(l.chars().count()) } else { l.clone() }).collect();
    if let Some(sel) = sel {
        let lh = size * 1.15;
        for (i, l) in shown.iter().enumerate() {
            let top = h - pad - lh * i as f64;
            if sel.contains(&i) {
                d.fill_color([0.6, 0.75, 0.95]);
                d.rect_path([bw, top - lh, w - bw, top]);
                d.raw("f");
            }
            d.text_line(store, book, family, false, false, size, pad, top - size * 0.95, 0, l, color);
        }
    } else if multiline {
        let lh = size * 1.15;
        let mut y = h - pad - size * 0.9;
        for para in shown.join("\n").split('\n') {
            for line in wrap(store, book, family, para, size, w - pad * 2.0) {
                let x = [pad, w / 2.0, w - pad][q.min(2) as usize];
                d.text_line(store, book, family, false, false, size, x, y, q.min(2), &line, color);
                y -= lh;
            }
        }
    } else {
        let text = shown.first().cloned().unwrap_or_default();
        let y = (h - size * 0.72) / 2.0;
        if comb && max_len > 0 {
            let cell = w / max_len as f64;
            for (i, c) in text.chars().enumerate() {
                d.text_line(store, book, family, false, false, size, cell * (i as f64 + 0.5), y, 1, &c.to_string(), color);
            }
        } else {
            let x = [pad, w / 2.0, w - pad][q.min(2) as usize];
            d.text_line(store, book, family, false, false, size, x, y, q.min(2), &text, color);
        }
    }
    d.raw("Q");
    d.raw("EMC");
    let matrix = rot_matrix(rot, w, h);
    let ap = store.add(d.form([0.0, 0.0, w, h], matrix));
    update(store, widget, |x| {
        x.set("AP", Dict::new().with("N", ap.clone()));
    });
}

fn rot_matrix(rot: i64, w: f64, h: f64) -> Option<[f64; 6]> {
    match rot {
        90 => Some([0.0, 1.0, -1.0, 0.0, h, 0.0]),
        180 => Some([-1.0, 0.0, 0.0, -1.0, w, h]),
        270 => Some([0.0, -1.0, 1.0, 0.0, 0.0, w]),
        _ => None,
    }
}

/// 너비에 맞춰 줄 나누기 (낱말 단위, 너무 긴 낱말은 글자 단위)
pub fn wrap(store: &mut Store, book: &mut FontBook, family: &str, text: &str, size: f64, width: f64) -> Vec<String> {
    let mut out = Vec::new();
    let mut line = String::new();
    for word in text.split_inclusive(' ') {
        let candidate = format!("{line}{word}");
        if book.measure(store, family, false, candidate.trim_end(), size) <= width || line.is_empty() {
            if line.is_empty() && book.measure(store, family, false, word.trim_end(), size) > width {
                // 글자 단위
                for c in word.chars() {
                    let t = format!("{line}{c}");
                    if book.measure(store, family, false, &t, size) > width && !line.is_empty() {
                        out.push(std::mem::take(&mut line));
                    }
                    line.push(c);
                }
                continue;
            }
            line = candidate;
        } else {
            out.push(line.trim_end().to_string());
            line = word.to_string();
        }
    }
    out.push(line.trim_end().to_string());
    out
}

// ───── 새 필드 ─────

/// AcroForm 사전 번호 (없으면 만든다)
pub fn acroform(store: &mut Store, root: &mut Dict) -> u32 {
    let existing = root.get("AcroForm").cloned();
    let (num, mut d) = match existing {
        Some(Obj::Ref(n, _)) => (n, store.get(n).and_then(|o| o.as_dict().cloned()).unwrap_or_default()),
        Some(Obj::Dict(d)) => (store.alloc(), d),
        _ => (store.alloc(), Dict::new()),
    };
    if !d.has("Fields") {
        d.set("Fields", Obj::Array(vec![]));
    }
    let mut dr = store.dget(&d, "DR").as_dict().cloned().unwrap_or_default();
    let mut fonts = store.dget(&dr, "Font").as_dict().cloned().unwrap_or_default();
    if !fonts.has("Helv") {
        fonts.set("Helv", Dict::new().with("Type", Obj::name("Font")).with("Subtype", Obj::name("Type1")).with("BaseFont", Obj::name("Helvetica")).with("Encoding", Obj::name("WinAnsiEncoding")));
    }
    if !fonts.has("ZaDb") {
        fonts.set("ZaDb", Dict::new().with("Type", Obj::name("Font")).with("Subtype", Obj::name("Type1")).with("BaseFont", Obj::name("ZapfDingbats")));
    }
    if !fonts.has("HYGo") {
        // 심지 않은 한글 글꼴: Acrobat 에서 고칠 때 쓴다
        let cid = Dict::new()
            .with("Type", Obj::name("Font"))
            .with("Subtype", Obj::name("CIDFontType0"))
            .with("BaseFont", Obj::name("HYGoThic-Medium"))
            .with("CIDSystemInfo", Dict::new().with("Registry", Obj::str("Adobe")).with("Ordering", Obj::str("Korea1")).with("Supplement", 1))
            .with(
                "FontDescriptor",
                Dict::new()
                    .with("Type", Obj::name("FontDescriptor"))
                    .with("FontName", Obj::name("HYGoThic-Medium"))
                    .with("Flags", 4)
                    .with("FontBBox", nums(&[-6.0, -145.0, 1003.0, 880.0]))
                    .with("ItalicAngle", 0)
                    .with("Ascent", 880)
                    .with("Descent", -120)
                    .with("CapHeight", 880)
                    .with("StemV", 93),
            )
            .with("DW", 1000)
            .with("W", Obj::Array(vec![Obj::Int(1), Obj::Int(94), Obj::Int(500)]));
        let cid_ref = store.add(cid);
        fonts.set("HYGo", Dict::new().with("Type", Obj::name("Font")).with("Subtype", Obj::name("Type0")).with("BaseFont", Obj::name("HYGoThic-Medium-UniKS-UCS2-H")).with("Encoding", Obj::name("UniKS-UCS2-H")).with("DescendantFonts", vec![cid_ref]));
    }
    dr.set("Font", fonts);
    d.set("DR", dr);
    if !d.has("DA") {
        d.set("DA", Obj::str("/Helv 0 Tf 0 g"));
    }
    store.set(num, d);
    root.set("AcroForm", Obj::Ref(num, store.generation(num)));
    num
}

fn push_field(store: &mut Store, form: u32, field: Obj) {
    update(store, form, |d| {
        let mut f = d.get("Fields").and_then(Obj::as_array).cloned().unwrap_or_default();
        f.push(field);
        d.set("Fields", Obj::Array(f));
    });
}

/// 새 필드를 만들고 위젯 참조들을 돌려준다 (쪽 Annots 에 넣을 것)
pub fn create(store: &mut Store, book: &mut FontBook, form: u32, f: &NewField, page: Obj, groups: &mut std::collections::HashMap<String, u32>) -> Option<Obj> {
    let r = f.rect;
    let r = [r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3])];
    let (w, h) = (r[2] - r[0], r[3] - r[1]);
    let size = if f.font_size > 0.0 { f.font_size } else { 0.0 };
    let border = f.border.or(Some([0.4, 0.4, 0.4]));
    let mut mk = Dict::new();
    if let Some(b) = border {
        mk.set("BC", nums(&b));
    }
    if let Some(bg) = f.background {
        mk.set("BG", nums(&bg));
    }
    if f.rotation != 0 {
        mk.set("R", f.rotation.rem_euclid(360));
    }
    let mut wd = Dict::new()
        .with("Type", Obj::name("Annot"))
        .with("Subtype", Obj::name("Widget"))
        .with("Rect", nums(&r))
        .with("P", page)
        .with("F", 4)
        .with("BS", Dict::new().with("W", 1).with("S", Obj::name("S")));
    let mut flags = 0i64;
    if f.readonly {
        flags |= 1;
    }
    if f.required {
        flags |= 2;
    }
    let name = if f.name.is_empty() { format!("필드{}", store.alloc()) } else { f.name.clone() };
    match f.kind.as_str() {
        "radio" => {
            let export = if f.export.is_empty() { "선택".to_string() } else { f.export.clone() };
            let exp_name = sanitize_name(&export);
            mk.set("CA", Obj::str("l"));
            wd.set("MK", mk);
            let (on, off) = check_aps(store, w, h, true);
            wd.set("AP", Dict::new().with("N", Dict::new().with(&exp_name, on).with("Off", off)));
            wd.set("AS", Obj::name(if f.checked { &exp_name } else { "Off" }));
            let parent = match groups.get(&name) {
                Some(&p) => p,
                None => {
                    let p = store.alloc();
                    let pd = Dict::new().with("FT", Obj::name("Btn")).with("Ff", flags | (1 << 15) | (1 << 14)).with("T", Obj::text(&name)).with("V", Obj::name("Off")).with("Kids", Obj::Array(vec![]));
                    store.set(p, pd);
                    push_field(store, form, Obj::Ref(p, 0));
                    groups.insert(name.clone(), p);
                    p
                }
            };
            wd.set("Parent", Obj::Ref(parent, 0));
            let wr = store.add(wd);
            update(store, parent, |d| {
                let mut k = d.get("Kids").and_then(Obj::as_array).cloned().unwrap_or_default();
                k.push(wr.clone());
                d.set("Kids", Obj::Array(k));
                if f.checked {
                    d.set("V", Obj::name(&exp_name));
                }
            });
            return Some(wr);
        }
        "checkbox" => {
            mk.set("CA", Obj::str("4"));
            wd.set("MK", mk);
            let (on, off) = check_aps(store, w, h, false);
            wd.set("AP", Dict::new().with("N", Dict::new().with("Yes", on).with("Off", off)));
            wd.set("AS", Obj::name(if f.checked { "Yes" } else { "Off" }));
            wd.set("FT", Obj::name("Btn"));
            wd.set("V", Obj::name(if f.checked { "Yes" } else { "Off" }));
            wd.set("DA", Obj::str("/ZaDb 0 Tf 0 g"));
        }
        "text" | "combo" | "list" => {
            wd.set("MK", mk);
            wd.set("FT", Obj::name(if f.kind == "text" { "Tx" } else { "Ch" }));
            wd.set("DA", Obj::str(&format!("/HYGo {} Tf 0 g", n(size))));
            if f.kind == "text" {
                if f.multiline {
                    flags |= 1 << 12;
                }
                if let Some(m) = f.max_len {
                    wd.set("MaxLen", m);
                }
            } else {
                if f.kind == "combo" {
                    flags |= 1 << 17;
                }
                wd.set("Opt", Obj::Array(f.options.iter().map(|o| Obj::text(o)).collect()));
            }
            if !f.value.is_empty() {
                wd.set("V", Obj::text(&f.value));
            }
        }
        "button" => {
            flags |= 1 << 16;
            mk.set("CA", Obj::text(if f.label.is_empty() { "단추" } else { &f.label }));
            if !mk.has("BG") {
                mk.set("BG", nums(&[0.85, 0.85, 0.85]));
            }
            wd.set("MK", mk.clone());
            wd.set("FT", Obj::name("Btn"));
            wd.set("DA", Obj::str("/HYGo 0 Tf 0 g"));
            wd.set("H", Obj::name("P"));
            let mut d = Draw::new();
            d.fill_color(color_of(mk.get("BG")).unwrap_or([0.85, 0.85, 0.85]));
            d.rect_path([0.0, 0.0, w, h]);
            d.raw("f");
            if let Some(b) = border {
                d.stroke_color(b);
                d.line_width(1.0);
                d.rect_path([0.5, 0.5, w - 0.5, h - 0.5]);
                d.raw("S");
            }
            let s = if size > 0.0 { size } else { (h * 0.5).clamp(6.0, 14.0) };
            d.text_line(store, book, "맑은 고딕", false, false, s, w / 2.0, (h - s * 0.72) / 2.0, 1, if f.label.is_empty() { "단추" } else { &f.label }, [0.0, 0.0, 0.0]);
            let ap = store.add(d.form([0.0, 0.0, w, h], None));
            wd.set("AP", Dict::new().with("N", ap));
        }
        "signature" => {
            wd.set("MK", mk);
            wd.set("FT", Obj::name("Sig"));
            let mut d = Draw::new();
            if let Some(b) = border {
                d.stroke_color(b);
                d.line_width(1.0);
                d.rect_path([0.5, 0.5, w - 0.5, h - 0.5]);
                d.raw("S");
            }
            let ap = store.add(d.form([0.0, 0.0, w, h], None));
            wd.set("AP", Dict::new().with("N", ap));
        }
        _ => return None,
    }
    wd.set("T", Obj::text(&name));
    if flags != 0 {
        wd.set("Ff", flags);
    }
    if !f.tooltip.is_empty() {
        wd.set("TU", Obj::text(&f.tooltip));
    }
    let num = store.alloc();
    store.set(num, wd);
    push_field(store, form, Obj::Ref(num, 0));
    // 글자 · 선택 필드 모양
    match f.kind.as_str() {
        "text" => text_appearance(store, book, num, num, &[f.value.clone()], None),
        "combo" => text_appearance(store, book, num, num, &[f.value.clone()], None),
        "list" => {
            let sel: Vec<usize> = f.options.iter().position(|o| *o == f.value).into_iter().collect();
            text_appearance(store, book, num, num, &f.options, Some(&sel))
        }
        _ => {}
    }
    Some(Obj::Ref(num, 0))
}

fn sanitize_name(s: &str) -> String {
    let t: String = s.chars().filter(|c| !c.is_whitespace() && !"()<>[]{}/%#".contains(*c)).collect();
    if t.is_empty() {
        "On".into()
    } else {
        t
    }
}

/// 확인란 · 라디오 켜짐 / 꺼짐 모양
fn check_aps(store: &mut Store, w: f64, h: f64, radio: bool) -> (Obj, Obj) {
    let mut on = Draw::new();
    let mut off = Draw::new();
    for d in [&mut on, &mut off] {
        d.stroke_color([0.4, 0.4, 0.4]);
        d.fill_color([1.0, 1.0, 1.0]);
        d.line_width(1.0);
        if radio {
            d.ellipse_path([0.5, 0.5, w - 0.5, h - 0.5]);
        } else {
            d.rect_path([0.5, 0.5, w - 0.5, h - 0.5]);
        }
        d.raw("B");
    }
    on.fill_color([0.0, 0.0, 0.0]);
    if radio {
        let r = w.min(h) * 0.25;
        on.ellipse_path([w / 2.0 - r, h / 2.0 - r, w / 2.0 + r, h / 2.0 + r]);
        on.raw("f");
    } else {
        on.stroke_color([0.0, 0.0, 0.0]);
        on.line_width((w.min(h) * 0.12).max(1.0));
        on.raw(&format!("1 J 1 j {} {} m {} {} l {} {} l S", n(w * 0.2), n(h * 0.5), n(w * 0.42), n(h * 0.25), n(w * 0.8), n(h * 0.78)));
    }
    let on = store.add(on.form([0.0, 0.0, w, h], None));
    let off = store.add(off.form([0.0, 0.0, w, h], None));
    (on, off)
}

/// 필드 지우기: 위젯을 쪽 Annots · 필드 트리에서 뺀다. 지운 위젯 번호를 돌려준다.
pub fn remove(store: &mut Store, root: &Dict, widget_id: &str) -> Option<u32> {
    let widget = parse_id(widget_id)?;
    let Some(Obj::Ref(form, _)) = root.get("AcroForm").cloned() else { return Some(widget) };
    let field = field_of(store, widget);
    // 부모의 Kids 에서 빼고, 부모가 비면 부모째
    let target = if field != widget {
        update(store, field, |d| {
            if let Some(Obj::Array(k)) = d.get("Kids").cloned() {
                d.set("Kids", Obj::Array(k.into_iter().filter(|x| x.as_ref().map(|r| r.0) != Some(widget)).collect()));
            }
        });
        let empty = store.get(field).and_then(|o| o.as_dict().and_then(|d| d.get("Kids").and_then(Obj::as_array).map(|k| k.is_empty()))).unwrap_or(false);
        if empty {
            field
        } else {
            widget
        }
    } else {
        widget
    };
    update(store, form, |d| {
        if let Some(Obj::Array(f)) = d.get("Fields").cloned() {
            d.set("Fields", Obj::Array(f.into_iter().filter(|x| x.as_ref().map(|r| r.0) != Some(target)).collect()));
        }
    });
    Some(widget)
}

pub fn rect_of(o: &Obj) -> Option<Rect> {
    let v = o.as_numbers()?;
    (v.len() >= 4).then(|| [v[0], v[1], v[2], v[3]])
}
