//! 무작위 편집 시험: 문서를 여러 번 무작위로 고쳐(글 넣기 · 문단 나누기/합치기/지우기 · 모양 바꾸기 ·
//! 표 칸 고치기) 저장한 뒤 다시 읽어, 고친 대로 글이 남았는지 본다. HWP · HWPX 저장기를 함께 시험한다.

use super::{docx, docx_write, hwp, hwp_write, hwpx, hwpx_write, xlsx, xlsx_write};
use crate::model::*;
use std::io::Cursor;
use std::path::Path;

/// 정해진 씨앗으로 같은 순서를 내는 간단한 난수 (xorshift)
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn below(&mut self, n: usize) -> usize {
        if n == 0 { 0 } else { (self.next() % n as u64) as usize }
    }
}

const WORDS: [&str; 8] = ["가", "나다", "한글", "abc", " ", "123", "편집 ", "ᄒᆞᆫ"];

fn para_text(p: &Paragraph) -> String {
    p.inlines
        .iter()
        .filter_map(|i| match i {
            Inline::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn texts(ps: &[Paragraph]) -> Vec<String> {
    ps.iter().map(para_text).collect()
}

fn table_texts(doc: &FlowDocument) -> Vec<String> {
    let mut out = Vec::new();
    for p in &doc.sections[0].paragraphs {
        for i in &p.inlines {
            if let Inline::Table(t) = i {
                for c in t.rows.iter().flatten() {
                    out.push(texts(&c.paragraphs).join("/"));
                }
            }
        }
    }
    out
}

/// 문단 하나에 글을 넣는다 (글자 조각 사이 또는 안)
fn insert_text(p: &mut Paragraph, rng: &mut Rng, styles: &[u32]) {
    let word = WORDS[rng.below(WORDS.len())];
    let texts: Vec<usize> = p.inlines.iter().enumerate().filter(|(_, i)| matches!(i, Inline::Text { .. })).map(|(k, _)| k).collect();
    if texts.is_empty() || rng.below(4) == 0 {
        // 새 글자 조각 (그리지 않는 조각들 뒤에)
        let at = p.inlines.iter().take_while(|i| matches!(i, Inline::Hidden { .. })).count();
        let style = styles[rng.below(styles.len())];
        p.inlines.insert(at, Inline::Text { style, text: word.into(), link: None, mark: None });
    } else {
        let k = texts[rng.below(texts.len())];
        if let Inline::Text { text, .. } = &mut p.inlines[k] {
            let chars: Vec<char> = text.chars().collect();
            let at = rng.below(chars.len() + 1);
            let mut s: String = chars[..at].iter().collect();
            s.push_str(word);
            s.extend(&chars[at..]);
            *text = s;
        }
    }
    p.dirty = true;
}

/// 글자 조각 경계에서 나눈다 (앞 문단이 원본 위치를 이어받는다)
fn split(ps: &mut Vec<Paragraph>, i: usize, rng: &mut Rng) {
    let p = &mut ps[i];
    let n = p.inlines.len();
    let first_visible = p.inlines.iter().take_while(|x| matches!(x, Inline::Hidden { .. })).count();
    let at = first_visible + rng.below(n - first_visible + 1);
    let tail: Vec<Inline> = p.inlines.split_off(at);
    p.dirty = true;
    let mut q = Paragraph::new(p.style, p.char_style, false, tail);
    q.dirty = true;
    ps.insert(i + 1, q);
}

fn merge(ps: &mut Vec<Paragraph>, i: usize) {
    let next = ps.remove(i + 1);
    let p = &mut ps[i];
    p.inlines.extend(next.inlines);
    p.dirty = true;
}

/// 무작위 편집 count번. 본문 첫 문단(구역 정의가 든 문단)은 지우지 않는다.
fn mutate(doc: &mut FlowDocument, seed: u64, count: usize) {
    mutate_with(doc, seed, count, false);
}

/// word: Word 문서처럼 본문 표가 문단 밖에 있는 문서 (표만 든 문단에는 글을 넣지 않는다)
fn mutate_with(doc: &mut FlowDocument, seed: u64, count: usize, word: bool) {
    let mut rng = Rng(seed);
    let char_ids: Vec<u32> = doc.char_styles.keys().copied().collect();
    // Word 문서의 표 자리 문단 모양(원본 서식 없음)은 글 문단에 쓰지 않는다
    let para_ids: Vec<u32> = doc.para_styles.iter().filter(|(_, st)| !word || st.src.is_some()).map(|(k, _)| *k).collect();
    for _ in 0..count {
        let ps = &mut doc.sections[0].paragraphs;
        let n = ps.len();
        let i = rng.below(n);
        // 표가 든 문단은 문단 자체를 나누거나 합치지 않고 칸 안을 고친다
        let has_object = ps[i].inlines.iter().any(|x| matches!(x, Inline::Table(_) | Inline::Shape(_) | Inline::Note { .. } | Inline::Equation(_)));
        let table_only = word && ps[i].inlines.iter().any(|x| matches!(x, Inline::Table(_)));
        match rng.below(7) {
            0 | 1 if !table_only => insert_text(&mut ps[i], &mut rng, &char_ids),
            2 if !has_object => split(ps, i, &mut rng),
            3 if i + 1 < n && !has_object && !ps[i + 1].inlines.iter().any(|x| !matches!(x, Inline::Text { .. } | Inline::Tab { .. })) => merge(ps, i),
            4 if i > 0 && n > 2 && !has_object && !ps[i].inlines.iter().any(|x| matches!(x, Inline::Hidden { .. })) => {
                ps.remove(i);
            }
            // Word 본문 표는 문단이 아니라 문단 모양이 없다
            5 if !table_only && !para_ids.is_empty() => {
                ps[i].style = para_ids[rng.below(para_ids.len())];
                ps[i].dirty = true;
            }
            _ => {
                // 표 칸 안 글 고치기 · 칸에 문단 더하기
                if let Some(Inline::Table(t)) = ps[i].inlines.iter_mut().find(|x| matches!(x, Inline::Table(_))) {
                    let cells: Vec<&mut Cell> = t.rows.iter_mut().flatten().collect();
                    if cells.is_empty() {
                        continue;
                    }
                    let k = rng.below(cells.len());
                    let cell = cells.into_iter().nth(k).unwrap();
                    if rng.below(2) == 0 && !cell.paragraphs.is_empty() {
                        let j = rng.below(cell.paragraphs.len());
                        // Word: 칸 안 표만 든 문단에 글을 넣으면 저장할 때 문단이 둘로 나뉜다
                        if word && cell.paragraphs[j].inlines.iter().any(|x| matches!(x, Inline::Table(_))) {
                            continue;
                        }
                        insert_text(&mut cell.paragraphs[j], &mut rng, &char_ids);
                    } else {
                        let mut q = Paragraph::new(0, 0, false, vec![Inline::Text { style: char_ids[0], text: "칸".into(), link: None, mark: None }]);
                        q.dirty = true;
                        cell.paragraphs.push(q);
                    }
                }
            }
        }
    }
    toggle_lists(doc, &mut rng, count / 4 + 1, word);
    toggle_links(doc, &mut rng, count / 5 + 1);
}

/// 하이퍼링크를 달거나 지우거나 주소를 바꾼다 (본문 문단의 글자 조각 하나 통째로)
fn toggle_links(doc: &mut FlowDocument, rng: &mut Rng, times: usize) {
    for n in 0..times {
        let ps = &mut doc.sections[0].paragraphs;
        let i = rng.below(ps.len());
        let texts: Vec<usize> = ps[i].inlines.iter().enumerate().filter(|(_, x)| matches!(x, Inline::Text { .. })).map(|(k, _)| k).collect();
        if texts.is_empty() {
            continue;
        }
        let k = texts[rng.below(texts.len())];
        let choice = rng.below(3);
        if let Inline::Text { link, .. } = &mut ps[i].inlines[k] {
            *link = match (choice, link.is_some()) {
                (0, true) => None,
                _ => Some(format!("https://fuzz.example/{n}/{}", rng.below(100))),
            };
        }
        ps[i].dirty = true;
    }
}

/// 문단마다 (링크, 글) 이어진 덩어리
fn link_spans(ps: &[Paragraph]) -> Vec<Vec<(Option<String>, String)>> {
    ps.iter()
        .map(|p| {
            let mut out: Vec<(Option<String>, String)> = Vec::new();
            for i in &p.inlines {
                if let Inline::Text { text, link, .. } = i {
                    if text.is_empty() {
                        continue;
                    }
                    match out.last_mut() {
                        Some((l, t)) if l == link => t.push_str(text),
                        _ => out.push((link.clone(), text.clone())),
                    }
                }
            }
            out
        })
        .collect()
}

/// 편집기처럼 문단 번호 · 글머리표를 켜고 끄고 수준을 바꾼다 (바탕 모양에서 새 문단 모양을 만든다)
fn toggle_lists(doc: &mut FlowDocument, rng: &mut Rng, times: usize, word: bool) {
    let level = |text: &str, format| ListLevel { text: text.into(), format: Some(format), start: 1, restart: None, legal: false, suffix: String::new() };
    let texts = ["%1.", "%2.", "%3)", "%4)", "(%5)", "(%6)", "%7"];
    let shapes = [NumberFormat::Digit, NumberFormat::Hangul, NumberFormat::Digit, NumberFormat::Hangul, NumberFormat::Digit, NumberFormat::Hangul, NumberFormat::CircledDigit];
    doc.lists.entry("omnidoc:number".into()).or_insert_with(|| ListDef { levels: texts.iter().zip(shapes).map(|(t, f)| level(t, f)).collect() });
    for _ in 0..times {
        let n = doc.sections[0].paragraphs.len();
        let i = rng.below(n);
        let p = &doc.sections[0].paragraphs[i];
        if word && p.inlines.iter().any(|x| matches!(x, Inline::Table(_))) {
            continue;
        }
        let Some(current) = doc.para_styles.get(&p.style) else { continue };
        let root = if current.src.is_some() { p.style } else { match current.base { Some(b) => b, None => continue } };
        if doc.para_styles.get(&root).is_none_or(|r| r.src.is_none()) {
            continue;
        }
        let mut s: ParaStyle = serde_json::from_value(serde_json::to_value(current).unwrap()).unwrap();
        s.src = None;
        s.base = Some(root);
        match rng.below(3) {
            0 => {
                s.list = Some(ListRef { id: "omnidoc:number".into(), level: rng.below(3) as u32 });
                s.bullet = None;
            }
            1 => {
                s.list = None;
                s.bullet = Some("●".into());
            }
            _ => {
                s.list = None;
                s.bullet = None;
            }
        }
        let id = doc.para_styles.keys().max().map_or(0, |m| m + 1);
        doc.para_styles.insert(id, s);
        let p = &mut doc.sections[0].paragraphs[i];
        p.style = id;
        p.dirty = true;
    }
}

/// 읽은 문서의 개체(표 · 도형 · 각주 · 수식 · 자동 번호)는 모두 원본 위치가 있어야 한다
/// (없으면 저장할 때 새 개체로 잘못 본다)
fn assert_objects_have_src(name: &str, doc: &FlowDocument) {
    fn paras(name: &str, ps: &[Paragraph]) {
        for p in ps {
            for i in &p.inlines {
                let src = match i {
                    Inline::Table(t) => {
                        t.rows.iter().flatten().for_each(|c| paras(name, &c.paragraphs));
                        t.src
                    }
                    Inline::Shape(s) => s.src,
                    Inline::Equation(e) => e.src,
                    Inline::Note { src, paragraphs, .. } => {
                        paras(name, paragraphs);
                        *src
                    }
                    Inline::AutoNumber { src, .. } => *src,
                    _ => continue,
                };
                assert!(src.is_some(), "{name}: 원본 위치가 없는 개체 {i:?}");
            }
        }
    }
    for s in &doc.sections {
        paras(name, &s.paragraphs);
    }
}

fn no_images(_: &str) -> Option<(String, Vec<u8>)> {
    None
}

fn check_hwpx(name: &str, bytes: &[u8], seeds: u64, count: usize) {
    for seed in 1..=seeds {
        let mut doc = hwpx::read_from(Cursor::new(bytes.to_vec())).unwrap();
        assert_objects_have_src(name, &doc);
        mutate(&mut doc, seed * 7919, count);
        let saved = hwpx_write::write(bytes, &doc, &no_images).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 저장 실패 {e}"));
        let back = hwpx::read_from(Cursor::new(saved)).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 다시 읽기 실패 {e}"));
        assert_eq!(texts(&back.sections[0].paragraphs), texts(&doc.sections[0].paragraphs), "{name} 씨앗 {seed}");
        assert_eq!(table_texts(&back), table_texts(&doc), "{name} 씨앗 {seed} 표 칸");
        assert_eq!(link_spans(&back.sections[0].paragraphs), link_spans(&doc.sections[0].paragraphs), "{name} 씨앗 {seed} 링크");
        for (a, b) in back.sections[0].paragraphs.iter().zip(&doc.sections[0].paragraphs) {
            assert_eq!(a.style, b.style, "{name} 씨앗 {seed} 문단 모양");
            assert_eq!(list_value(&back, a.style), list_value(&doc, b.style), "{name} 씨앗 {seed} 문단 번호");
        }
    }
}

fn check_hwp(name: &str, bytes: &[u8], seeds: u64, count: usize) {
    for seed in 1..=seeds {
        let mut doc = hwp::read_from(Cursor::new(bytes.to_vec())).unwrap();
        if doc.copy_protected {
            return;
        }
        assert_objects_have_src(name, &doc);
        mutate(&mut doc, seed * 104729, count);
        let saved = hwp_write::write(bytes, &doc, &no_images).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 저장 실패 {e}"));
        let back = hwp::read_from(Cursor::new(saved)).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 다시 읽기 실패 {e}"));
        assert_eq!(texts(&back.sections[0].paragraphs), texts(&doc.sections[0].paragraphs), "{name} 씨앗 {seed}");
        assert_eq!(table_texts(&back), table_texts(&doc), "{name} 씨앗 {seed} 표 칸");
        assert_eq!(link_spans(&back.sections[0].paragraphs), link_spans(&doc.sections[0].paragraphs), "{name} 씨앗 {seed} 링크");
        for (a, b) in back.sections[0].paragraphs.iter().zip(&doc.sections[0].paragraphs) {
            assert_eq!(a.style, b.style, "{name} 씨앗 {seed} 문단 모양");
            assert_eq!(list_value(&back, a.style), list_value(&doc, b.style), "{name} 씨앗 {seed} 문단 번호");
        }
    }
}

/// 문단 모양의 글머리표 · 문단 번호 값
fn list_value(doc: &FlowDocument, id: u32) -> String {
    let v: serde_json::Value = serde_json::from_str(&para_style_value(doc, id)).unwrap();
    format!("{} {}", v["bulletChar"], v["listShape"])
}

/// 문단 모양 값 (번호는 다시 읽으면 달라질 수 있어 값으로 비교한다)
fn para_style_value(doc: &FlowDocument, id: u32) -> String {
    let style = &doc.para_styles[&id];
    let mut v = serde_json::to_value(style).unwrap();
    if let Some(o) = v.as_object_mut() {
        o.remove("src");
        o.remove("base");
        // 목록은 id가 형식마다 달라진다: 글머리표 글자, 또는 수준 · 번호 틀 · 모양으로 견준다
        o.remove("bullet");
        o.remove("list");
        let def = style.list.as_ref().filter(|r| r.id != "outline").and_then(|r| doc.lists.get(&r.id).map(|d| (r.level, d)));
        let bullet = style.bullet.clone().or_else(|| def.and_then(|(l, d)| d.levels.get(l as usize).filter(|x| x.format.is_none() && !x.text.is_empty()).map(|x| x.text.clone())));
        let list = match (&bullet, &style.list, def) {
            (Some(_), ..) => serde_json::Value::Null,
            (None, Some(r), _) if r.id == "outline" => serde_json::json!(["outline", r.level]),
            (None, Some(r), Some((_, d))) => {
                let levels: Vec<_> = d.levels.iter().take(7).map(|x| (x.text.clone(), format!("{:?}", x.format))).collect();
                serde_json::json!([r.level, levels])
            }
            (None, Some(r), None) => serde_json::json!(["?", r.id, r.level]),
            (None, None, _) => serde_json::Value::Null,
        };
        // 테두리/배경 번호도 읽는 차례에 따라 달라진다: 내용으로
        if let Some(f) = style.border_fill.and_then(|f| doc.border_fills.get(&f)) {
            let mut fv = serde_json::to_value(f).unwrap();
            if let Some(fo) = fv.as_object_mut() {
                fo.remove("src");
            }
            o.insert("borderFill".into(), fv);
        }
        o.insert("bulletChar".into(), serde_json::json!(bullet));
        o.insert("listShape".into(), list);
        // 같은 스타일 문단 사이 간격 없애기(Word)는 이웃에 따라 달라진다
        o.remove("before");
        o.remove("after");
    }
    v.to_string()
}

fn check_docx(name: &str, bytes: &[u8], seeds: u64, count: usize) {
    for seed in 1..=seeds {
        let mut doc = docx::read_from(Cursor::new(bytes.to_vec())).unwrap();
        mutate_with(&mut doc, seed * 15485863, count, true);
        let saved = docx_write::write(bytes, &doc, &no_images).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 저장 실패 {e}"));
        let back = docx::read_from(Cursor::new(saved)).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 다시 읽기 실패 {e}"));
        assert_eq!(texts(&back.sections[0].paragraphs), texts(&doc.sections[0].paragraphs), "{name} 씨앗 {seed}");
        assert_eq!(table_texts(&back), table_texts(&doc), "{name} 씨앗 {seed} 표 칸");
        assert_eq!(link_spans(&back.sections[0].paragraphs), link_spans(&doc.sections[0].paragraphs), "{name} 씨앗 {seed} 링크");
        for (a, b) in back.sections[0].paragraphs.iter().zip(&doc.sections[0].paragraphs) {
            assert_eq!(para_style_value(&back, a.style), para_style_value(&doc, b.style), "{name} 씨앗 {seed} 문단 모양");
        }
    }
}

#[test]
fn random_edits_docx_sample() {
    check_docx("sample.docx", &repo("test_file/sample.docx"), 30, 25);
}

fn repo(path: &str) -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(path)).unwrap()
}

#[test]
fn random_edits_hwpx_sample() {
    check_hwpx("sample.hwpx", &repo("test_file/sample.hwpx"), 40, 25);
}

#[test]
fn random_edits_hwp_samples() {
    for name in ["hello_world.hwp", "outline.hwp", "draw_text.hwp", "group_with_draw_text.hwp", "image_fill.hwp"] {
        check_hwp(name, &repo(&format!("test_file/hwp-rs/{name}")), 20, 20);
    }
}

// ───────── XLSX ─────────

use crate::workbook::{Cell as XCell, CellValue, ColInfo, Edge, Range as XRange, Row as XRow};

/// 시트 모델을 아무렇게나 고친다: 값 · 글 · 수식 넣기/지우기, 새 모양, 병합, 열 너비, 행 높이
fn mutate_xlsx(wb: &mut crate::workbook::Workbook, seed: u64, count: usize) {
    let mut rng = Rng(seed);
    for _ in 0..count {
        let s = rng.below(wb.sheets.len());
        let r = rng.below(40) as u32;
        let c = rng.below(12) as u32;
        let n_styles = wb.styles.len();
        let sheet = &mut wb.sheets[s];
        sheet.dirty = true;
        match rng.below(8) {
            0..=3 => {
                let value = match rng.below(5) {
                    0 => CellValue::Number((rng.below(100000) as f64) / 7.0),
                    1 => CellValue::Text(format!("{} <&> \"{}\"", WORDS[rng.below(WORDS.len())], rng.below(100))),
                    2 => CellValue::Bool(rng.below(2) == 0),
                    3 => CellValue::Error("#N/A".into()),
                    _ => CellValue::Empty,
                };
                let formula = (rng.below(4) == 0).then(|| format!("SUM(A1:B{})+{}", rng.below(30) + 1, rng.below(9)));
                let style = rng.below(n_styles) as u32;
                let i = match sheet.rows.binary_search_by_key(&r, |x| x.index) {
                    Ok(i) => i,
                    Err(i) => {
                        sheet.rows.insert(i, XRow { index: r, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![] });
                        i
                    }
                };
                let cells = &mut sheet.rows[i].cells;
                let cell = XCell { col: c, value, formula, array: None, style, sst: None, rich: None, data_table: None };
                match cells.binary_search_by_key(&c, |x| x.col) {
                    Ok(k) => cells[k] = cell,
                    Err(k) => cells.insert(k, cell),
                }
            }
            4 => {
                let mut st = wb.styles[rng.below(n_styles)].clone();
                st.font.bold = !st.font.bold;
                st.fill = Some(format!("#{:06X}", rng.next() & 0xFFFFFF));
                st.num_fmt = ["#,##0", "0.00%", "yyyy-mm-dd", "\"₩\"#,##0", "@"][rng.below(5)].into();
                st.left = Some(Edge { style: "thin".into(), color: "#000000".into() });
                wb.styles.push(st);
            }
            5 => {
                let m = XRange { r1: r + 50, c1: c, r2: r + 51, c2: c + 1 };
                if !sheet.merges.iter().any(|x| !(x.r2 < m.r1 || x.r1 > m.r2 || x.c2 < m.c1 || x.c1 > m.c2)) {
                    sheet.merges.push(m);
                }
            }
            6 => {
                sheet.cols.retain(|x| x.max < 20 || x.min > 20);
                sheet.cols.push(ColInfo { min: 20, max: 20, width: Some(5.0 + rng.below(30) as f64), hidden: false, style: None, outline: 0, collapsed: false });
                sheet.cols.sort_by_key(|x| x.min);
            }
            _ => {
                if let Ok(i) = sheet.rows.binary_search_by_key(&r, |x| x.index) {
                    sheet.rows[i].height = Some(10.0 + rng.below(40) as f64);
                }
            }
        }
    }
}

fn check_xlsx(name: &str, bytes: &[u8], seeds: u64, count: usize) {
    for seed in 1..=seeds {
        let mut wb = xlsx::read_from(Cursor::new(bytes.to_vec())).unwrap();
        mutate_xlsx(&mut wb, seed * 2654435761, count);
        let saved = xlsx_write::write(bytes, &wb).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 저장 실패 {e}"));
        let back = xlsx::read_from(Cursor::new(saved)).unwrap_or_else(|e| panic!("{name} 씨앗 {seed}: 다시 읽기 실패 {e}"));
        assert_eq!(back.sheets.len(), wb.sheets.len());
        for (a, b) in back.sheets.iter().zip(&wb.sheets) {
            let cells = |s: &crate::workbook::Sheet| -> Vec<String> {
                s.rows
                    .iter()
                    // 모양 없는 빈 칸은 저장하면 없어진다 (같은 뜻)
                    .flat_map(|r| r.cells.iter().filter(|c| !(matches!(c.value, CellValue::Empty) && c.formula.is_none() && c.style == 0)).map(move |c| format!("{}:{} {:?} {:?} {}", r.index, c.col, c.value, c.formula, c.style)))
                    .collect()
            };
            assert_eq!(cells(a), cells(b), "{name} 씨앗 {seed} {} 셀", a.name);
            assert_eq!(a.merges, b.merges, "{name} 씨앗 {seed} 병합");
            for r in &b.rows {
                if let Some(h) = r.height {
                    assert_eq!(a.rows.iter().find(|x| x.index == r.index).and_then(|x| x.height), Some(h), "{name} 씨앗 {seed} 행 높이");
                }
            }
        }
        // 모양은 값으로 같다
        let kept = |r: &XRow| -> Vec<XCell> { r.cells.iter().filter(|c| !(matches!(c.value, CellValue::Empty) && c.formula.is_none() && c.style == 0)).cloned().collect() };
        for (a, b) in back.sheets.iter().zip(&wb.sheets) {
            for (ra, rb) in a.rows.iter().zip(b.rows.iter().filter(|r| !kept(r).is_empty() || r.height.is_some() || r.hidden || r.style.is_some())) {
                for (ca, cb) in kept(ra).iter().zip(&kept(rb)) {
                    assert_eq!(back.styles[ca.style as usize], wb.styles[cb.style as usize], "{name} 씨앗 {seed} 모양 {}:{}", ra.index, ca.col);
                }
            }
        }
    }
}

#[test]
fn random_edits_xlsx_sample() {
    check_xlsx("sample.xlsx", &repo("test_file/sample.xlsx"), 30, 30);
}

/// 저장소 밖 실제 문서로 (OMNIDOC_FUZZ_DIR 안의 .hwp · .hwpx)
///   OMNIDOC_FUZZ_DIR=... cargo test random_edits_real -- --ignored --nocapture
#[test]
#[ignore]
fn random_edits_real() {
    let dir = std::env::var("OMNIDOC_FUZZ_DIR").expect("OMNIDOC_FUZZ_DIR");
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if !path.is_file() {
            continue;
        }
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let bytes = std::fs::read(&path).unwrap();
        match path.extension().and_then(|e| e.to_str()) {
            Some("hwpx") => check_hwpx(&name, &bytes, 6, 30),
            Some("hwp") => check_hwp(&name, &bytes, 6, 30),
            Some("docx") => check_docx(&name, &bytes, 6, 30),
            Some("xlsx") => check_xlsx(&name, &bytes, 6, 40),
            _ => continue,
        }
        println!("{name}: ok");
    }
}
