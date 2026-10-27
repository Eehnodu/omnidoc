//! 쪽 내용 스트림: 읽기 · 쓰기 · 가리기 적용 (영역 안 글자 · 그림 · 선을 실제로 지운다) · 워터마크 같은 꾸밈 지우기

use super::object::{write_obj, Dict, Obj};
use super::parse::{Lexer, Tok};

#[derive(Clone, Debug)]
pub struct Op {
    pub args: Vec<Obj>,
    pub op: Vec<u8>,
    /// 인라인 그림 (BI … ID 데이터 EI) 의 데이터
    pub inline: Option<Vec<u8>>,
}

pub fn parse_ops(data: &[u8]) -> Vec<Op> {
    let mut lx = Lexer::new(data, 0);
    let mut ops = Vec::new();
    let mut args: Vec<Obj> = Vec::new();
    loop {
        let t = lx.next();
        match t {
            Tok::Eof => break,
            Tok::Word(w) => {
                match w.as_slice() {
                    b"true" => args.push(Obj::Bool(true)),
                    b"false" => args.push(Obj::Bool(false)),
                    b"null" => args.push(Obj::Null),
                    b"BI" => {
                        // 인라인 그림 사전
                        let mut d = Dict::new();
                        loop {
                            let k = lx.next();
                            match k {
                                Tok::Name(n) => {
                                    let v = lx.object().unwrap_or(Obj::Null);
                                    d.0.push((n, v));
                                }
                                Tok::Word(x) if x == b"ID" => break,
                                Tok::Eof => break,
                                _ => {}
                            }
                        }
                        let start = lx.pos + 1;
                        let mut end = start;
                        // EI 앞뒤가 공백인 곳
                        while end + 2 <= data.len() {
                            if &data[end..end + 2] == b"EI" && (end == 0 || super::parse::is_white(data[end - 1])) && data.get(end + 2).is_none_or(|&c| super::parse::is_white(c)) {
                                break;
                            }
                            end += 1;
                        }
                        let img = data[start.min(data.len())..end.saturating_sub(1).max(start).min(data.len())].to_vec();
                        lx.pos = (end + 2).min(data.len());
                        ops.push(Op { args: vec![Obj::Dict(d)], op: b"BI".to_vec(), inline: Some(img) });
                        args.clear();
                    }
                    _ => {
                        ops.push(Op { args: std::mem::take(&mut args), op: w, inline: None });
                    }
                }
            }
            Tok::Int(v) => args.push(Obj::Int(v)),
            Tok::Real(v) => args.push(Obj::Real(v)),
            Tok::Str(s) => args.push(Obj::Str(s)),
            Tok::Name(n) => args.push(Obj::Name(n)),
            Tok::ArrOpen => {
                lx.pos -= 1;
                if let Some(o) = lx.object() {
                    args.push(o);
                }
            }
            Tok::DictOpen => {
                lx.pos -= 2;
                if let Some(o) = lx.object() {
                    args.push(o);
                }
            }
            Tok::ArrClose | Tok::DictClose => {}
        }
    }
    ops
}

pub fn write_ops(ops: &[Op]) -> Vec<u8> {
    let mut out = Vec::new();
    for o in ops {
        if let Some(img) = &o.inline {
            out.extend_from_slice(b"BI");
            if let Some(Obj::Dict(d)) = o.args.first() {
                for (k, v) in &d.0 {
                    out.push(b' ');
                    write_obj(&mut out, &Obj::Name(k.clone()));
                    out.push(b' ');
                    write_obj(&mut out, v);
                }
            }
            out.extend_from_slice(b" ID ");
            out.extend_from_slice(img);
            out.extend_from_slice(b"\nEI\n");
            continue;
        }
        for a in &o.args {
            write_obj(&mut out, a);
            out.push(b' ');
        }
        out.extend_from_slice(&o.op);
        out.push(b'\n');
    }
    out
}

// ───── 행렬 ─────

pub type M = [f64; 6];
pub const ID: M = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

pub fn mul(a: &M, b: &M) -> M {
    [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]]
}

pub fn apply(m: &M, x: f64, y: f64) -> (f64, f64) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

fn mat(args: &[Obj]) -> Option<M> {
    if args.len() < 6 {
        return None;
    }
    let v: Vec<f64> = args[args.len() - 6..].iter().filter_map(Obj::as_f64).collect();
    (v.len() == 6).then(|| [v[0], v[1], v[2], v[3], v[4], v[5]])
}

pub type Rect = [f64; 4];

pub fn inside(r: &Rect, x: f64, y: f64) -> bool {
    x >= r[0].min(r[2]) && x <= r[0].max(r[2]) && y >= r[1].min(r[3]) && y <= r[1].max(r[3])
}

// ───── 글꼴 너비 ─────

/// 가리기용 글꼴 정보: 코드 길이와 너비
pub struct FontInfo {
    two_byte: bool,
    /// 1~2바이트 섞인 CMap 이면 첫 바이트가 이 범위일 때 2바이트
    lead: Option<(u8, u8)>,
    widths: std::collections::HashMap<u32, f64>,
    default_width: f64,
    /// 글리프 공간 → 글자 공간 (보통 1/1000)
    scale: f64,
}

impl FontInfo {
    pub fn from_dict(d: &Dict, resolve: &dyn Fn(&Obj) -> Obj) -> FontInfo {
        let sub = d.name("Subtype").unwrap_or(b"");
        let mut widths = std::collections::HashMap::new();
        if sub == b"Type0" {
            let enc = resolve(d.get("Encoding").unwrap_or(&Obj::Null));
            let (two_byte, lead) = match &enc {
                Obj::Name(n) => {
                    let s = String::from_utf8_lossy(n);
                    if s.contains("Identity") || s.contains("UCS2") || s.contains("UTF16") || s.contains("UniKS") || s.contains("UniGB") || s.contains("UniCNS") || s.contains("UniJIS") {
                        (true, None)
                    } else {
                        // KSC · GBK · 83pv 같은 1~2바이트
                        (false, Some((0x81, 0xFE)))
                    }
                }
                Obj::Stream(_) => (true, None),
                _ => (true, None),
            };
            let desc = resolve(d.get("DescendantFonts").unwrap_or(&Obj::Null)).as_array().and_then(|a| a.first()).map(resolve).unwrap_or(Obj::Null);
            let dd = desc.as_dict().cloned().unwrap_or_default();
            let dw = resolve(dd.get("DW").unwrap_or(&Obj::Null)).as_f64().unwrap_or(1000.0);
            if let Obj::Array(w) = resolve(dd.get("W").unwrap_or(&Obj::Null)) {
                let w: Vec<Obj> = w.iter().map(resolve).collect();
                let mut i = 0;
                while i < w.len() {
                    let Some(first) = w[i].as_int() else { break };
                    match w.get(i + 1) {
                        Some(Obj::Array(list)) => {
                            for (k, x) in list.iter().enumerate() {
                                if let Some(v) = resolve(x).as_f64() {
                                    widths.insert(first as u32 + k as u32, v);
                                }
                            }
                            i += 2;
                        }
                        Some(last) => {
                            let (Some(last), Some(v)) = (last.as_int(), w.get(i + 2).and_then(Obj::as_f64)) else { break };
                            for c in first..=last.min(first + 65535) {
                                widths.insert(c as u32, v);
                            }
                            i += 3;
                        }
                        None => break,
                    }
                }
            }
            return FontInfo { two_byte, lead, widths, default_width: dw, scale: 0.001 };
        }
        let first = resolve(d.get("FirstChar").unwrap_or(&Obj::Null)).as_int().unwrap_or(0);
        if let Obj::Array(w) = resolve(d.get("Widths").unwrap_or(&Obj::Null)) {
            for (i, x) in w.iter().enumerate() {
                if let Some(v) = resolve(x).as_f64() {
                    widths.insert((first + i as i64) as u32, v);
                }
            }
        }
        let desc = resolve(d.get("FontDescriptor").unwrap_or(&Obj::Null));
        let missing = desc.as_dict().and_then(|x| x.get("MissingWidth")).map(resolve).and_then(|x| x.as_f64()).unwrap_or(if widths.is_empty() { 556.0 } else { 0.0 });
        let scale = if sub == b"Type3" { resolve(d.get("FontMatrix").unwrap_or(&Obj::Null)).as_numbers().and_then(|m| m.first().copied()).unwrap_or(0.001) } else { 0.001 };
        FontInfo { two_byte: false, lead: None, widths, default_width: missing, scale }
    }

    /// 문자열 → (코드, 바이트 수)
    fn codes(&self, s: &[u8]) -> Vec<(u32, usize)> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < s.len() {
            let two = self.two_byte || self.lead.is_some_and(|(a, b)| s[i] >= a && s[i] <= b);
            if two && i + 1 < s.len() {
                out.push(((s[i] as u32) << 8 | s[i + 1] as u32, 2));
                i += 2;
            } else {
                out.push((s[i] as u32, 1));
                i += 1;
            }
        }
        out
    }

    fn width(&self, code: u32) -> f64 {
        self.widths.get(&code).copied().unwrap_or(self.default_width) * self.scale
    }
}

/// 가리기 결과에 쓰는 자원 조회
pub trait Resources {
    fn font(&mut self, name: &[u8]) -> Option<FontInfo>;
    /// XObject 종류 (Image / Form)
    fn xobject_kind(&mut self, name: &[u8]) -> Option<Vec<u8>>;
    /// 폼 XObject 를 가리기 영역으로 고친 새 이름 (바뀐 것이 없으면 None)
    fn redact_form(&mut self, name: &[u8], ctm: &M, rects: &[Rect]) -> Option<Vec<u8>>;
}

#[derive(Clone)]
struct TextState {
    font: Option<std::rc::Rc<FontInfo>>,
    size: f64,
    tc: f64,
    tw: f64,
    th: f64,
    tl: f64,
    rise: f64,
}

/// 영역 안의 글자 · 그림 · 선을 지운 연산 목록. 바뀐 것이 있으면 true.
pub fn redact(ops: Vec<Op>, rects: &[Rect], start_ctm: M, res: &mut dyn Resources) -> (Vec<Op>, bool) {
    let mut out: Vec<Op> = Vec::with_capacity(ops.len());
    let mut changed = false;
    let mut ctm = start_ctm;
    let mut stack: Vec<(M, TextState)> = Vec::new();
    let mut ts = TextState { font: None, size: 0.0, tc: 0.0, tw: 0.0, th: 1.0, tl: 0.0, rise: 0.0 };
    let mut tm = ID;
    let mut tlm = ID;
    let mut fonts: std::collections::HashMap<Vec<u8>, std::rc::Rc<FontInfo>> = std::collections::HashMap::new();
    // 그리는 중인 선 (점들, 연산들)
    let mut path_ops: Vec<Op> = Vec::new();
    let mut path_pts: Vec<(f64, f64)> = Vec::new();

    for op in ops {
        let a = &op.args;
        let num = |i: usize| a.get(i).and_then(Obj::as_f64).unwrap_or(0.0);
        match op.op.as_slice() {
            b"q" => {
                stack.push((ctm, ts.clone()));
                out.push(op);
            }
            b"Q" => {
                if let Some((c, t)) = stack.pop() {
                    ctm = c;
                    ts = t;
                }
                out.push(op);
            }
            b"cm" => {
                if let Some(m) = mat(a) {
                    ctm = mul(&m, &ctm);
                }
                out.push(op);
            }
            b"BT" => {
                tm = ID;
                tlm = ID;
                out.push(op);
            }
            b"Tf" => {
                if let Some(Obj::Name(n)) = a.first() {
                    let f = fonts.entry(n.clone()).or_insert_with(|| std::rc::Rc::new(res.font(n).unwrap_or(FontInfo { two_byte: false, lead: None, widths: Default::default(), default_width: 500.0, scale: 0.001 })));
                    ts.font = Some(f.clone());
                }
                ts.size = num(1);
                out.push(op);
            }
            b"Tc" => {
                ts.tc = num(0);
                out.push(op);
            }
            b"Tw" => {
                ts.tw = num(0);
                out.push(op);
            }
            b"Tz" => {
                ts.th = num(0) / 100.0;
                out.push(op);
            }
            b"TL" => {
                ts.tl = num(0);
                out.push(op);
            }
            b"Ts" => {
                ts.rise = num(0);
                out.push(op);
            }
            b"Td" => {
                tlm = mul(&[1.0, 0.0, 0.0, 1.0, num(0), num(1)], &tlm);
                tm = tlm;
                out.push(op);
            }
            b"TD" => {
                ts.tl = -num(1);
                tlm = mul(&[1.0, 0.0, 0.0, 1.0, num(0), num(1)], &tlm);
                tm = tlm;
                out.push(op);
            }
            b"Tm" => {
                if let Some(m) = mat(a) {
                    tm = m;
                    tlm = m;
                }
                out.push(op);
            }
            b"T*" => {
                tlm = mul(&[1.0, 0.0, 0.0, 1.0, 0.0, -ts.tl], &tlm);
                tm = tlm;
                out.push(op);
            }
            b"Tj" | b"TJ" | b"'" | b"\"" => {
                let mut pre: Vec<Op> = Vec::new();
                let items: Vec<Obj> = match op.op.as_slice() {
                    b"Tj" => a.first().cloned().into_iter().collect(),
                    b"TJ" => a.first().and_then(Obj::as_array).cloned().unwrap_or_default(),
                    b"'" => {
                        pre.push(Op { args: vec![], op: b"T*".to_vec(), inline: None });
                        a.first().cloned().into_iter().collect()
                    }
                    _ => {
                        ts.tw = num(0);
                        ts.tc = num(1);
                        pre.push(Op { args: vec![a[0].clone()], op: b"Tw".to_vec(), inline: None });
                        pre.push(Op { args: vec![a[1].clone()], op: b"Tc".to_vec(), inline: None });
                        pre.push(Op { args: vec![], op: b"T*".to_vec(), inline: None });
                        a.get(2).cloned().into_iter().collect()
                    }
                };
                if !pre.is_empty() && pre.last().map(|p| p.op.as_slice()) == Some(b"T*") {
                    tlm = mul(&[1.0, 0.0, 0.0, 1.0, 0.0, -ts.tl], &tlm);
                    tm = tlm;
                }
                let (new_items, hit) = show(&items, &ts, &mut tm, &ctm, rects);
                if hit {
                    changed = true;
                    out.extend(pre);
                    out.push(Op { args: vec![Obj::Array(new_items)], op: b"TJ".to_vec(), inline: None });
                } else if pre.is_empty() {
                    out.push(op);
                } else {
                    out.extend(pre);
                    out.push(Op { args: vec![Obj::Array(items)], op: b"TJ".to_vec(), inline: None });
                }
            }
            b"Do" => {
                let name = a.first().and_then(Obj::as_name).map(|n| n.to_vec()).unwrap_or_default();
                match res.xobject_kind(&name).as_deref() {
                    Some(b"Image") => {
                        if unit_covered(&ctm, rects) {
                            changed = true;
                            continue;
                        }
                        out.push(op);
                    }
                    Some(b"Form") => {
                        if let Some(new) = res.redact_form(&name, &ctm, rects) {
                            changed = true;
                            out.push(Op { args: vec![Obj::Name(new)], op: b"Do".to_vec(), inline: None });
                        } else {
                            out.push(op);
                        }
                    }
                    _ => out.push(op),
                }
            }
            b"BI" => {
                if unit_covered(&ctm, rects) {
                    changed = true;
                    continue;
                }
                out.push(op);
            }
            b"m" | b"l" | b"c" | b"v" | b"y" | b"re" | b"h" => {
                let pts: Vec<(f64, f64)> = match op.op.as_slice() {
                    b"re" => {
                        let (x, y, w, h) = (num(0), num(1), num(2), num(3));
                        vec![(x, y), (x + w, y), (x, y + h), (x + w, y + h)]
                    }
                    b"h" => vec![],
                    _ => a.chunks(2).filter(|c| c.len() == 2).map(|c| (c[0].as_f64().unwrap_or(0.0), c[1].as_f64().unwrap_or(0.0))).collect(),
                };
                path_pts.extend(pts.into_iter().map(|(x, y)| apply(&ctm, x, y)));
                path_ops.push(op);
            }
            b"S" | b"s" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"n" => {
                let covered = !path_pts.is_empty() && rects.iter().any(|r| path_pts.iter().all(|&(x, y)| inside(r, x, y)));
                if covered && op.op != b"n" {
                    changed = true;
                    path_ops.clear();
                    path_pts.clear();
                    continue;
                }
                out.append(&mut path_ops);
                path_pts.clear();
                out.push(op);
            }
            b"W" | b"W*" => {
                // 자르기 경로는 그대로 (다음 그리기 연산과 같이 나간다)
                path_ops.push(op);
            }
            _ => {
                if !path_ops.is_empty() {
                    out.append(&mut path_ops);
                    path_pts.clear();
                }
                out.push(op);
            }
        }
    }
    out.append(&mut path_ops);
    (out, changed)
}

fn unit_covered(ctm: &M, rects: &[Rect]) -> bool {
    let pts = [apply(ctm, 0.0, 0.0), apply(ctm, 1.0, 0.0), apply(ctm, 0.0, 1.0), apply(ctm, 1.0, 1.0)];
    rects.iter().any(|r| pts.iter().all(|&(x, y)| inside(r, x, y)))
}

/// 글자 그리기 하나: 영역 안 글리프를 같은 너비의 빈칸 (TJ 숫자) 으로 바꾼다
fn show(items: &[Obj], ts: &TextState, tm: &mut M, ctm: &M, rects: &[Rect]) -> (Vec<Obj>, bool) {
    let Some(font) = ts.font.clone() else {
        return (items.to_vec(), false);
    };
    let mut out: Vec<Obj> = Vec::new();
    let mut hit = false;
    let mut cur: Vec<u8> = Vec::new();
    let mut pending = 0.0f64;
    let fs = ts.size;
    let flush = |out: &mut Vec<Obj>, cur: &mut Vec<u8>, pending: &mut f64| {
        if *pending != 0.0 {
            out.push(Obj::from(super::object::round(*pending)));
            *pending = 0.0;
        }
        if !cur.is_empty() {
            out.push(Obj::Str(std::mem::take(cur)));
        }
    };
    for it in items {
        match it {
            Obj::Str(s) => {
                for (code, len) in font.codes(s) {
                    let w0 = font.width(code);
                    let space = if len == 1 && code == 32 { ts.tw } else { 0.0 };
                    let tx = (w0 * fs + ts.tc + space) * ts.th;
                    // 글리프 가운데 (글자 공간)
                    let trm = mul(&[fs * ts.th, 0.0, 0.0, fs, 0.0, ts.rise], &mul(tm, ctm));
                    let gw = if fs != 0.0 && ts.th != 0.0 { w0 } else { 0.0 };
                    let (cx, cy) = apply(&trm, gw / 2.0, 0.3);
                    let gone = rects.iter().any(|r| inside(r, cx, cy));
                    if gone {
                        hit = true;
                        if !cur.is_empty() {
                            flush(&mut out, &mut cur, &mut 0.0);
                        }
                        if fs != 0.0 && ts.th != 0.0 {
                            pending -= tx / (fs * ts.th) * 1000.0;
                        }
                    } else {
                        if pending != 0.0 {
                            out.push(Obj::from(super::object::round(pending)));
                            pending = 0.0;
                        }
                        let bytes = if len == 2 { vec![(code >> 8) as u8, code as u8] } else { vec![code as u8] };
                        cur.extend_from_slice(&bytes);
                    }
                    *tm = mul(&[1.0, 0.0, 0.0, 1.0, tx, 0.0], tm);
                }
            }
            other => {
                if let Some(n) = other.as_f64() {
                    if !cur.is_empty() {
                        out.push(Obj::Str(std::mem::take(&mut cur)));
                    }
                    pending += n;
                    let tx = -n / 1000.0 * fs * ts.th;
                    *tm = mul(&[1.0, 0.0, 0.0, 1.0, tx, 0.0], tm);
                }
            }
        }
    }
    flush(&mut out, &mut cur, &mut pending);
    (out, hit)
}

/// 표시 내용 구역 (/Artifact <</Subtype /Watermark>> BDC … EMC) 을 지운다. kinds: Watermark · Header · Footer · Background
pub fn remove_artifacts(ops: Vec<Op>, kinds: &[&str]) -> (Vec<Op>, bool) {
    let mut out = Vec::with_capacity(ops.len());
    let mut skip_depth = 0usize;
    let mut depth = 0usize;
    let mut changed = false;
    for op in ops {
        let name = op.op.as_slice();
        if matches!(name, b"BDC" | b"BMC") {
            depth += 1;
            if skip_depth == 0 && name == b"BDC" && op.args.first().and_then(Obj::as_name) == Some(b"Artifact") {
                let sub = op.args.get(1).and_then(Obj::as_dict).and_then(|d| d.name("Subtype")).map(|s| String::from_utf8_lossy(s).into_owned());
                if sub.is_some_and(|s| kinds.iter().any(|k| k.eq_ignore_ascii_case(&s))) {
                    skip_depth = depth;
                    changed = true;
                    continue;
                }
            }
        }
        if name == b"EMC" {
            if skip_depth > 0 && depth == skip_depth {
                skip_depth = 0;
                depth = depth.saturating_sub(1);
                continue;
            }
            depth = depth.saturating_sub(1);
        }
        if skip_depth == 0 {
            out.push(op);
        }
    }
    (out, changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct NoRes;
    impl Resources for NoRes {
        fn font(&mut self, _: &[u8]) -> Option<FontInfo> {
            None
        }
        fn xobject_kind(&mut self, _: &[u8]) -> Option<Vec<u8>> {
            Some(b"Image".to_vec())
        }
        fn redact_form(&mut self, _: &[u8], _: &M, _: &[Rect]) -> Option<Vec<u8>> {
            None
        }
    }

    #[test]
    fn redacts_glyphs_keeping_positions() {
        // 글자당 500/1000 × 10pt = 5pt. "ABCD" 를 x=100 에서: B 는 105~110
        let ops = parse_ops(b"BT /F1 10 Tf 100 700 Td (ABCD) Tj ET");
        let (out, changed) = redact(ops, &[[105.0, 690.0, 110.0, 720.0]], ID, &mut NoRes);
        assert!(changed);
        let s = String::from_utf8(write_ops(&out)).unwrap();
        assert!(s.contains("[(A) -500 (CD)] TJ"), "{s}");
    }

    #[test]
    fn removes_images_and_watermarks() {
        let ops = parse_ops(b"q 50 0 0 50 10 10 cm /Im1 Do Q /Artifact <</Subtype /Watermark /Type /Pagination>> BDC BT (x) Tj ET EMC 0 0 m 5 5 l S");
        let (out, changed) = redact(ops, &[[0.0, 0.0, 100.0, 100.0]], ID, &mut NoRes);
        assert!(changed);
        let s = String::from_utf8(write_ops(&out)).unwrap();
        assert!(!s.contains("Do") && !s.contains(" l\n"), "{s}");
        let (out, changed) = remove_artifacts(parse_ops(&write_ops(&out)), &["Watermark"]);
        assert!(changed);
        assert!(!String::from_utf8(write_ops(&out)).unwrap().contains("BDC"));
    }
}
