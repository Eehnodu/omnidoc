//! HWP · HWPX가 같이 쓰는 처리: 문단 번호 매기기, 머리말 · 꼬리말 · 쪽 번호 이어받기.

use crate::model::*;
use std::collections::HashMap;

/// 문단 번호 정의 한 수준: 형식 문자열("^1." 등) · 번호 모양 · 시작 번호
pub(crate) struct NumberLevel {
    pub format: String,
    pub shape: NumberFormat,
    pub start: u32,
}

/// 문단 모양의 머리 정보: 종류(1 개요 · 2 번호 · 3 글머리표) · 수준(0부터) · 번호 정의 번호(1부터)
#[derive(Clone, Copy)]
pub(crate) struct HeadInfo {
    pub kind: u32,
    pub level: usize,
    pub numbering: u32,
}

/// 문단 모양 → 머리 정보, 번호 정의 번호(1부터) → 수준 7개
pub(crate) struct Numbering {
    pub heads: HashMap<u32, HeadInfo>,
    pub definitions: HashMap<u32, Vec<NumberLevel>>,
}

/// 문단 번호 · 개요 번호를 문서 순서대로 세어 각 문단의 marker에 적는다.
/// 번호 정의마다 수준별 카운터를 두고, 윗수준 번호가 오르면 아랫수준은 처음부터 다시 센다.
pub(crate) fn apply_numbering(sections: &mut [Section], info: &Numbering, outline_ids: &[u32]) {
    let mut counters: HashMap<u32, [Option<u32>; 7]> = HashMap::new();

    fn visit(
        paragraphs: &mut [Paragraph],
        outline_id: u32,
        info: &Numbering,
        counters: &mut HashMap<u32, [Option<u32>; 7]>,
    ) {
        for p in paragraphs {
            if let Some(head) = info.heads.get(&p.style) {
                let id = match head.kind {
                    1 => outline_id,
                    2 => head.numbering,
                    _ => 0,
                };
                if let Some(levels) = info.definitions.get(&id).filter(|l| l.len() >= 7) {
                    let level = head.level.min(6);
                    let c = counters.entry(id).or_insert([None; 7]);
                    c[level] = Some(c[level].map_or(levels[level].start, |n| n + 1));
                    for deeper in c.iter_mut().skip(level + 1) {
                        *deeper = None;
                    }
                    p.marker = Some(format_number_text(&levels[level].format, levels, c));
                }
            }
            for inline in &mut p.inlines {
                match inline {
                    Inline::Table(t) => {
                        for cell in t.rows.iter_mut().flatten() {
                            visit(&mut cell.paragraphs, outline_id, info, counters);
                        }
                    }
                    Inline::Shape(s) => {
                        if let Some(text) = &mut s.text {
                            visit(&mut text.paragraphs, outline_id, info, counters);
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    for (section, &outline_id) in sections.iter_mut().zip(outline_ids) {
        visit(&mut section.paragraphs, outline_id, info, &mut counters);
    }
}

/// 번호 정의 · 문단 머리 정보를 공통 목록 모델로 옮긴다 (doc.lists, 문단 모양 list, 구역 outline).
/// 화면은 이것으로 편집 중에도 번호를 다시 센다.
pub(crate) fn export_lists(doc: &mut FlowDocument, info: &Numbering, outline_ids: &[u32]) {
    for (id, levels) in &info.definitions {
        let levels = levels
            .iter()
            .map(|l| ListLevel { text: hwp_template(&l.format), format: Some(l.shape), start: l.start, restart: None, legal: false, suffix: String::new() })
            .collect();
        doc.lists.insert(format!("n{id}"), ListDef { levels });
    }
    for (style, head) in &info.heads {
        let id = match head.kind {
            1 => "outline".to_string(),
            2 => format!("n{}", head.numbering),
            _ => continue,
        };
        if let Some(ps) = doc.para_styles.get_mut(style) {
            ps.list = Some(ListRef { id, level: head.level as u32 });
        }
    }
    for (section, &id) in doc.sections.iter_mut().zip(outline_ids) {
        section.outline = Some(format!("n{id}"));
    }
}

/// 시험용: 편집기가 하듯 문단 번호 목록을 켠 새 문단 4개를 앞에 넣는다 (기본 번호 2수준 + 다른 모양 목록)
#[cfg(test)]
pub(crate) fn add_list_paragraphs(doc: &mut FlowDocument) {
    let level = |text: &str, format| ListLevel { text: text.into(), format: Some(format), start: 1, restart: None, legal: false, suffix: String::new() };
    let hwp_like = ["%1.", "%2.", "%3)", "%4)", "(%5)", "(%6)", "%7"];
    let shapes = [NumberFormat::Digit, NumberFormat::Hangul, NumberFormat::Digit, NumberFormat::Hangul, NumberFormat::Digit, NumberFormat::Hangul, NumberFormat::CircledDigit];
    doc.lists.insert("omnidoc:number".into(), ListDef { levels: hwp_like.iter().zip(shapes).map(|(t, f)| level(t, f)).collect() });
    doc.lists.insert("omnidoc:latin".into(), ListDef { levels: (0..7).map(|_| level("%1)", NumberFormat::LatinUpper)).collect() });
    let base = doc.sections[0].paragraphs[0].style;
    let mut ids = Vec::new();
    for (id, lvl) in [("omnidoc:number", 0), ("omnidoc:number", 1), ("omnidoc:latin", 0)] {
        let mut s: ParaStyle = serde_json::from_value(serde_json::to_value(&doc.para_styles[&base]).unwrap()).unwrap();
        s.src = None;
        s.base = Some(base);
        s.bullet = None;
        s.list = Some(ListRef { id: id.into(), level: lvl });
        let next = doc.para_styles.keys().max().unwrap() + 1;
        doc.para_styles.insert(next, s);
        ids.push(next);
    }
    let char_style = doc.sections[0].paragraphs[0].char_style;
    for (k, st) in [ids[0], ids[1], ids[0], ids[2]].into_iter().enumerate() {
        let mut p = Paragraph::new(st, char_style, false, vec![Inline::Text { style: char_style, text: format!("목록 {k}"), link: None, mark: None }]);
        p.dirty = true;
        doc.sections[0].paragraphs.insert(1 + k, p);
    }
}

/// 한글 하이퍼링크 필드 명령: "http\://주소;1;0;0;" (콜론은 \: 로)
pub(crate) fn hyperlink_command(url: &str) -> String {
    format!("{};1;0;0;", url.replace(':', "\\:"))
}

/// 고친 문단의 원본 하이퍼링크 필드 처리
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum LinkAct {
    Keep,
    /// 링크를 지웠다: 필드 시작 · 끝을 빼고 쓴다
    Skip,
    /// 주소를 바꿨다: 필드 시작을 새 주소로
    Retarget(String),
}

/// 원본 필드 표시
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum FieldMark {
    /// 하이퍼링크 필드 시작 (원래 주소: 문서 밖 주소가 아니면 None)
    Begin(Option<String>),
    End,
    Other,
}

/// 하이퍼링크 계획: 원본 필드마다 할 일, 그리고 원본 필드 안에 든 조각 (새 필드를 만들지 않는다)
pub(crate) struct LinkPlan {
    pub acts: Vec<LinkAct>,
    pub covered: Vec<bool>,
}

pub(crate) fn link_plan(inlines: &[Inline], mark: impl Fn(&Inline) -> FieldMark) -> LinkPlan {
    let n = inlines.len();
    let mut acts = vec![LinkAct::Keep; n];
    let mut covered = vec![false; n];
    let marks: Vec<FieldMark> = inlines.iter().map(mark).collect();
    let mut i = 0;
    while i < n {
        let FieldMark::Begin(orig) = &marks[i] else {
            i += 1;
            continue;
        };
        let end = (i + 1..n).find(|&k| marks[k] == FieldMark::End);
        let stop = end.unwrap_or(n);
        for c in covered.iter_mut().take(stop).skip(i + 1) {
            *c = true;
        }
        let first = inlines[i + 1..stop].iter().find_map(|x| match x {
            Inline::Text { link, .. } => Some(link.clone()),
            _ => None,
        });
        match (first, orig) {
            // 문서 밖 주소 링크를 지웠다
            (Some(None), Some(_)) => {
                acts[i] = LinkAct::Skip;
                if let Some(e) = end {
                    acts[e] = LinkAct::Skip;
                }
            }
            (Some(Some(u)), o) if o.as_deref() != Some(u.as_str()) => acts[i] = LinkAct::Retarget(u),
            _ => {}
        }
        i = stop + 1;
    }
    LinkPlan { acts, covered }
}

/// 원본 필드 밖에서 새 하이퍼링크가 필요한 주소 (글자 · 탭 · 줄바꿈은 앞 링크를 잇는다)
pub(crate) fn wanted_link<'a>(inline: &'a Inline, covered: bool, open: Option<&'a str>) -> Option<&'a str> {
    if covered {
        return None;
    }
    match inline {
        Inline::Text { link, .. } => link.as_deref(),
        Inline::Tab { .. } | Inline::LineBreak => open,
        _ => None,
    }
}

/// 시험용: 하이퍼링크를 달고 → 주소를 바꾸고 → 지우는 왕복 (각 단계 저장 · 다시 읽기)
#[cfg(test)]
pub(crate) fn link_round_trip(bytes: &[u8], read: &dyn Fn(&[u8]) -> FlowDocument, write: &dyn Fn(&[u8], &FlowDocument) -> Vec<u8>) {
    fn texts_with_link(doc: &FlowDocument) -> Vec<(String, Option<String>)> {
        doc.sections[0].paragraphs.iter().flat_map(|p| p.inlines.iter()).filter_map(|i| match i {
            Inline::Text { text, link, .. } => Some((text.clone(), link.clone())),
            _ => None,
        }).collect()
    }
    fn set_link(doc: &mut FlowDocument, text: &str, url: Option<&str>) {
        for p in &mut doc.sections[0].paragraphs {
            for i in &mut p.inlines {
                if let Inline::Text { text: t, link, .. } = i {
                    if t == text {
                        *link = url.map(String::from);
                        p.dirty = true;
                        return;
                    }
                }
            }
        }
        panic!("{text} 없음");
    }
    let mut doc = read(bytes);
    let style = doc.sections[0].paragraphs[0].char_style;
    let mut p = Paragraph::new(doc.sections[0].paragraphs[0].style, style, false, vec![
        Inline::Text { style, text: "앞 ".into(), link: None, mark: None },
        Inline::Text { style, text: "링크 글".into(), link: Some("https://example.com/a?b=1".into()), mark: None },
        Inline::Text { style, text: " 뒤".into(), link: None, mark: None },
    ]);
    p.dirty = true;
    doc.sections[0].paragraphs.insert(1, p);
    let saved = write(bytes, &doc);
    let mut back = read(&saved);
    let has = |doc: &FlowDocument, url: Option<&str>| texts_with_link(doc).into_iter().any(|(t, l)| t == "링크 글" && l.as_deref() == url);
    assert!(has(&back, Some("https://example.com/a?b=1")), "새 링크 {:?}", texts_with_link(&back));
    assert!(texts_with_link(&back).iter().any(|(t, l)| t == " 뒤" && l.is_none()));
    // 주소 바꾸기
    set_link(&mut back, "링크 글", Some("mailto:me@example.com"));
    let saved2 = write(&saved, &back);
    let mut back2 = read(&saved2);
    assert!(has(&back2, Some("mailto:me@example.com")), "바꾼 링크 {:?}", texts_with_link(&back2));
    // 지우기
    set_link(&mut back2, "링크 글", None);
    let saved3 = write(&saved2, &back2);
    let back3 = read(&saved3);
    assert!(texts_with_link(&back3).iter().any(|(t, l)| t.contains("링크 글") && l.is_none()), "지운 링크 {:?}", texts_with_link(&back3));
}

/// 한글 번호 형식 "^1.^2)" → 목록 틀 "%1.%2)"
pub(crate) fn hwp_template(format: &str) -> String {
    let mut out = String::new();
    let mut chars = format.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '^' && chars.peek().is_some_and(|c| ('1'..='9').contains(c)) {
            out.push('%');
            continue;
        }
        out.push(ch);
    }
    out
}

/// 목록 틀 "%1.%2)" → 한글 번호 형식 "^1.^2)"
pub(crate) fn hwp_format(template: &str) -> String {
    let mut out = String::new();
    let mut chars = template.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '%' && chars.peek().is_some_and(|c| ('1'..='9').contains(c)) {
            out.push('^');
            continue;
        }
        out.push(ch);
    }
    out
}

/// "^1.^2)" 같은 형식 문자열의 ^n 자리에 n수준 번호를 그 수준의 번호 모양으로 넣는다.
/// 아직 세지 않은 윗수준은 시작 번호로 쓴다.
pub(crate) fn format_number_text(format: &str, levels: &[NumberLevel], counters: &[Option<u32>; 7]) -> String {
    let mut out = String::new();
    let mut chars = format.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '^' {
            if let Some(d) = chars.peek().and_then(|c| c.to_digit(10)).filter(|d| (1..=7).contains(d)) {
                chars.next();
                let i = d as usize - 1;
                let n = counters[i].unwrap_or(levels[i].start);
                out.push_str(&format_number(n, levels[i].shape));
                continue;
            }
        }
        out.push(ch);
    }
    out
}

/// 번호 모양대로 숫자를 글자로 (프런트엔드 numberShape.ts와 같은 규칙)
pub(crate) fn format_number(n: u32, shape: NumberFormat) -> String {
    const HANGUL: &[char] = &['가', '나', '다', '라', '마', '바', '사', '아', '자', '차', '카', '타', '파', '하'];
    const JAMO: &[char] = &['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
    let circled = |base: u32, max: u32| if (1..=max).contains(&n) { char::from_u32(base + n - 1).map(String::from) } else { None };
    let roman = |n: u32| {
        let table = [(1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")];
        let mut n = n;
        let mut s = String::new();
        for (v, r) in table {
            while n >= v {
                s.push_str(r);
                n -= v;
            }
        }
        s
    };
    let latin = |base: u8| {
        let ch = (base + ((n - 1) % 26) as u8) as char;
        ch.to_string().repeat(((n - 1) / 26 + 1) as usize)
    };
    if n == 0 {
        return "0".into();
    }
    let text = match shape {
        NumberFormat::CircledDigit => circled(0x2460, 20),
        NumberFormat::RomanUpper => Some(roman(n)),
        NumberFormat::RomanLower => Some(roman(n).to_lowercase()),
        NumberFormat::LatinUpper => Some(latin(b'A')),
        NumberFormat::LatinLower => Some(latin(b'a')),
        NumberFormat::CircledLatinUpper => circled(0x24B6, 26),
        NumberFormat::CircledLatinLower => circled(0x24D0, 26),
        NumberFormat::Hangul => Some(HANGUL[((n - 1) as usize) % HANGUL.len()].to_string()),
        NumberFormat::CircledHangul => circled(0x326E, 14),
        NumberFormat::HangulJamo => Some(JAMO[((n - 1) as usize) % JAMO.len()].to_string()),
        NumberFormat::CircledHangulJamo => circled(0x3260, 14),
        NumberFormat::CircledHanjaNumber => circled(0x3280, 10),
        NumberFormat::DigitZero => Some(format!("{n:02}")),
        _ => None,
    };
    text.unwrap_or_else(|| n.to_string())
}

/// 머리말 · 꼬리말 · 쪽 번호는 새로 정하기 전까지 다음 구역에도 이어진다 (적용 쪽 종류별로).
pub(crate) fn carry_page_decorations(sections: &mut [Section]) {
    fn carry(prev: &[HeaderFooter], current: &mut Vec<HeaderFooter>) {
        for item in prev {
            let same = |h: &HeaderFooter| std::mem::discriminant(&h.apply) == std::mem::discriminant(&item.apply);
            // 양쪽용을 새로 정했으면 짝수/홀수용도 그것으로 바뀐 것으로 본다
            let overridden = current.iter().any(|h| same(h) || matches!(h.apply, PageApply::Both));
            if !overridden {
                current.push(item.clone());
            }
        }
    }
    for i in 1..sections.len() {
        let (before, after) = sections.split_at_mut(i);
        let (prev, cur) = (&before[i - 1], &mut after[0]);
        carry(&prev.headers, &mut cur.headers);
        carry(&prev.footers, &mut cur.footers);
        if cur.page_number.is_none() {
            cur.page_number = prev.page_number.clone();
        }
    }
}
