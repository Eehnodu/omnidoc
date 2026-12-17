//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 새 HWPX (OWPML) 쓰기. 줄 배치(linesegarray)는 적지 않는다: 한글이 열 때 다시 계산한다.

use super::hancom::*;
use super::prepare::{has_content, lone_table};
use super::*;
use crate::formats::common::hyperlink_command;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>"#;
const NS: &str = r#"xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar""#;
const UNIT_CHAR: &str = "http://www.hancom.co.kr/hwpml/2016/HwpUnitChar";
const LANGS: [(&str, &str); 7] = [("HANGUL", "hangul"), ("LATIN", "latin"), ("HANJA", "hanja"), ("JAPANESE", "japanese"), ("OTHER", "other"), ("SYMBOL", "symbol"), ("USER", "user")];

pub(super) fn write(w: &Work) -> Result<Vec<u8>, String> {
    let mut ids = Ids::new(w);
    ids.scan();
    let mut x = Hx { ids, field: 0, inst: 0, masters: Vec::new() };
    let sections: Vec<String> = w.secs.iter().map(|s| x.section(s)).collect();
    let header = x.header(sections.len());
    x.pack(header, sections)
}

struct Hx<'a> {
    ids: Ids<'a>,
    field: u32,
    inst: u32,
    /// 바탕쪽 XML (파일 이름 순서)
    masters: Vec<String>,
}

/// 문단을 쓰는 자리
#[derive(Clone, Copy, PartialEq)]
enum Place {
    Body,
    HeaderFooter,
    Note,
    Other,
}

fn sub_list(v_align: VAlign, width: i32, height: i32, body: &str) -> String {
    let v = match v_align {
        VAlign::Top => "TOP",
        VAlign::Middle => "CENTER",
        VAlign::Bottom => "BOTTOM",
    };
    format!(
        r#"<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="{v}" linkListIDRef="0" linkListNextIDRef="0" textWidth="{width}" textHeight="{height}" hasTextRef="0" hasNumRef="0">{body}</hp:subList>"#
    )
}

fn line_type(s: BorderStyle) -> &'static str {
    match s {
        BorderStyle::Solid => "SOLID",
        BorderStyle::Dashed => "DASH",
        BorderStyle::Dotted => "DOT",
        BorderStyle::Double => "DOUBLE_SLIM",
    }
}

impl<'a> Hx<'a> {
    fn next_inst(&mut self) -> u32 {
        self.inst += 1;
        self.inst
    }

    // ───── 구역 ─────

    fn section(&mut self, s: &Sec) -> String {
        let w = self.ids.w;
        let mut body = String::new();
        let n = s.paras.len();
        for (i, p) in s.paras.iter().enumerate() {
            let mut lead = String::new();
            if i == 0 {
                lead.push_str(&self.sec_pr(s));
                lead.push_str(&col_pr(s.columns.as_ref()));
                for (footer, list) in [(false, &s.headers), (true, &s.footers)] {
                    for h in list {
                        lead.push_str(&self.header_footer(s, h, footer));
                    }
                }
                if let Some(pn) = &s.page_number {
                    let side = side_char(pn, w.notes).map(String::from).unwrap_or_default();
                    lead.push_str(&format!(
                        r#"<hp:ctrl><hp:pageNum pos="{}" formatType="{}" sideChar="{}"/></hp:ctrl>"#,
                        PAGE_NUMBER_NAMES[page_number_pos(pn.position) as usize],
                        number_name(pn.format),
                        escape_attr(&side)
                    ));
                }
            } else if let Some(c) = s.column_changes.iter().rev().find(|c| c.paragraph == i) {
                lead.push_str(&col_pr(c.columns.as_ref()));
            }
            let column_break = i > 0 && s.column_changes.iter().any(|c| c.paragraph == i) && !p.page_break;
            let _ = n;
            body.push_str(&self.paragraph(p, Place::Body, &lead, column_break && false));
        }
        format!("{HEAD}<hs:sec {NS}>{body}</hs:sec>")
    }

    fn sec_pr(&mut self, s: &Sec) -> String {
        let w = self.ids.w;
        let outline = self.ids.outline_id(s);
        let first = &s.decor.first;
        let show = |v: ShowOn| match v {
            ShowOn::All => "SHOW_ALL",
            ShowOn::HideFirst => "HIDE_FIRST",
            ShowOn::FirstOnly => "SHOW_FIRST",
        };
        let (p, m) = (&s.page, &s.page.margin);
        let landscape = p.width > p.height;
        let (pw, ph) = if landscape { (p.height, p.width) } else { (p.width, p.height) };
        let docx = w.origin == Origin::Docx;
        let (suffix, sup) = if docx { ("", "1") } else { (w.doc.note_suffix.as_deref().unwrap_or(")"), "0") };
        let suffix = escape_attr(suffix);
        let note_pr = |tag: &str, length: i64, between: i32, place: &str| {
            format!(
                r##"<hp:{tag}><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="{suffix}" supscript="{sup}"/><hp:noteLine length="{length}" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="{between}" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="{place}" beneathText="0"/></hp:{tag}>"##
            )
        };
        let mut borders = String::new();
        for (apply, name) in [(PageApply::Both, "BOTH"), (PageApply::Even, "EVEN"), (PageApply::Odd, "ODD")] {
            let b = s.decor.borders.iter().find(|b| std::mem::discriminant(&b.apply) == std::mem::discriminant(&apply));
            let (fill, text, header, footer, area, off) = match b {
                Some(b) => (
                    self.ids.fill_id(Some(b.border_fill)),
                    if b.from_paper { "PAPER" } else { "CONTENT" },
                    b.header_inside as u8,
                    b.footer_inside as u8,
                    match b.fill_area {
                        FillArea::Paper => "PAPER",
                        FillArea::Page => "PAGE",
                        FillArea::Border => "BORDER",
                    },
                    b.offset,
                ),
                None => (1, "PAPER", 0, 0, "PAPER", [1417; 4]),
            };
            borders.push_str(&format!(
                r#"<hp:pageBorderFill type="{name}" borderFillIDRef="{fill}" textBorder="{text}" headerInside="{header}" footerInside="{footer}" fillArea="{area}"><hp:offset left="{}" right="{}" top="{}" bottom="{}"/></hp:pageBorderFill>"#,
                off[0], off[1], off[2], off[3]
            ));
        }
        let mut masters = String::new();
        let mut count = 0;
        for mp in &s.decor.master_pages {
            if !has_content(&mp.paragraphs) {
                continue;
            }
            let id = format!("masterpage{}", self.masters.len());
            let (kind, number) = match mp.apply {
                MasterApply::Both => ("BOTH", 0),
                MasterApply::Even => ("EVEN", 0),
                MasterApply::Odd => ("ODD", 0),
                MasterApply::Last => ("LAST_PAGE", 0),
                MasterApply::Page(n) => ("OPTIONAL_PAGE", n),
            };
            let width = if mp.width > 0 { mp.width } else { s.body_width() };
            let height = if mp.height > 0 { mp.height } else { s.body_height() };
            let paras = self.paragraphs(&mp.paragraphs, Place::Other);
            let xml = format!(
                r#"{HEAD}<masterPage {NS} id="{id}" type="{kind}" pageNumber="{number}" pageDuplicate="{}" pageFront="{}">{}</masterPage>"#,
                mp.duplicate as u8,
                mp.front as u8,
                sub_list(VAlign::Top, width, height, &paras)
            );
            self.masters.push(xml);
            masters.push_str(&format!(r#"<hp:masterPage idRef="{id}"/>"#));
            count += 1;
        }
        let tab = w.doc.default_tab.unwrap_or(4000);
        let gap = s.columns.as_ref().map(|c| c.gap).unwrap_or(1134);
        format!(
            r#"<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="{gap}" tabStop="{}" tabStopVal="{tab}" tabStopUnit="HWPUNIT" outlineShapeIDRef="{outline}" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="{count}"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="{}" hideFirstFooter="{}" hideFirstMasterPage="{}" border="{}" fill="{}" hideFirstPageNum="{}" hideFirstEmptyLine="0" showLineNumber="0"/><hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/><hp:pagePr landscape="{}" width="{pw}" height="{ph}" gutterType="LEFT_ONLY"><hp:margin header="{}" footer="{}" gutter="0" left="{}" right="{}" top="{}" bottom="{}"/></hp:pagePr>{}{}{borders}{masters}</hp:secPr>"#,
            tab * 2,
            first.header as u8,
            first.footer as u8,
            first.master_page as u8,
            show(first.border),
            show(first.fill),
            first.page_number as u8,
            if landscape { "NARROWLY" } else { "WIDELY" },
            m.header,
            m.footer,
            m.left,
            m.right,
            m.top,
            m.bottom,
            note_pr("footNotePr", -1, 283, "EACH_COLUMN"),
            note_pr("endNotePr", 14692344, 0, "END_OF_DOCUMENT"),
        )
    }

    fn header_footer(&mut self, s: &Sec, h: &HeaderFooter, footer: bool) -> String {
        let apply = match h.apply {
            PageApply::Even => "EVEN",
            PageApply::Odd => "ODD",
            _ => "BOTH",
        };
        let tag = if footer { "footer" } else { "header" };
        let height = if footer { s.page.margin.footer } else { s.page.margin.header };
        let id = self.next_inst();
        let paras = self.paragraphs(&h.paragraphs, Place::HeaderFooter);
        format!(r#"<hp:ctrl><hp:{tag} id="{id}" applyPageType="{apply}">{}</hp:{tag}></hp:ctrl>"#, sub_list(h.v_align, s.body_width(), height, &paras))
    }

    // ───── 문단 ─────

    fn paragraphs(&mut self, ps: &[Paragraph], place: Place) -> String {
        let mut out = String::new();
        for p in ps {
            out.push_str(&self.paragraph(p, place, "", false));
        }
        if out.is_empty() {
            let c = self.ids.char_id(u32::MAX);
            out = format!(r#"<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="{c}"/></hp:p>"#);
        }
        out
    }

    fn paragraph(&mut self, p: &Paragraph, place: Place, lead: &str, column_break: bool) -> String {
        let para = self.ids.para_id(p.style);
        let page_break = place == Place::Body && p.page_break && !self.ids.paras[para as usize].page_break_before;
        let mut field = self.field;
        let pieces = pieces(&mut self.ids, p, &mut field);
        self.field = field;
        let first_char = pieces.first().map(|x| x.char_id()).unwrap_or_else(|| self.ids.char_id(p.char_style));
        // 문단 앞 컨트롤 (구역 설정 · 쪽 번호 새로 · 감추기)
        let mut head = lead.to_string();
        if place == Place::Body {
            if let Some(h) = &p.hide {
                head.push_str(&format!(
                    r#"<hp:ctrl><hp:pageHiding hideHeader="{}" hideFooter="{}" hideMasterPage="0" hideBorder="0" hideFill="0" hidePageNum="{}"/></hp:ctrl>"#,
                    h.header as u8, h.footer as u8, h.page_number as u8
                ));
            }
            if let Some(n) = p.page_number_reset {
                head.push_str(&format!(r#"<hp:ctrl><hp:newNum num="{n}" numType="PAGE"/></hp:ctrl>"#));
            }
        }
        let lone = lone_table(p);
        let mut runs: Vec<(u32, String)> = Vec::new();
        let mut text = String::new();
        let mut text_char = first_char;
        let flush = |runs: &mut Vec<(u32, String)>, text: &mut String, c: u32| {
            if !text.is_empty() {
                let t = format!("<hp:t>{}</hp:t>", std::mem::take(text));
                match runs.last_mut() {
                    Some((rc, body)) if *rc == c => body.push_str(&t),
                    _ => runs.push((c, t)),
                }
            }
        };
        let push = |runs: &mut Vec<(u32, String)>, c: u32, xml: String| match runs.last_mut() {
            Some((rc, body)) if *rc == c => body.push_str(&xml),
            _ => runs.push((c, xml)),
        };
        for piece in &pieces {
            let c = piece.char_id();
            if c != text_char {
                flush(&mut runs, &mut text, text_char);
                text_char = c;
            }
            match piece {
                // 형광펜은 글자(hp:t) 안의 시작 · 끝 표시
                Piece::Text(_, t, Some(color)) => text.push_str(&format!(r#"<hp:markpenBegin color="{color}"/>{}<hp:markpenEnd/>"#, escape(t))),
                Piece::Text(_, t, None) => text.push_str(&escape(t)),
                Piece::Tab(_) => text.push_str(r#"<hp:tab width="4000" leader="0" type="1"/>"#),
                Piece::Break(_) => text.push_str("<hp:lineBreak/>"),
                Piece::Begin(_, id, url) => {
                    flush(&mut runs, &mut text, c);
                    push(&mut runs, c, hyperlink_begin(*id, url));
                }
                Piece::End(_, id) => {
                    flush(&mut runs, &mut text, c);
                    push(&mut runs, c, format!(r#"<hp:ctrl><hp:fieldEnd beginIDRef="{id}" fieldid="{id}"/></hp:ctrl>"#));
                }
                Piece::Object(_, inline) => {
                    flush(&mut runs, &mut text, c);
                    let xml = self.object(inline, p, place, lone, &mut runs, c);
                    push(&mut runs, c, xml);
                }
            }
        }
        flush(&mut runs, &mut text, text_char);
        if !head.is_empty() {
            match runs.first_mut() {
                Some((_, body)) => body.insert_str(0, &head),
                None => runs.push((first_char, head)),
            }
        }
        if runs.is_empty() {
            runs.push((first_char, String::new()));
        }
        let body: String = runs
            .into_iter()
            .map(|(c, b)| if b.is_empty() { format!(r#"<hp:run charPrIDRef="{c}"/>"#) } else { format!(r#"<hp:run charPrIDRef="{c}">{b}</hp:run>"#) })
            .collect();
        format!(
            r#"<hp:p id="0" paraPrIDRef="{para}" styleIDRef="0" pageBreak="{}" columnBreak="{}" merged="0">{body}</hp:p>"#,
            page_break as u8, column_break as u8
        )
    }

    fn object(&mut self, i: &Inline, p: &Paragraph, place: Place, lone: bool, _runs: &mut Vec<(u32, String)>, c: u32) -> String {
        let w = self.ids.w;
        match i {
            Inline::Table(t) => {
                let o = table_obj(w, t, p, lone);
                self.table(t, &o)
            }
            Inline::Shape(s) => {
                let o = Obj::of(s.placement.as_ref(), s.width, s.height);
                self.shape(s, Some(&o), 0)
            }
            Inline::Equation(e) => self.equation(e),
            Inline::AutoNumber { kind, format, number, prefix, suffix, .. } => {
                let kind = match kind {
                    AutoNumberKind::Page => "PAGE",
                    AutoNumberKind::TotalPages => "TOTAL_PAGE",
                    AutoNumberKind::Footnote => "FOOTNOTE",
                    AutoNumberKind::Endnote => "ENDNOTE",
                    AutoNumberKind::Picture => "PICTURE",
                    AutoNumberKind::Table => "TABLE",
                    AutoNumberKind::Equation => "EQUATION",
                };
                let sup = place == Place::Note && w.origin == Origin::Docx;
                format!(
                    r#"<hp:ctrl><hp:autoNum num="{}" numType="{kind}"><hp:autoNumFormat type="{}" userChar="" prefixChar="{}" suffixChar="{}" supscript="{}"/></hp:autoNum></hp:ctrl>"#,
                    (*number).max(1),
                    number_name(*format),
                    escape_attr(prefix),
                    escape_attr(suffix),
                    sup as u8
                )
            }
            Inline::Note { endnote, paragraphs, style, .. } => {
                if place != Place::Body {
                    w.notes.add("머리말 · 글상자 · 표 안의 주석 {}개는 글 안에 풀어 썼습니다");
                    let mut text = String::new();
                    each_paragraph(paragraphs, &mut |q| {
                        for i in &q.inlines {
                            if let Inline::Text { text: t, .. } = i {
                                text.push_str(t);
                            }
                        }
                        text.push(' ');
                    });
                    let _ = style;
                    return format!("<hp:t>{}</hp:t>", escape(&format!(" ({})", text.trim())));
                }
                let kind = if *endnote { AutoNumberKind::Endnote } else { AutoNumberKind::Footnote };
                let mut ps = paragraphs.clone();
                if ps.is_empty() {
                    ps.push(Paragraph::new(p.style, p.char_style, false, vec![]));
                }
                let numbered = ps[0].inlines.iter().any(|i| matches!(i, Inline::AutoNumber { kind: AutoNumberKind::Footnote | AutoNumberKind::Endnote, .. }));
                if !numbered {
                    let chr = ps[0].char_style;
                    ps[0].inlines.insert(0, Inline::AutoNumber { style: chr, kind, format: NumberFormat::Digit, number: 0, prefix: String::new(), suffix: String::new(), src: None });
                    ps[0].inlines.insert(1, Inline::Text { style: chr, text: " ".into(), link: None, mark: None });
                }
                let tag = if *endnote { "endNote" } else { "footNote" };
                let inst = self.next_inst();
                let body = self.paragraphs(&ps, Place::Note);
                let suffix = if w.origin == Origin::Docx { 0 } else { w.doc.note_suffix.as_deref().unwrap_or(")").chars().next().map(|c| c as u32).unwrap_or(0) };
                format!(r#"<hp:ctrl><hp:{tag} number="0" suffixChar="{suffix}" instId="{inst}">{}</hp:{tag}></hp:ctrl>"#, sub_list(VAlign::Top, 0, 0, &body))
            }
            Inline::Hidden { show: Some(Shown::Dutmal { main, sub, below, .. }), .. } => format!(
                r#"<hp:dutmal posType="{}" szRatio="0" option="4" styleIDRef="0" align="CENTER"><hp:mainText>{}</hp:mainText><hp:subText>{}</hp:subText></hp:dutmal>"#,
                if *below { "BOTTOM" } else { "TOP" },
                escape(main),
                escape(sub)
            ),
            Inline::Hidden { show: Some(Shown::Compose { text, circle, spread, size, .. }), .. } => {
                let refs: String = (0..10).map(|_| format!(r#"<hp:charPr prIDRef="{c}"/>"#)).collect();
                format!(
                    r#"<hp:compose circleType="{}" charSz="{size}" composeType="{}" charPrCnt="10" composeText="{}">{refs}</hp:compose>"#,
                    escape_attr(circle),
                    if *spread { "SPREAD" } else { "OVERLAP" },
                    escape_attr(text)
                )
            }
            Inline::Hidden { show: Some(s), .. } => format!("<hp:t>{}</hp:t>", escape(&shown_text(s))),
            _ => String::new(),
        }
    }

    // ───── 개체 ─────

    fn pos(o: &Obj) -> String {
        format!(
            r#"<hp:sz width="{}" widthRelTo="ABSOLUTE" height="{}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="{}" affectLSpacing="0" flowWithText="{}" allowOverlap="{}" holdAnchorAndSO="0" vertRelTo="{}" horzRelTo="{}" vertAlign="{}" horzAlign="{}" vertOffset="{}" horzOffset="{}"/><hp:outMargin left="{}" right="{}" top="{}" bottom="{}"/>"#,
            o.w.max(0),
            o.h.max(0),
            o.inline as u8,
            o.flow as u8,
            o.overlap as u8,
            REL_NAMES[o.vert_rel as usize],
            REL_NAMES[o.horz_rel as usize],
            VERT_ALIGN_NAMES[o.vert_align as usize],
            HORZ_ALIGN_NAMES[o.horz_align as usize],
            o.y,
            o.x,
            o.margin[0],
            o.margin[1],
            o.margin[2],
            o.margin[3]
        )
    }

    fn head_attrs(&mut self, o: &Obj, numbering: &str) -> (u32, String) {
        let id = self.next_inst();
        (id, format!(r#"id="{id}" zOrder="{id}" numberingType="{numbering}" textWrap="{}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None""#, WRAP_NAMES[o.wrap as usize]))
    }

    fn caption(&mut self, c: &Option<Caption>, width: i32) -> String {
        let Some(c) = c else { return String::new() };
        let side = match c.side {
            CaptionSide::Left => "LEFT",
            CaptionSide::Right => "RIGHT",
            CaptionSide::Top => "TOP",
            CaptionSide::Bottom => "BOTTOM",
        };
        let cw = if c.width > 0 { c.width } else { width };
        let body = self.paragraphs(&c.paragraphs, Place::Other);
        format!(r#"<hp:caption side="{side}" fullSz="0" width="{cw}" gap="{}" lastWidth="{width}">{}</hp:caption>"#, c.gap, sub_list(VAlign::Top, cw, 0, &body))
    }

    fn table(&mut self, t: &Table, o: &Obj) -> String {
        let (cols, at) = cell_columns(t);
        let heights = row_heights(t);
        let (id, attrs) = self.head_attrs(o, "TABLE");
        let fill = self.ids.fill_id(t.border_fill);
        let pad = t.rows.iter().flatten().next().map(|c| c.padding).unwrap_or([141, 510, 141, 510]);
        let caption = self.caption(&t.caption, t.width);
        let mut x = format!(
            r#"<hp:tbl {attrs} pageBreak="CELL" repeatHeader="{}" rowCnt="{}" colCnt="{cols}" cellSpacing="0" borderFillIDRef="{fill}" noAdjust="0">{}{caption}<hp:inMargin left="{}" right="{}" top="{}" bottom="{}"/>"#,
            (t.repeat_rows > 0) as u8,
            t.rows.len(),
            Self::pos(o),
            pad[3],
            pad[1],
            pad[0],
            pad[2]
        );
        let _ = id;
        for (r, row) in t.rows.iter().enumerate() {
            x.push_str("<hp:tr>");
            for (k, c) in row.iter().enumerate() {
                let h: i32 = heights[r..(r + c.row_span as usize).min(heights.len())].iter().sum();
                let fill = self.ids.fill_id(c.border_fill);
                let body = self.paragraphs(&c.paragraphs, Place::Other);
                let inner = (c.width - c.padding[1] - c.padding[3]).max(0);
                x.push_str(&format!(
                    r#"<hp:tc name="" header="{}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="{fill}">{}<hp:cellAddr colAddr="{}" rowAddr="{r}"/><hp:cellSpan colSpan="{}" rowSpan="{}"/><hp:cellSz width="{}" height="{}"/><hp:cellMargin left="{}" right="{}" top="{}" bottom="{}"/></hp:tc>"#,
                    (r < t.repeat_rows) as u8,
                    sub_list(c.v_align, inner, 0, &body),
                    at[r][k],
                    c.col_span,
                    c.row_span,
                    c.width,
                    h.max(c.height),
                    c.padding[3],
                    c.padding[1],
                    c.padding[0],
                    c.padding[2]
                ));
            }
            x.push_str("</hp:tr>");
        }
        x.push_str("</hp:tbl>");
        x
    }

    fn equation(&mut self, e: &Equation) -> String {
        let (w, h, base) = equation::size_of(e);
        let o = Obj::of(e.placement.as_ref(), w, h);
        let (_, attrs) = self.head_attrs(&o, "EQUATION");
        let mut o = o;
        o.margin = [e.margin[0].max(0), e.margin[1].max(0), 0, 0];
        format!(
            r#"<hp:equation {attrs} version="Equation Version 60" baseLine="{base}" textColor="{}" baseUnit="{}" lineMode="CHAR" font="HancomEQN">{}<hp:shapeComment/><hp:script>{}</hp:script></hp:equation>"#,
            e.color,
            e.font_size.max(100),
            Self::pos(&o),
            escape(&equation::to_script(e))
        )
    }

    /// 그리기 개체. top이 있으면 맨 바깥 개체 (위치 · 캡션을 적는다), 없으면 묶음 안 개체.
    fn shape(&mut self, s: &Shape, top: Option<&Obj>, level: u32) -> String {
        let w = self.ids.w;
        let (sw, sh) = (s.width.max(1), s.height.max(1));
        let picture = match &s.kind {
            ShapeKind::Picture { image, .. } => w.pic(image),
            _ => None,
        };
        let tag = match &s.kind {
            ShapeKind::Rect { .. } => "rect",
            ShapeKind::Ellipse => "ellipse",
            ShapeKind::Line { .. } => "line",
            ShapeKind::Polygon { closed: true, .. } => "polygon",
            ShapeKind::Polygon { closed: false, .. } => "curve",
            ShapeKind::Picture { .. } if picture.is_some() => "pic",
            ShapeKind::Picture { .. } => "rect",
            ShapeKind::Group { .. } => "container",
        };
        let numbering = if tag == "pic" || tag == "container" || top.is_none() { "PICTURE" } else { "PICTURE" };
        let o = top.map(|o| Obj { margin: o.margin, ..*o }).unwrap_or_else(|| Obj::of(None, sw, sh));
        let (id, attrs) = self.head_attrs(&o, numbering);
        let mut extra = format!(r#" href="" groupLevel="{level}" instid="{id}""#);
        match &s.kind {
            ShapeKind::Rect { radius } => extra.push_str(&format!(r#" ratio="{}""#, radius.round().clamp(0.0, 50.0) as i32)),
            ShapeKind::Picture { .. } if picture.is_some() => extra.push_str(r#" reverse="0""#),
            ShapeKind::Picture { .. } => extra.push_str(r#" ratio="0""#),
            ShapeKind::Ellipse => extra.push_str(r#" intervalDirty="0" hasArcPr="0" arcType="NORMAL""#),
            ShapeKind::Line { .. } => extra.push_str(r#" isReverseHV="0""#),
            _ => {}
        }
        let (x, y) = if top.is_some() { (0, 0) } else { (s.x, s.y) };
        let rot = s.rotation.rem_euclid(360.0).round() as i32;
        let mut xml = format!(
            r#"<hp:{tag} {attrs}{extra}><hp:offset x="{x}" y="{y}"/><hp:orgSz width="{sw}" height="{sh}"/><hp:curSz width="{sw}" height="{sh}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="{rot}" centerX="{}" centerY="{}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="{x}" e4="0" e5="1" e6="{y}"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>"#,
            sw / 2,
            sh / 2
        );
        match &s.kind {
            ShapeKind::Picture { clip, effect, .. } if picture.is_some() => {
                let (i, pic) = picture.unwrap_or((0, &w.pics[0]));
                let (dw, dh) = ((pic.px.0 * 75) as i32, (pic.px.1 * 75) as i32);
                let (cl, ct, cr, cb) = match clip {
                    Some(c) => ((c.left * dw as f32) as i32, (c.top * dh as f32) as i32, dw - (c.right * dw as f32) as i32, dh - (c.bottom * dh as f32) as i32),
                    None => (0, 0, dw, dh),
                };
                let e = effect.clone().unwrap_or_default();
                let kind = if e.gray {
                    "GRAY_SCALE"
                } else if e.black_white {
                    "BLACK_WHITE"
                } else {
                    "REAL_PIC"
                };
                if let Some(l) = &s.line {
                    xml.push_str(&line_shape(Some(l)));
                }
                xml.push_str(&format!(
                    r#"<hc:img binaryItemIDRef="image{}" bright="{}" contrast="{}" effect="{kind}" alpha="0"/><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="{sw}" y="0"/><hc:pt2 x="{sw}" y="{sh}"/><hc:pt3 x="0" y="{sh}"/></hp:imgRect><hp:imgClip left="{cl}" right="{cr}" top="{ct}" bottom="{cb}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="{dw}" dimheight="{dh}"/><hp:effects/>"#,
                    i + 1,
                    e.bright.clamp(-100, 100),
                    e.contrast.clamp(-100, 100)
                ));
            }
            ShapeKind::Group { children } => {
                for c in children {
                    xml.push_str(&self.shape(c, None, level + 1));
                }
            }
            kind => {
                let missing = matches!(kind, ShapeKind::Picture { .. });
                let line = if missing { Some(ShapeLine { color: "#BFBFBF".into(), width: 75, style: BorderStyle::Dashed, head: None, tail: None }) } else { s.line.clone() };
                xml.push_str(&line_shape(line.as_ref()));
                xml.push_str(&self.fill_brush(s.fill.as_ref().filter(|_| !matches!(kind, ShapeKind::Line { .. }))));
                xml.push_str(&shadow(s.shadow.as_ref()));
                if let Some(t) = &s.text {
                    let body = self.paragraphs(&t.paragraphs, Place::Other);
                    let [pt, pr, pb, pl] = t.padding;
                    xml.push_str(&format!(
                        r#"<hp:drawText lastWidth="{sw}" name="" editable="0">{}<hp:textMargin left="{pl}" right="{pr}" top="{pt}" bottom="{pb}"/></hp:drawText>"#,
                        sub_list(t.v_align, (sw - pl - pr).max(0), (sh - pt - pb).max(0), &body)
                    ));
                }
                let pt = |px: f32, py: f32| ((px * sw as f32).round() as i32, (py * sh as f32).round() as i32);
                match kind {
                    ShapeKind::Ellipse => xml.push_str(&format!(
                        r#"<hc:center x="{}" y="{}"/><hc:ax1 x="{sw}" y="{}"/><hc:ax2 x="{}" y="{sh}"/><hc:start1 x="0" y="0"/><hc:end1 x="0" y="0"/><hc:start2 x="0" y="0"/><hc:end2 x="0" y="0"/>"#,
                        sw / 2,
                        sh / 2,
                        sh / 2,
                        sw / 2
                    )),
                    ShapeKind::Line { x1, y1, x2, y2 } => {
                        let (a, b) = (pt(*x1, *y1), pt(*x2, *y2));
                        xml.push_str(&format!(r#"<hc:startPt x="{}" y="{}"/><hc:endPt x="{}" y="{}"/>"#, a.0, a.1, b.0, b.1));
                    }
                    ShapeKind::Polygon { points, closed: true } => {
                        for p in points {
                            let (a, b) = pt(p[0], p[1]);
                            xml.push_str(&format!(r#"<hc:pt x="{a}" y="{b}"/>"#));
                        }
                    }
                    ShapeKind::Polygon { points, closed: false } => {
                        for k in points.windows(2) {
                            let (a, b) = (pt(k[0][0], k[0][1]), pt(k[1][0], k[1][1]));
                            xml.push_str(&format!(r#"<hp:seg type="LINE" x1="{}" y1="{}" x2="{}" y2="{}"/>"#, a.0, a.1, b.0, b.1));
                        }
                    }
                    _ => xml.push_str(&format!(r#"<hc:pt0 x="0" y="0"/><hc:pt1 x="{sw}" y="0"/><hc:pt2 x="{sw}" y="{sh}"/><hc:pt3 x="0" y="{sh}"/>"#)),
                }
            }
        }
        if let Some(o) = top {
            xml.push_str(&Self::pos(&Obj { w: sw, h: sh, ..*o }));
            xml.push_str(&self.caption(&s.caption, sw));
        }
        xml.push_str(&format!("<hp:shapeComment/></hp:{tag}>"));
        xml
    }

    fn fill_brush(&mut self, f: Option<&ShapeFill>) -> String {
        match f {
            None => String::new(),
            Some(ShapeFill::Color { color, opacity }) => format!(
                r##"<hc:fillBrush><hc:winBrush faceColor="{color}" hatchColor="#000000" alpha="{}"/></hc:fillBrush>"##,
                ((1.0 - opacity.clamp(0.0, 1.0)) * 255.0).round() as i32
            ),
            Some(ShapeFill::Gradient { colors, angle }) => {
                let list: String = colors.iter().map(|c| format!(r#"<hc:color value="{c}"/>"#)).collect();
                format!(
                    r#"<hc:fillBrush><hc:gradation type="LINEAR" angle="{}" centerX="0" centerY="0" step="255" colorNum="{}" stepCenter="50" alpha="0">{list}</hc:gradation></hc:fillBrush>"#,
                    angle.rem_euclid(360),
                    colors.len()
                )
            }
            Some(ShapeFill::Image { image }) => match self.ids.w.pic(image) {
                Some((i, _)) => format!(
                    r#"<hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="image{}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush>"#,
                    i + 1
                ),
                None => String::new(),
            },
        }
    }

    // ───── header.xml ─────

    fn header(&mut self, sections: usize) -> String {
        let ids = &mut self.ids;
        if ids.fonts.is_empty() {
            ids.fonts.push("함초롬바탕".into());
        }
        let fonts: String = ids.fonts.iter().enumerate().map(|(i, f)| format!(r#"<hh:font id="{i}" face="{}" type="TTF" isEmbedded="0"/>"#, escape_attr(f))).collect();
        let faces: String = LANGS.iter().map(|(lang, _)| format!(r#"<hh:fontface lang="{lang}" fontCnt="{}">{fonts}</hh:fontface>"#, ids.fonts.len())).collect();

        let fills: String = ids.fills.iter().enumerate().map(|(i, f)| border_fill(i as u32 + 1, f)).collect();

        let mut chars = String::new();
        for (i, c) in ids.chars.iter().enumerate() {
            chars.push_str(&char_pr(i, c, ids.w.chr(c.style)));
        }

        let tabs: String = ids
            .tabs
            .iter()
            .enumerate()
            .map(|(i, t)| {
                let items = |scale: i32, unit: &str| -> String {
                    t.stops
                        .iter()
                        .map(|(pos, kind, leader)| {
                            let kind = match kind {
                                TabKind::Left => "LEFT",
                                TabKind::Right => "RIGHT",
                                TabKind::Center => "CENTER",
                                TabKind::Decimal => "DECIMAL",
                            };
                            let leader = leader.map(line_type).unwrap_or("NONE");
                            format!(r#"<hh:tabItem pos="{}" type="{kind}" leader="{leader}"{unit}/>"#, pos * scale)
                        })
                        .collect()
                };
                let body = if t.stops.is_empty() {
                    String::new()
                } else {
                    format!(r#"<hp:switch><hp:case hp:required-namespace="{UNIT_CHAR}">{}</hp:case><hp:default>{}</hp:default></hp:switch>"#, items(1, r#" unit="HWPUNIT""#), items(2, ""))
                };
                if body.is_empty() {
                    format!(r#"<hh:tabPr id="{i}" autoTabLeft="0" autoTabRight="{}"/>"#, t.auto_right as u8)
                } else {
                    format!(r#"<hh:tabPr id="{i}" autoTabLeft="0" autoTabRight="{}">{body}</hh:tabPr>"#, t.auto_right as u8)
                }
            })
            .collect();

        let numberings: String = ids
            .numberings
            .iter()
            .enumerate()
            .map(|(i, levels)| {
                let heads: String = levels
                    .iter()
                    .enumerate()
                    .map(|(k, l)| {
                        format!(
                            r#"<hh:paraHead start="{}" level="{}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="{}" charPrIDRef="4294967295" checkable="0">{}</hh:paraHead>"#,
                            l.start,
                            k + 1,
                            number_name(l.shape),
                            escape(&l.format)
                        )
                    })
                    .collect();
                format!(r#"<hh:numbering id="{}" start="0">{heads}</hh:numbering>"#, i + 1)
            })
            .collect();
        let bullets: String = ids
            .bullets
            .iter()
            .enumerate()
            .map(|(i, b)| {
                format!(
                    r#"<hh:bullet id="{}" char="{}" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/></hh:bullet>"#,
                    i + 1,
                    escape_attr(b)
                )
            })
            .collect();
        let paras: String = ids.paras.iter().enumerate().map(|(i, p)| para_pr(i, p)).collect();

        let mut x = format!(r#"{HEAD}<hh:head {NS} version="1.5" secCnt="{sections}"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>"#);
        x.push_str(&format!(r#"<hh:fontfaces itemCnt="7">{faces}</hh:fontfaces>"#));
        x.push_str(&format!(r#"<hh:borderFills itemCnt="{}">{fills}</hh:borderFills>"#, ids.fills.len()));
        x.push_str(&format!(r#"<hh:charProperties itemCnt="{}">{chars}</hh:charProperties>"#, ids.chars.len()));
        x.push_str(&format!(r#"<hh:tabProperties itemCnt="{}">{tabs}</hh:tabProperties>"#, ids.tabs.len()));
        if !ids.numberings.is_empty() {
            x.push_str(&format!(r#"<hh:numberings itemCnt="{}">{numberings}</hh:numberings>"#, ids.numberings.len()));
        }
        if !ids.bullets.is_empty() {
            x.push_str(&format!(r#"<hh:bullets itemCnt="{}">{bullets}</hh:bullets>"#, ids.bullets.len()));
        }
        x.push_str(&format!(r#"<hh:paraProperties itemCnt="{}">{paras}</hh:paraProperties>"#, ids.paras.len()));
        x.push_str(r#"<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>"#);
        x.push_str(r#"</hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption><hh:trackchageConfig flags="56"/></hh:head>"#);
        x
    }

    // ───── 패키지 ─────

    fn pack(&self, header: String, sections: Vec<String>) -> Result<Vec<u8>, String> {
        let w = self.ids.w;
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let deflated = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let put = |zip: &mut ZipWriter<Cursor<Vec<u8>>>, name: &str, data: &[u8], opt| -> Result<(), String> {
            zip.start_file(name, opt).map_err(|e| e.to_string())?;
            zip.write_all(data).map_err(|e| e.to_string())
        };
        put(&mut zip, "mimetype", b"application/hwp+zip", stored)?;
        let version = format!(
            r#"{HEAD}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" application="omnidoc" appVersion="1.0"/>"#
        );
        put(&mut zip, "version.xml", version.as_bytes(), stored)?;
        put(&mut zip, "Contents/header.xml", header.as_bytes(), deflated)?;
        let mut items = String::from(r#"<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>"#);
        let mut spine = String::from(r#"<opf:itemref idref="header" linear="yes"/>"#);
        for (i, p) in w.pics.iter().enumerate() {
            let name = format!("BinData/image{}.{}", i + 1, p.ext);
            put(&mut zip, &name, &p.bytes, stored)?;
            items.push_str(&format!(r#"<opf:item id="image{}" href="{name}" media-type="{}" isEmbeded="1"/>"#, i + 1, p.mime));
        }
        for (i, s) in sections.iter().enumerate() {
            put(&mut zip, &format!("Contents/section{i}.xml"), s.as_bytes(), deflated)?;
            items.push_str(&format!(r#"<opf:item id="section{i}" href="Contents/section{i}.xml" media-type="application/xml"/>"#));
            spine.push_str(&format!(r#"<opf:itemref idref="section{i}" linear="yes"/>"#));
        }
        for (i, m) in self.masters.iter().enumerate() {
            put(&mut zip, &format!("Contents/masterpage{i}.xml"), m.as_bytes(), deflated)?;
            items.push_str(&format!(r#"<opf:item id="masterpage{i}" href="Contents/masterpage{i}.xml" media-type="application/xml"/>"#));
        }
        items.push_str(r#"<opf:item id="settings" href="settings.xml" media-type="application/xml"/>"#);
        let preview: String = {
            let mut t = String::new();
            for s in &w.secs {
                for p in &s.paras {
                    for i in &p.inlines {
                        if let Inline::Text { text, .. } = i {
                            t.push_str(text);
                        }
                    }
                    t.push_str("\r\n");
                    if t.len() > 1000 {
                        break;
                    }
                }
            }
            t
        };
        put(&mut zip, "Preview/PrvText.txt", preview.as_bytes(), deflated)?;
        let settings = format!(
            r#"{HEAD}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>"#
        );
        put(&mut zip, "settings.xml", settings.as_bytes(), deflated)?;
        let container = format!(
            r#"{HEAD}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>"#
        );
        put(&mut zip, "META-INF/container.xml", container.as_bytes(), deflated)?;
        put(&mut zip, "META-INF/manifest.xml", format!(r#"{HEAD}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>"#).as_bytes(), deflated)?;
        let hpf = format!(
            r#"{HEAD}<opf:package {NS} version="" unique-identifier="" id=""><opf:metadata><opf:title/><opf:language>ko</opf:language></opf:metadata><opf:manifest>{items}</opf:manifest><opf:spine>{spine}</opf:spine></opf:package>"#
        );
        put(&mut zip, "Contents/content.hpf", hpf.as_bytes(), deflated)?;
        Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
    }
}

fn col_pr(c: Option<&Columns>) -> String {
    let (count, gap, line) = match c {
        Some(c) => (c.count.clamp(1, 255), c.gap, c.line.as_ref()),
        None => (1, 0, None),
    };
    let line = line
        .map(|l| format!(r#"<hp:colLine type="{}" width="{} mm" color="{}"/>"#, line_type(l.style), WIDTH_MM[width_index(l.width) as usize], l.color))
        .unwrap_or_default();
    format!(r#"<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="{count}" sameSz="1" sameGap="{gap}">{line}</hp:colPr></hp:ctrl>"#)
}

fn hyperlink_begin(id: u32, url: &str) -> String {
    format!(
        r#"<hp:ctrl><hp:fieldBegin id="{id}" type="HYPERLINK" name="" editable="0" dirty="0" zorder="-1" fieldid="{id}" metaTag=""><hp:parameters cnt="6" name=""><hp:integerParam name="Prop">0</hp:integerParam><hp:stringParam name="Command">{}</hp:stringParam><hp:stringParam name="Path">{}</hp:stringParam><hp:stringParam name="Category">HWPHYPERLINK_TYPE_URL</hp:stringParam><hp:stringParam name="TargetType">HWPHYPERLINK_TARGET_BOOKMARK</hp:stringParam><hp:stringParam name="DocOpenType">HWPHYPERLINK_JUMP_CURRENTTAB</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>"#,
        escape(&hyperlink_command(url)),
        escape(url)
    )
}

fn line_shape(l: Option<&ShapeLine>) -> String {
    let Some(l) = l else {
        return r##"<hp:lineShape color="#000000" width="0" style="NONE" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>"##.into();
    };
    let arrow = |a: &Option<Arrow>| match a {
        None => ("NORMAL", 1, "MEDIUM_MEDIUM".to_string()),
        Some(a) => {
            let kind = match a.kind.as_str() {
                "spear" => "SPEAR",
                "concave" => "CONCAVE_ARROW",
                "diamond" => "EMPTY_DIAMOND",
                "circle" => "EMPTY_CIRCLE",
                "box" => "EMPTY_BOX",
                _ => "ARROW",
            };
            let n = |v: u8| ["SMALL", "MEDIUM", "LARGE"][v.min(2) as usize];
            (kind, a.filled as u8, format!("{}_{}", n(a.size / 3), n(a.size % 3)))
        }
    };
    let (hs, hf, hz) = arrow(&l.head);
    let (ts, tf, tz) = arrow(&l.tail);
    format!(
        r#"<hp:lineShape color="{}" width="{}" style="{}" endCap="FLAT" headStyle="{hs}" tailStyle="{ts}" headfill="{hf}" tailfill="{tf}" headSz="{hz}" tailSz="{tz}" outlineStyle="NORMAL" alpha="0"/>"#,
        l.color,
        l.width.max(0),
        line_type(l.style)
    )
}

fn shadow(s: Option<&ShapeShadow>) -> String {
    match s {
        None => r##"<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>"##.into(),
        Some(s) => {
            let kind = match (s.x >= 0, s.y >= 0) {
                (true, true) => "PARALLEL_RIGHTBOTTOM",
                (false, true) => "PARALLEL_LEFTBOTTOM",
                (true, false) => "PARALLEL_RIGHTTOP",
                (false, false) => "PARALLEL_LEFTTOP",
            };
            format!(
                r#"<hp:shadow type="{kind}" color="{}" offsetX="{}" offsetY="{}" alpha="{}"/>"#,
                s.color,
                s.x,
                s.y,
                ((1.0 - s.opacity.clamp(0.0, 1.0)) * 255.0).round() as i32
            )
        }
    }
}

fn border_fill(id: u32, f: &Fill) -> String {
    let side = |name: &str, b: &Option<Border>| match b {
        Some(b) => format!(r#"<hh:{name} type="{}" width="{} mm" color="{}"/>"#, line_type(b.style), WIDTH_MM[width_index(b.width) as usize], b.color),
        None => format!(r##"<hh:{name} type="NONE" width="0.12 mm" color="#000000"/>"##),
    };
    let diagonal = match f.slash.as_ref().or(f.back_slash.as_ref()) {
        Some(b) => format!(r#"<hh:diagonal type="{}" width="{} mm" color="{}"/>"#, line_type(b.style), WIDTH_MM[width_index(b.width) as usize], b.color),
        None => r##"<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>"##.into(),
    };
    let on = |b: &Option<Border>| if b.is_some() { "CENTER" } else { "NONE" };
    let fill = match &f.background {
        Some(c) => format!(r##"<hc:fillBrush><hc:winBrush faceColor="{c}" hatchColor="#999999" alpha="0"/></hc:fillBrush>"##),
        None if id == 2 => r##"<hc:fillBrush><hc:winBrush faceColor="none" hatchColor="#999999" alpha="0"/></hc:fillBrush>"##.into(),
        None => String::new(),
    };
    format!(
        r#"<hh:borderFill id="{id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="{}" Crooked="0" isCounter="0"/><hh:backSlash type="{}" Crooked="0" isCounter="0"/>{}{}{}{}{diagonal}{fill}</hh:borderFill>"#,
        on(&f.slash),
        on(&f.back_slash),
        side("leftBorder", &f.left),
        side("rightBorder", &f.right),
        side("topBorder", &f.top),
        side("bottomBorder", &f.bottom),
    )
}

fn char_pr(id: usize, c: &Char, s: &CharStyle) -> String {
    let all = |v: i32| LANGS.iter().map(|(_, k)| format!(r#" {k}="{v}""#)).collect::<String>();
    let fonts = format!(
        r#"<hh:fontRef hangul="{h}" latin="{l}" hanja="{h}" japanese="{h}" other="{l}" symbol="{l}" user="{l}"/>"#,
        h = c.hangul,
        l = c.latin
    );
    let sym = match s.emphasis.as_deref() {
        Some("circle") => "RING_ABOVE",
        Some("under-dot") => "DOT_BELOW",
        Some(_) => "DOT_ABOVE",
        None => "NONE",
    };
    let shade = s.shade.as_deref().unwrap_or("none");
    let mut x = format!(
        r#"<hh:charPr id="{id}" height="{}" textColor="{}" shadeColor="{shade}" useFontSpace="0" useKerning="0" symMark="{sym}" borderFillIDRef="2">{fonts}<hh:ratio{}/><hh:spacing{}/><hh:relSz{}/><hh:offset{}/>"#,
        ((s.size * 100.0).round() as i32).clamp(100, 409600),
        s.color,
        all(s.ratio.clamp(50, 200)),
        all(s.letter_spacing.clamp(-50, 50)),
        all(100),
        all(0)
    );
    if s.italic {
        x.push_str("<hh:italic/>");
    }
    if s.bold {
        x.push_str("<hh:bold/>");
    }
    let shape = match s.underline_style.as_deref() {
        Some("dashed") => "DASH",
        Some("dotted") => "DOT",
        Some("double") => "DOUBLE_SLIM",
        Some("wavy") => "WAVE",
        Some("thick") => "THICK_3D",
        _ => "SOLID",
    };
    let ucolor = s.underline_color.as_deref().unwrap_or(&s.color);
    x.push_str(&format!(r#"<hh:underline type="{}" shape="{shape}" color="{ucolor}"/>"#, if s.underline { "BOTTOM" } else { "NONE" }));
    x.push_str(&format!(r#"<hh:strikeout shape="{}" color="{}"/>"#, if s.strike { "SOLID" } else { "NONE" }, s.color));
    x.push_str(&format!(r#"<hh:outline type="{}"/>"#, if s.outline { "SOLID" } else { "NONE" }));
    match &s.text_shadow {
        Some(t) => x.push_str(&format!(r#"<hh:shadow type="DROP" color="{}" offsetX="{}" offsetY="{}"/>"#, t.color, t.x, t.y)),
        None => x.push_str(r##"<hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/>"##),
    }
    if s.emboss {
        x.push_str("<hh:emboss/>");
    }
    if s.engrave {
        x.push_str("<hh:engrave/>");
    }
    if s.superscript {
        x.push_str("<hh:supscript/>");
    } else if s.subscript {
        x.push_str("<hh:subscript/>");
    }
    x.push_str("</hh:charPr>");
    x
}

fn para_pr(id: usize, p: &Para) -> String {
    let align = match p.align {
        Align::Left => "LEFT",
        Align::Right => "RIGHT",
        Align::Center => "CENTER",
        Align::Justify => "JUSTIFY",
        Align::Distribute => "DISTRIBUTE",
    };
    let head = match p.head.0 {
        Head::None => "NONE",
        Head::Outline => "OUTLINE",
        Head::Number => "NUMBER",
        Head::Bullet => "BULLET",
    };
    let kind = match p.spacing.0 {
        Spacing::Percent => "PERCENT",
        Spacing::Fixed => "FIXED",
        Spacing::Between => "BETWEEN_LINES",
        Spacing::AtLeast => "AT_LEAST",
    };
    let margin = |scale: i32| {
        let line = if p.spacing.0 == Spacing::Percent { p.spacing.1 } else { p.spacing.1 * scale };
        format!(
            r#"<hh:margin><hc:intent value="{}" unit="HWPUNIT"/><hc:left value="{}" unit="HWPUNIT"/><hc:right value="{}" unit="HWPUNIT"/><hc:prev value="{}" unit="HWPUNIT"/><hc:next value="{}" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="{kind}" value="{line}" unit="HWPUNIT"/>"#,
            p.indent * scale,
            p.left * scale,
            p.right * scale,
            p.before * scale,
            p.after * scale
        )
    };
    let [t, r, b, l] = p.offset;
    format!(
        r#"<hh:paraPr id="{id}" tabPrIDRef="{}" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0"><hh:align horizontal="{align}" vertical="BASELINE"/><hh:heading type="{head}" idRef="{}" level="{}"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="{}" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hp:switch><hp:case hp:required-namespace="{UNIT_CHAR}">{}</hp:case><hp:default>{}</hp:default></hp:switch><hh:border borderFillIDRef="{}" offsetLeft="{l}" offsetRight="{r}" offsetTop="{t}" offsetBottom="{b}" connect="{}" ignoreMargin="0"/></hh:paraPr>"#,
        p.tab,
        p.head.1,
        p.head.2,
        p.page_break_before as u8,
        margin(1),
        margin(2),
        if p.fill == 1 { 2 } else { p.fill },
        p.connect as u8
    )
}
