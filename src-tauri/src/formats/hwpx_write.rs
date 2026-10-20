//! HWPX 저장.
//!
//! 원본 패키지를 바탕으로 고친 부분만 새로 쓴다. 고치지 않은 문단은 원본 XML(<hp:p>)을 그대로 옮기므로
//! 아직 화면에 그리지 못하는 기능(필드 · 책갈피 · 양식 개체 등)도 저장하면서 사라지지 않는다.
//!
//! - 구역 · 표 칸 · 글상자의 문단 목록은 언제나 모델 순서대로 다시 이어 붙인다 (문단을 넣고 지운 것이 반영된다)
//! - 문단: 고치지 않았으면 원본 그대로, 안쪽(표 칸 등)만 고쳤으면 원본에서 그 부분만 바꿔 끼우고,
//!   고쳤으면(dirty) 글자 묶음을 모델에서 새로 쓴다. 그리지 않는 조각(Hidden)과 개체는 원본을 옮긴다.
//! - 편집으로 새로 만든 글자 · 문단 모양은 바탕 모양의 정의를 고쳐 header.xml에 더한다.

use super::common::{hwp_format, hyperlink_command, link_plan, wanted_link, FieldMark, LinkAct};
use std::collections::HashMap;
use super::hwpx::read_package;
use crate::model::*;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// 그림 값(열쇠 · data: URL) → (MIME, 바이트). 편집으로 넣은 그림을 패키지에 담을 때 쓴다.
pub type ImageSource<'a> = &'a dyn Fn(&str) -> Option<(String, Vec<u8>)>;

/// 원본 HWPX(바이트)와 고친 문서로 새 HWPX를 만든다
pub fn write(original: &[u8], doc: &FlowDocument, images: ImageSource) -> Result<Vec<u8>, String> {
    let mut zip = ZipArchive::new(Cursor::new(original)).map_err(|_| "원본 HWPX를 열 수 없습니다.".to_string())?;
    let package = read_package(&mut zip)?;

    // 편집으로 넣은 그림: 원본 목록(content.hpf)에 없는 그림 번호 중 문서가 쓰는 것
    let names: Vec<String> = zip.file_names().map(String::from).collect();
    let mut added: Vec<(String, String, Vec<u8>)> = Vec::new();
    for id in used_images(doc) {
        if package.images.contains_key(&id) {
            continue;
        }
        let Some((mime, bytes)) = doc.images.get(&id).and_then(|v| images(v)) else { continue };
        let ext = match mime.as_str() {
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/bmp" => "bmp",
            "image/webp" => "webp",
            _ => "png",
        };
        let href = format!("BinData/{id}.{ext}");
        if names.contains(&href) {
            return Err(format!("그림 이름이 겹칩니다: {href}"));
        }
        added.push((id, mime, bytes));
    }

    let mut parts = vec![read_text(&mut zip, &package.header)?];
    for href in &package.sections {
        parts.push(read_text(&mut zip, href)?);
    }
    if doc.sections.len() != package.sections.len() {
        return Err("구역 수가 원본과 달라 저장할 수 없습니다.".into());
    }

    let mut ctx = Ctx { parts: &parts, doc, extras: Vec::new(), next_field: std::cell::Cell::new(1_900_000_000) };
    ctx.extras = ctx.header_footer_lists()?;
    let mut replaced: Vec<(String, String)> = vec![(package.header.clone(), write_header(&ctx)?)];
    if !added.is_empty() {
        let mut hpf = read_text(&mut zip, "Contents/content.hpf")?;
        let items: String = added
            .iter()
            .map(|(id, mime, _)| format!(r#"<opf:item id="{id}" href="BinData/{id}.{}" media-type="{mime}" isEmbeded="1"/>"#, ext_of(mime)))
            .collect();
        let at = hpf.find("</opf:manifest>").ok_or("content.hpf에 목록이 없습니다.")?;
        hpf.insert_str(at, &items);
        replaced.push(("Contents/content.hpf".into(), hpf));
    }
    for (i, href) in package.sections.iter().enumerate() {
        replaced.push((href.clone(), ctx.section_xml(i, &doc.sections[i])?));
    }

    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i).map_err(|e| e.to_string())?;
        let name = file.name().to_string();
        if let Some((_, text)) = replaced.iter().find(|(n, _)| *n == name) {
            drop(file);
            let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            out.start_file(name, options).map_err(|e| e.to_string())?;
            out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        } else {
            // 나머지(mimetype · 그림 · 설정 …)는 압축된 그대로 옮긴다
            out.raw_copy_file(file).map_err(|e| e.to_string())?;
        }
    }
    // 새 그림은 압축하지 않고 넣는다 (한글도 그림은 저장 방식으로 둔다)
    for (id, mime, bytes) in &added {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        out.start_file(format!("BinData/{id}.{}", ext_of(mime)), options).map_err(|e| e.to_string())?;
        out.write_all(bytes).map_err(|e| e.to_string())?;
    }
    Ok(out.finish().map_err(|e| e.to_string())?.into_inner())
}

fn ext_of(mime: &str) -> &'static str {
    match mime {
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/webp" => "webp",
        _ => "png",
    }
}

/// 문서(본문 · 표 칸 · 글상자 …)가 쓰는 그림 번호들
fn used_images(doc: &FlowDocument) -> Vec<String> {
    fn paras(ps: &[Paragraph], out: &mut Vec<String>) {
        for p in ps {
            for i in &p.inlines {
                match i {
                    Inline::Shape(s) => shape(s, out),
                    Inline::Table(t) => t.rows.iter().flatten().for_each(|c| paras(&c.paragraphs, out)),
                    Inline::Note { paragraphs, .. } => paras(paragraphs, out),
                    _ => {}
                }
            }
        }
    }
    fn shape(s: &Shape, out: &mut Vec<String>) {
        match &s.kind {
            ShapeKind::Picture { image, .. } if !out.contains(image) => out.push(image.clone()),
            ShapeKind::Group { children } => children.iter().for_each(|c| shape(c, out)),
            _ => {}
        }
        if let Some(t) = &s.text {
            paras(&t.paragraphs, out);
        }
    }
    let mut out = Vec::new();
    for s in &doc.sections {
        paras(&s.paragraphs, &mut out);
    }
    out
}

fn read_text(zip: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Result<String, String> {
    let mut entry = zip.by_name(name).map_err(|_| format!("문서 안에 {name} 이(가) 없습니다."))?;
    let mut s = String::new();
    entry.read_to_string(&mut s).map_err(|e| format!("{name} 읽기 실패: {e}"))?;
    Ok(s)
}

struct Ctx<'a> {
    /// 0 = header.xml, 1.. = 구역
    parts: &'a [String],
    doc: &'a FlowDocument,
    /// 고친 머리말 · 꼬리말 문단 목록 (원본 위치, 새 XML). 본문 문단 안 컨트롤에 들어 있어서
    /// 그 문단을 옮겨 쓸 때 함께 바꿔 끼운다.
    extras: Vec<(Src, String)>,
    /// 새 하이퍼링크 필드 번호
    next_field: std::cell::Cell<u32>,
}

impl Ctx<'_> {
    fn slice(&self, src: Src) -> Result<&str, String> {
        self.parts
            .get(src.part as usize)
            .and_then(|t| t.get(src.start as usize..src.end as usize))
            .ok_or_else(|| "원본 위치가 맞지 않습니다.".to_string())
    }

    /// 고친 머리말 · 꼬리말 목록 (같은 원본을 이어받은 구역이 여럿이어도 한 번만)
    fn header_footer_lists(&self) -> Result<Vec<(Src, String)>, String> {
        let mut out: Vec<(Src, String)> = Vec::new();
        for section in &self.doc.sections {
            for hf in section.headers.iter().chain(&section.footers) {
                let Some(list) = hf.list else { continue };
                if out.iter().any(|(r, _)| *r == list) || hf.paragraphs.iter().all(clean_paragraph) {
                    continue;
                }
                out.push((list, self.paragraphs_xml(&hf.paragraphs)?));
            }
        }
        Ok(out)
    }

    fn has_extras(&self, src: Src) -> bool {
        self.extras.iter().any(|(r, _)| r.part == src.part && r.start >= src.start && r.end <= src.end)
    }

    /// src 범위 원본에서 안쪽 범위들을 바꿔 끼운다 (바꿀 범위는 서로 겹치지 않아야 한다).
    /// 고친 머리말 · 꼬리말 목록이 범위 안에 있으면(다른 바꿀 범위와 겹치지 않을 때) 함께 바꾼다.
    fn splice(&self, src: Src, mut replacements: Vec<(Src, String)>) -> Result<String, String> {
        for (r, xml) in &self.extras {
            let overlaps = replacements.iter().any(|(o, _)| o.part == r.part && o.start < r.end && r.start < o.end);
            if !overlaps {
                replacements.push((*r, xml.clone()));
            }
        }
        replacements.retain(|(r, _)| r.part == src.part && r.start >= src.start && r.end <= src.end);
        replacements.sort_by_key(|(r, _)| r.start);
        let text = &self.parts[src.part as usize];
        let mut out = String::new();
        let mut at = src.start as usize;
        for (r, xml) in replacements {
            if (r.start as usize) < at {
                return Err("바꿔 끼울 범위가 겹칩니다.".into());
            }
            out.push_str(&text[at..r.start as usize]);
            out.push_str(&xml);
            at = r.end as usize;
        }
        out.push_str(&text[at..src.end as usize]);
        Ok(out)
    }

    fn section_xml(&self, index: usize, section: &Section) -> Result<String, String> {
        let text = &self.parts[index + 1];
        let xml = match section.list {
            Some(list) => {
                let whole = Src { part: index as u32 + 1, start: 0, end: text.len() as u32 };
                self.splice(whole, vec![(list, self.paragraphs_xml(&section.paragraphs)?)])?
            }
            None => text.clone(),
        };
        Ok(patch_page(&xml, &section.page))
    }

    fn paragraphs_xml(&self, paragraphs: &[Paragraph]) -> Result<String, String> {
        paragraphs.iter().map(|p| self.paragraph_xml(p)).collect()
    }

    fn paragraph_xml(&self, p: &Paragraph) -> Result<String, String> {
        match p.src {
            Some(src) if !p.dirty => {
                if clean_paragraph(p) && !self.has_extras(src) {
                    Ok(self.slice(src)?.to_string())
                } else {
                    // 문단은 그대로 두고 안쪽(표 칸 · 글상자 · 각주)만 바꿔 끼운다
                    let mut reps = Vec::new();
                    for inline in &p.inlines {
                        if let (Some(r), false) = (inline_src(inline), clean_inline(inline)) {
                            reps.push((r, self.object_xml(inline)?));
                        }
                    }
                    self.splice(src, reps)
                }
            }
            _ => self.regenerate(p),
        }
    }

    /// 개체(표 · 도형 · 각주 …)의 XML. 안쪽 문단 목록을 바꿔 끼운다.
    fn object_xml(&self, inline: &Inline) -> Result<String, String> {
        if let Inline::Table(t) = inline {
            if t.src.is_none() || t.dirty {
                return self.table_xml(t);
            }
        }
        if let Inline::Shape(s) = inline {
            if let (None, ShapeKind::Picture { image, .. }) = (s.src, &s.kind) {
                return Ok(picture_xml(image, s));
            }
        }
        // 새로 넣은 각주 · 미주와 자동 번호
        if let Inline::Note { src: None, endnote, paragraphs, .. } = inline {
            let tag = if *endnote { "endNote" } else { "footNote" };
            return Ok(format!(
                r#"<hp:ctrl><hp:{tag} number="0" suffixChar="41" instId="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">{}</hp:subList></hp:{tag}></hp:ctrl>"#,
                self.cell_paragraphs(paragraphs)?
            ));
        }
        if let Inline::AutoNumber { src: None, kind, number, prefix, suffix, .. } = inline {
            let kind = match kind {
                AutoNumberKind::Page => "PAGE",
                AutoNumberKind::TotalPages => "TOTAL_PAGE",
                AutoNumberKind::Footnote => "FOOTNOTE",
                AutoNumberKind::Endnote => "ENDNOTE",
                AutoNumberKind::Picture => "PICTURE",
                AutoNumberKind::Table => "TABLE",
                AutoNumberKind::Equation => "EQUATION",
            };
            return Ok(format!(
                r#"<hp:ctrl><hp:autoNum num="{number}" numType="{kind}"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="{}" suffixChar="{}" supscript="0"/></hp:autoNum></hp:ctrl>"#,
                escape_attr(prefix),
                escape_attr(suffix)
            ));
        }
        let Some(src) = inline_src(inline) else { return Ok(String::new()) };
        let mut reps = Vec::new();
        match inline {
            Inline::Table(t) => {
                for cell in t.rows.iter().flatten() {
                    if let Some(list) = cell.list {
                        reps.push((list, self.paragraphs_xml(&cell.paragraphs)?));
                    }
                }
                if let Some(caption) = &t.caption {
                    self.paragraph_reps(&caption.paragraphs, &mut reps)?;
                }
            }
            Inline::Shape(s) => self.shape_reps(s, &mut reps)?,
            Inline::Note { paragraphs, list: Some(list), .. } => reps.push((*list, self.paragraphs_xml(paragraphs)?)),
            Inline::Note { paragraphs, .. } => self.paragraph_reps(paragraphs, &mut reps)?,
            _ => {}
        }
        self.splice(src, reps)
    }

    /// 표를 모델에서 통째로 쓴다. 원본이 있으면 표 속성 · 크기 · 위치 · 캡션(첫 줄 앞까지)은 원본을 이어받는다.
    fn table_xml(&self, t: &Table) -> Result<String, String> {
        let rows = t.rows.len();
        let cols = t.col_widths.len().max(1);
        let height: i32 = t
            .rows
            .iter()
            .map(|row| row.iter().filter(|c| c.row_span <= 1).map(|c| c.height).max().unwrap_or(1000))
            .sum();
        let fill = t.border_fill.unwrap_or(0);
        let mut out = match t.src {
            Some(src) => {
                let text = self.slice(src)?;
                let head_len = text.find("<hp:tr").unwrap_or_else(|| text.rfind("</hp:tbl>").unwrap_or(text.len()));
                let head_src = Src { part: src.part, start: src.start, end: src.start + head_len as u32 };
                let mut reps = Vec::new();
                if let Some(caption) = &t.caption {
                    self.paragraph_reps(&caption.paragraphs, &mut reps)?;
                }
                let head = self.splice(head_src, reps)?;
                let tag_end = head.find('>').map_or(head.len(), |e| e + 1);
                let mut tag = head[..tag_end].to_string();
                tag = set_attr(&tag, "rowCnt", &rows.to_string());
                tag = set_attr(&tag, "colCnt", &cols.to_string());
                let rest = set_attr_all(&head[tag_end..], "hp:sz", "width", &t.width.to_string());
                format!("{tag}{}", set_attr_all(&rest, "hp:sz", "height", &height.to_string()))
            }
            None => format!(
                r#"<hp:tbl id="0" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="{}" rowCnt="{rows}" colCnt="{cols}" cellSpacing="0" borderFillIDRef="{fill}" noAdjust="0"><hp:sz width="{}" widthRelTo="ABSOLUTE" height="{height}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="283" right="283" top="283" bottom="283"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>"#,
                u8::from(t.repeat_rows > 0),
                t.width
            ),
        };

        // 칸마다 열 번호: 위 줄에서 아래로 걸친 칸이 차지한 자리를 건너뛴다
        let mut taken = vec![vec![false; cols]; rows];
        for (r, row) in t.rows.iter().enumerate() {
            out.push_str("<hp:tr>");
            let mut c = 0;
            for cell in row {
                while c < cols && taken[r][c] {
                    c += 1;
                }
                let (cs, rs) = (cell.col_span.max(1) as usize, cell.row_span.max(1) as usize);
                for rr in r..(r + rs).min(rows) {
                    for cc in c..(c + cs).min(cols) {
                        taken[rr][cc] = true;
                    }
                }
                let width: i32 = t.col_widths.iter().skip(c).take(cs).sum();
                let [top, right, bottom, left] = cell.padding;
                let v_align = match cell.v_align {
                    VAlign::Top => "TOP",
                    VAlign::Middle => "CENTER",
                    VAlign::Bottom => "BOTTOM",
                };
                out.push_str(&format!(
                    r#"<hp:tc name="" header="{}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="{}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="{v_align}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">{}</hp:subList><hp:cellAddr colAddr="{c}" rowAddr="{r}"/><hp:cellSpan colSpan="{cs}" rowSpan="{rs}"/><hp:cellSz width="{width}" height="{}"/><hp:cellMargin left="{left}" right="{right}" top="{top}" bottom="{bottom}"/></hp:tc>"#,
                    u8::from(r < t.repeat_rows),
                    cell.border_fill.unwrap_or(fill),
                    self.cell_paragraphs(&cell.paragraphs)?,
                    cell.height,
                ));
                c += cs;
            }
            out.push_str("</hp:tr>");
        }
        out.push_str("</hp:tbl>");
        Ok(out)
    }

    /// 칸 안 문단들. 빈 칸도 문단 하나는 있어야 한다.
    fn cell_paragraphs(&self, paragraphs: &[Paragraph]) -> Result<String, String> {
        if paragraphs.is_empty() {
            return self.regenerate(&Paragraph::new(0, 0, false, vec![]));
        }
        paragraphs
            .iter()
            .map(|p| {
                // 칸 안 문단은 쪽 나눔을 쓰지 않는다
                if p.page_break {
                    let mut q = p.clone();
                    q.page_break = false;
                    self.paragraph_xml(&q)
                } else {
                    self.paragraph_xml(p)
                }
            })
            .collect()
    }

    fn shape_reps(&self, shape: &Shape, reps: &mut Vec<(Src, String)>) -> Result<(), String> {
        if let Some(text) = &shape.text {
            if let Some(list) = text.list {
                reps.push((list, self.paragraphs_xml(&text.paragraphs)?));
            }
        }
        if let Some(caption) = &shape.caption {
            self.paragraph_reps(&caption.paragraphs, reps)?;
        }
        if let ShapeKind::Group { children } = &shape.kind {
            for c in children {
                self.shape_reps(c, reps)?;
            }
        }
        Ok(())
    }

    /// 목록 위치를 모르는 문단들(캡션 · 각주)은 문단마다 바꿔 끼운다
    fn paragraph_reps(&self, paragraphs: &[Paragraph], reps: &mut Vec<(Src, String)>) -> Result<(), String> {
        for p in paragraphs {
            if let (Some(src), false) = (p.src, clean_paragraph(p)) {
                reps.push((src, self.paragraph_xml(p)?));
            }
        }
        Ok(())
    }

    /// 고친 문단을 모델에서 새로 쓴다. 원본 문단의 id · 스타일 등은 이어받는다.
    /// 원본 조각이 하이퍼링크 필드 시작 · 끝인가
    fn field_mark(&self, inline: &Inline) -> FieldMark {
        let Inline::Hidden { src, .. } = inline else { return FieldMark::Other };
        let Ok(x) = self.slice(*src) else { return FieldMark::Other };
        if x.contains("<hp:fieldBegin") && x.contains(r#"type="HYPERLINK""#) {
            let command = x.split(r#"name="Command">"#).nth(1).and_then(|r| r.split('<').next()).unwrap_or("");
            let url = command.split(';').next().unwrap_or("").replace("\\:", ":");
            let lower = url.to_ascii_lowercase();
            FieldMark::Begin((lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")).then_some(url))
        } else if x.contains("<hp:fieldEnd") {
            FieldMark::End
        } else {
            FieldMark::Other
        }
    }

    fn regenerate(&self, p: &Paragraph) -> Result<String, String> {
        let start_tag = match p.src {
            Some(src) => {
                let s = self.slice(src)?;
                s[..s.find('>').unwrap_or(0)].to_string()
            }
            None => String::new(),
        };
        let keep = |name: &str, default: &str| attr_in_tag(&start_tag, name).unwrap_or_else(|| default.to_string());
        let style_break = self.doc.para_styles.get(&p.style).is_some_and(|s| s.page_break_before);
        let mut out = format!(
            r#"<hp:p id="{}" paraPrIDRef="{}" styleIDRef="{}" pageBreak="{}" columnBreak="{}" merged="0">"#,
            keep("id", "0"),
            p.style,
            keep("styleIDRef", "0"),
            u8::from(p.page_break && !style_break),
            keep("columnBreak", "0"),
        );

        let mut run: Option<u32> = None;
        let mut in_text = false;
        let close_text = |out: &mut String, in_text: &mut bool| {
            if *in_text {
                out.push_str("</hp:t>");
                *in_text = false;
            }
        };
        let open_run = |out: &mut String, run: &mut Option<u32>, in_text: &mut bool, style: u32| {
            if *run != Some(style) {
                close_text(out, in_text);
                if run.is_some() {
                    out.push_str("</hp:run>");
                }
                out.push_str(&format!(r#"<hp:run charPrIDRef="{style}">"#));
                *run = Some(style);
            }
        };

        // 하이퍼링크: 원본 필드는 그대로 두되 지우거나 주소를 바꾼 것은 고치고, 새로 단 링크는 필드를 만든다
        let plan = link_plan(&p.inlines, |x| self.field_mark(x));
        let mut open_link: Option<String> = None;
        let mut open_id: Option<u32> = None;

        // 형광펜은 글자(hp:t) 안의 시작 · 끝 표시. 글자 밖 개체를 만나면 끝내고 뒤에서 다시 시작한다.
        let mut mark: Option<&str> = None;
        for (k, inline) in p.inlines.iter().enumerate() {
            let want = wanted_link(inline, plan.covered[k], open_link.as_deref()).map(String::from);
            if want != open_link {
                let style = match inline {
                    Inline::Text { style, .. } | Inline::Tab { style } => *style,
                    _ => run.unwrap_or(p.char_style),
                };
                if mark.is_some() && in_text {
                    out.push_str("<hp:markpenEnd/>");
                    mark = None;
                }
                if let Some(id) = open_id.take() {
                    let now = run.unwrap_or(style);
                    open_run(&mut out, &mut run, &mut in_text, now);
                    close_text(&mut out, &mut in_text);
                    out.push_str(&format!(r#"<hp:ctrl><hp:fieldEnd beginIDRef="{id}" fieldid="{id}"/></hp:ctrl>"#));
                }
                open_link = None;
                if let Some(url) = want {
                    let id = self.next_field.get();
                    self.next_field.set(id + 1);
                    open_run(&mut out, &mut run, &mut in_text, style);
                    close_text(&mut out, &mut in_text);
                    out.push_str(&hyperlink_begin(id, &url));
                    open_link = Some(url);
                    open_id = Some(id);
                }
            }
            let next_mark = match inline {
                Inline::Text { mark, .. } => mark.as_deref(),
                Inline::Tab { .. } | Inline::LineBreak => mark,
                _ => None,
            };
            if mark.is_some() && mark != next_mark {
                if in_text {
                    out.push_str("<hp:markpenEnd/>");
                }
                mark = None;
            }
            match inline {
                Inline::Text { style, text, mark: m, .. } => {
                    // 글자 묶음이 바뀌면 형광펜도 거기서 끝내고 새 묶음에서 다시 시작한다
                    if mark.is_some() && run != Some(*style) {
                        if in_text {
                            out.push_str("<hp:markpenEnd/>");
                        }
                        mark = None;
                    }
                    open_run(&mut out, &mut run, &mut in_text, *style);
                    if !in_text {
                        out.push_str("<hp:t>");
                        in_text = true;
                    }
                    if let (Some(color), None) = (m.as_deref(), mark) {
                        out.push_str(&format!(r#"<hp:markpenBegin color="{color}"/>"#));
                        mark = Some(color);
                    }
                    out.push_str(&escape(text));
                }
                Inline::Tab { style } => {
                    open_run(&mut out, &mut run, &mut in_text, *style);
                    if !in_text {
                        out.push_str("<hp:t>");
                        in_text = true;
                    }
                    out.push_str(r#"<hp:tab width="4000" leader="0" type="1"/>"#);
                }
                Inline::LineBreak => {
                    let style = run.unwrap_or(p.char_style);
                    open_run(&mut out, &mut run, &mut in_text, style);
                    if !in_text {
                        out.push_str("<hp:t>");
                        in_text = true;
                    }
                    out.push_str("<hp:lineBreak/>");
                }
                Inline::Hidden { src, .. } if plan.acts[k] != LinkAct::Keep => {
                    if let LinkAct::Retarget(url) = &plan.acts[k] {
                        let style = run.unwrap_or(p.char_style);
                        open_run(&mut out, &mut run, &mut in_text, style);
                        close_text(&mut out, &mut in_text);
                        out.push_str(&retarget_hyperlink(self.slice(*src)?, url));
                    }
                }
                other => {
                    // 원본 위치가 없는 개체는 새로 만든 표만 쓴다 (나머지는 아직 새로 만들 수 없다)
                    let new_object = matches!(
                        other,
                        Inline::Table(_) | Inline::Note { .. } | Inline::AutoNumber { .. } | Inline::Shape(Shape { kind: ShapeKind::Picture { .. }, .. })
                    );
                    if inline_src(other).is_none() && !new_object {
                        continue;
                    }
                    let style = object_style(other).or(run).unwrap_or(p.char_style);
                    open_run(&mut out, &mut run, &mut in_text, style);
                    close_text(&mut out, &mut in_text);
                    out.push_str(&self.object_xml(other)?);
                }
            }
        }
        if mark.is_some() && in_text {
            out.push_str("<hp:markpenEnd/>");
        }
        if let Some(id) = open_id.take() {
            close_text(&mut out, &mut in_text);
            out.push_str(&format!(r#"<hp:ctrl><hp:fieldEnd beginIDRef="{id}" fieldid="{id}"/></hp:ctrl>"#));
        }
        close_text(&mut out, &mut in_text);
        match run {
            Some(_) => out.push_str("</hp:run>"),
            // 빈 문단도 글자 묶음 하나는 있어야 줄 높이 · 글자 모양이 정해진다
            None => out.push_str(&format!(r#"<hp:run charPrIDRef="{}"/>"#, p.char_style)),
        }
        out.push_str("</hp:p>");
        Ok(out)
    }
}

fn inline_src(inline: &Inline) -> Option<Src> {
    match inline {
        Inline::Table(t) => t.src,
        Inline::Shape(s) => s.src,
        Inline::Equation(e) => e.src,
        Inline::AutoNumber { src, .. } | Inline::Note { src, .. } => *src,
        Inline::Hidden { src, .. } => Some(*src),
        _ => None,
    }
}

fn object_style(inline: &Inline) -> Option<u32> {
    match inline {
        Inline::Equation(e) => Some(e.style),
        Inline::AutoNumber { style, .. } | Inline::Note { style, .. } => Some(*style),
        _ => None,
    }
}

/// 문단과 그 안쪽(표 칸 · 글상자 · 각주 문단)이 하나도 바뀌지 않았나
fn clean_paragraph(p: &Paragraph) -> bool {
    !p.dirty && p.src.is_some() && p.inlines.iter().all(clean_inline)
}

fn clean_inline(inline: &Inline) -> bool {
    match inline {
        Inline::Table(t) => {
            !t.dirty
                && t.src.is_some()
                && t.rows.iter().flatten().all(|c| !c.dirty && c.paragraphs.iter().all(clean_paragraph))
                && t.caption.as_ref().is_none_or(|c| c.paragraphs.iter().all(clean_paragraph))
        }
        Inline::Shape(s) => clean_shape(s),
        Inline::Note { paragraphs, src, .. } => src.is_some() && paragraphs.iter().all(clean_paragraph),
        _ => true,
    }
}

fn clean_shape(s: &Shape) -> bool {
    s.text.as_ref().is_none_or(|t| t.paragraphs.iter().all(clean_paragraph))
        && s.caption.as_ref().is_none_or(|c| c.paragraphs.iter().all(clean_paragraph))
        && match &s.kind {
            ShapeKind::Group { children } => children.iter().all(clean_shape),
            _ => true,
        }
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// 시작 태그 문자열에서 속성 값 하나 (따옴표는 " 만 쓴다고 본다)
fn attr_in_tag(tag: &str, name: &str) -> Option<String> {
    let key = format!(" {name}=\"");
    let at = tag.find(&key)? + key.len();
    let end = tag[at..].find('"')? + at;
    Some(tag[at..end].to_string())
}

/// 시작 태그의 속성 하나를 바꾸거나 더한다
fn set_attr(tag: &str, name: &str, value: &str) -> String {
    let key = format!(" {name}=\"");
    if let Some(at) = tag.find(&key) {
        let from = at + key.len();
        if let Some(len) = tag[from..].find('"') {
            return format!("{}{}{}", &tag[..from], value, &tag[from + len..]);
        }
    }
    let close = if tag.ends_with("/>") { tag.len() - 2 } else { tag.len() - 1 };
    format!("{} {name}=\"{value}\"{}", &tag[..close], &tag[close..])
}

/// XML 조각 안 이름이 name인 모든 시작(또는 빈) 태그의 속성을 바꾼다
fn set_attr_all(xml: &str, element: &str, name: &str, value: &str) -> String {
    let open = format!("<{element}");
    let mut out = String::new();
    let mut rest = xml;
    while let Some(at) = rest.find(&open) {
        let after = &rest[at + open.len()..];
        // <hh:bold 와 <hh:boldX 를 구분
        if !after.starts_with([' ', '/', '>']) {
            out.push_str(&rest[..at + open.len()]);
            rest = after;
            continue;
        }
        let end = at + rest[at..].find('>').map_or(rest.len() - at, |e| e + 1);
        out.push_str(&rest[..at]);
        out.push_str(&set_attr(&rest[at..end], name, value));
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// 빈 요소(<hh:bold/>)를 모두 빼고, on이면 닫는 태그 앞에 하나 넣는다
fn toggle_empty(xml: &str, element: &str, on: bool, close: &str) -> String {
    let mut out = xml.replace(&format!("<{element}/>"), "");
    if on {
        if let Some(at) = out.rfind(close) {
            out.insert_str(at, &format!("<{element}/>"));
        }
    }
    out
}

// ───────── header.xml ─────────

fn write_header(ctx: &Ctx) -> Result<String, String> {
    let mut header = ctx.parts[0].clone();
    let doc = ctx.doc;

    let mut chars = String::new();
    let mut char_count = 0;
    for (&id, style) in &doc.char_styles {
        if style.src.is_some() {
            continue;
        }
        let Some(base_style) = style.base.and_then(|b| doc.char_styles.get(&b)) else { continue };
        let Some(base) = base_style.src else { continue };
        let mut xml = char_pr_xml(ctx.slice(base)?, id, style);
        // 글꼴을 바꿨으면 모든 언어 글꼴 목록에 그 글꼴을 (없으면 더해) 가리킨다
        if style.fonts != base_style.fonts {
            if let Some(face) = style.fonts.last() {
                for (lang, key) in FONT_LANGS {
                    let font_id = ensure_font(&mut header, lang, face)?;
                    xml = set_attr_all(&xml, "hh:fontRef", key, &font_id.to_string());
                }
            }
        }
        chars.push_str(&xml);
        char_count += 1;
    }
    let mut paras = String::new();
    let mut para_count = 0;
    // 편집으로 새로 켠 목록 → 새 번호 정의 번호
    let mut new_lists: HashMap<String, u32> = HashMap::new();
    for (&id, style) in &doc.para_styles {
        if style.src.is_some() {
            continue;
        }
        let Some(base_style) = style.base.and_then(|b| doc.para_styles.get(&b)) else { continue };
        let Some(base) = base_style.src else { continue };
        let mut xml = para_pr_xml(ctx.slice(base)?, id, style);
        // 글머리표 · 문단 번호를 켜거나 끄거나 바꿨으면 머리(heading)를 고친다
        if style.bullet != base_style.bullet || style.list != base_style.list {
            xml = match (&style.list, &style.bullet) {
                (Some(r), _) => {
                    let level = r.level.min(6);
                    let heading = if r.id == "outline" {
                        Some(format!(r#"<hh:heading type="OUTLINE" idRef="0" level="{level}"/>"#))
                    } else if let Some(n) = r.id.strip_prefix('n').and_then(|n| n.parse::<u32>().ok()) {
                        Some(format!(r#"<hh:heading type="NUMBER" idRef="{n}" level="{level}"/>"#))
                    } else if let Some(def) = doc.lists.get(&r.id) {
                        let n = match new_lists.get(&r.id) {
                            Some(&n) => n,
                            None => {
                                let n = ensure_numbering(&mut header, def)?;
                                new_lists.insert(r.id.clone(), n);
                                n
                            }
                        };
                        Some(format!(r#"<hh:heading type="NUMBER" idRef="{n}" level="{level}"/>"#))
                    } else {
                        None
                    };
                    match heading {
                        Some(h) => set_heading(&xml, &h),
                        None => xml,
                    }
                }
                (None, Some(ch)) => {
                    let bullet_id = ensure_bullet(&mut header, ch)?;
                    set_heading(&xml, &format!(r#"<hh:heading type="BULLET" idRef="{bullet_id}" level="0"/>"#))
                }
                (None, None) => set_heading(&xml, r#"<hh:heading type="NONE" idRef="0" level="0"/>"#),
            };
        }
        paras.push_str(&xml);
        para_count += 1;
    }

    let mut fills = String::new();
    let mut fill_count = 0;
    for (&id, fill) in &doc.border_fills {
        // 원본에 이미 있는 번호는 새로 더하지 않는다 (원본 위치를 모르고 넘어온 경우에도 겹치지 않게)
        if fill.src.is_none() && !header.contains(&format!(r#"<hh:borderFill id="{id}""#)) {
            fills.push_str(&border_fill_xml(id, fill));
            fill_count += 1;
        }
    }
    if fill_count > 0 {
        header = append_items(&header, "hh:borderFills", &fills, fill_count)?;
    }
    if char_count > 0 {
        header = append_items(&header, "hh:charProperties", &chars, char_count)?;
    }
    if para_count > 0 {
        header = append_items(&header, "hh:paraProperties", &paras, para_count)?;
    }
    Ok(header)
}

/// 용지 크기 · 방향 · 여백을 모델에 맞춘다. 원본과 같으면 건드리지 않는다.
/// HWPX는 용지를 세로 기준 크기로 두고 landscape="NARROWLY"이면 가로로 눕힌다.
fn patch_page(xml: &str, page: &Page) -> String {
    let Some(start) = xml.find("<hp:pagePr") else { return xml.to_string() };
    let Some(end) = xml[start..].find("</hp:pagePr>").map(|e| start + e) else { return xml.to_string() };
    let block = &xml[start..end];
    let tag_end = block.find('>').map_or(block.len(), |e| e + 1);
    let tag = &block[..tag_end];
    let num = |t: &str, k: &str| attr_in_tag(t, k).and_then(|v| v.parse::<i32>().ok()).unwrap_or(0);

    // 원본이 뜻하는 화면 크기 (파서와 같은 규칙)
    let (mut w, mut h) = (num(tag, "width"), num(tag, "height"));
    if attr_in_tag(tag, "landscape").as_deref() == Some("NARROWLY") && w < h {
        std::mem::swap(&mut w, &mut h);
    }
    let margin_at = block.find("<hp:margin");
    let margin_tag = margin_at.map(|m| &block[m..m + block[m..].find('>').map_or(0, |e| e + 1)]);
    let m = &page.margin;
    let same_margin = margin_tag.is_some_and(|t| {
        [("left", m.left), ("right", m.right), ("top", m.top), ("bottom", m.bottom), ("header", m.header), ("footer", m.footer)]
            .iter()
            .all(|(k, v)| num(t, k) == *v)
    });
    if w == page.width && h == page.height && same_margin {
        return xml.to_string();
    }

    let landscape = page.width > page.height;
    let (pw, ph) = if landscape { (page.height, page.width) } else { (page.width, page.height) };
    let mut new_tag = set_attr(tag, "landscape", if landscape { "NARROWLY" } else { "WIDELY" });
    new_tag = set_attr(&new_tag, "width", &pw.to_string());
    new_tag = set_attr(&new_tag, "height", &ph.to_string());
    let mut rest = block[tag_end..].to_string();
    for (k, v) in [("left", m.left), ("right", m.right), ("top", m.top), ("bottom", m.bottom), ("header", m.header), ("footer", m.footer)] {
        rest = set_attr_all(&rest, "hp:margin", k, &v.to_string());
    }
    format!("{}{}{}{}", &xml[..start], new_tag, rest, &xml[end..])
}

/// 편집으로 넣은 그림 (글자처럼 취급, 원래 크기 대비 늘이고 줄인 크기)
fn picture_xml(image: &str, s: &Shape) -> String {
    let (w, h) = (s.width.max(1), s.height.max(1));
    format!(
        r#"<hp:pic id="0" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="0" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="{w}" height="{h}"/><hp:curSz width="{w}" height="{h}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="{}" centerY="{}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hc:img binaryItemIDRef="{}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="{w}" y="0"/><hc:pt2 x="{w}" y="{h}"/><hc:pt3 x="0" y="{h}"/></hp:imgRect><hp:imgClip left="0" right="{w}" top="0" bottom="{h}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="{w}" dimheight="{h}"/><hp:effects/><hp:sz width="{w}" widthRelTo="ABSOLUTE" height="{h}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>그림입니다.</hp:shapeComment></hp:pic>"#,
        w / 2,
        h / 2,
        escape_attr(image),
    )
}

/// 테두리/배경 정의 (편집으로 새로 만든 것)
fn border_fill_xml(id: u32, f: &BorderFill) -> String {
    let border = |name: &str, b: &Option<Border>| match b {
        Some(b) => {
            let kind = match b.style {
                BorderStyle::Solid => "SOLID",
                BorderStyle::Dashed => "DASH",
                BorderStyle::Dotted => "DOT",
                BorderStyle::Double => "DOUBLE_SLIM",
            };
            format!(r#"<hh:{name} type="{kind}" width="{} mm" color="{}"/>"#, trim_float(b.width), b.color)
        }
        None => format!(r##"<hh:{name} type="NONE" width="0.1 mm" color="#000000"/>"##),
    };
    let fill = match &f.background {
        Some(c) => format!(r##"<hc:fillBrush><hc:winBrush faceColor="{c}" hatchColor="#999999" alpha="0"/></hc:fillBrush>"##),
        None => String::new(),
    };
    // 대각선: 방향마다 켜고 끄며, 선 모양은 하나(hh:diagonal)
    let on = |b: &Option<Border>| if b.is_some() { "CENTER" } else { "NONE" };
    let diagonal = match f.slash.as_ref().or(f.back_slash.as_ref()) {
        Some(_) => border("diagonal", if f.slash.is_some() { &f.slash } else { &f.back_slash }),
        None => r##"<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>"##.to_string(),
    };
    format!(
        r##"<hh:borderFill id="{id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="{}" Crooked="0" isCounter="0"/><hh:backSlash type="{}" Crooked="0" isCounter="0"/>{}{}{}{}{diagonal}{fill}</hh:borderFill>"##,
        on(&f.slash),
        on(&f.back_slash),
        border("leftBorder", &f.left),
        border("rightBorder", &f.right),
        border("topBorder", &f.top),
        border("bottomBorder", &f.bottom),
    )
}

fn trim_float(v: f32) -> String {
    let s = format!("{v:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

const FONT_LANGS: [(&str, &str); 7] = [
    ("HANGUL", "hangul"),
    ("LATIN", "latin"),
    ("HANJA", "hanja"),
    ("JAPANESE", "japanese"),
    ("OTHER", "other"),
    ("SYMBOL", "symbol"),
    ("USER", "user"),
];

/// 언어별 글꼴 목록(hh:fontface lang=...)에서 글꼴 번호를 찾고, 없으면 끝에 더한다
fn ensure_font(header: &mut String, lang: &str, face: &str) -> Result<u32, String> {
    let open = format!(r#"<hh:fontface lang="{lang}""#);
    let Some(start) = header.find(&open) else { return Ok(0) };
    let end = start + header[start..].find("</hh:fontface>").ok_or("header.xml의 글꼴 목록이 닫히지 않았습니다.")?;
    let block = &header[start..end];
    let escaped = escape_attr(face);
    let mut count = 0;
    let mut rest = block;
    while let Some(at) = rest.find("<hh:font ") {
        let tag_end = rest[at..].find('>').map_or(rest.len(), |e| at + e);
        let tag = &rest[at..tag_end];
        if attr_in_tag(tag, "face").as_deref() == Some(escaped.as_str()) {
            return Ok(attr_in_tag(tag, "id").and_then(|v| v.parse().ok()).unwrap_or(count));
        }
        count += 1;
        rest = &rest[tag_end..];
    }
    let tag_end = start + header[start..].find('>').unwrap_or(0) + 1;
    let open_tag = set_attr(&header[start..tag_end], "fontCnt", &(count + 1).to_string());
    let font = format!(r#"<hh:font id="{count}" face="{escaped}" type="TTF" isEmbedded="0"/>"#);
    *header = format!("{}{}{}{}{}", &header[..start], open_tag, &header[tag_end..end], font, &header[end..]);
    Ok(count)
}

/// 글머리표 문자의 정의 번호. 없으면 hh:bullets에 더한다 (목록이 없으면 만든다)
fn ensure_bullet(header: &mut String, ch: &str) -> Result<u32, String> {
    let escaped = escape_attr(ch);
    let mut max = 0;
    let mut rest = header.as_str();
    while let Some(at) = rest.find("<hh:bullet ") {
        let tag_end = rest[at..].find('>').map_or(rest.len(), |e| at + e);
        let tag = &rest[at..tag_end];
        let id: u32 = attr_in_tag(tag, "id").and_then(|v| v.parse().ok()).unwrap_or(0);
        if attr_in_tag(tag, "char").as_deref() == Some(escaped.as_str()) && !tag.contains(r#"useImage="1""#) {
            return Ok(id);
        }
        max = max.max(id);
        rest = &rest[tag_end..];
    }
    let id = max + 1;
    let item = format!(
        r#"<hh:bullet id="{id}" char="{escaped}" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/></hh:bullet>"#
    );
    if header.contains("<hh:bullets") {
        *header = append_items(header, "hh:bullets", &item, 1)?;
    } else {
        // 글머리표 목록이 없는 문서: 문단 모양 목록 앞에 새로 만든다
        let at = header.find("<hh:paraProperties").ok_or("header.xml에 문단 모양 목록이 없습니다.")?;
        header.insert_str(at, &format!(r#"<hh:bullets itemCnt="1">{item}</hh:bullets>"#));
    }
    Ok(id)
}

/// 새 하이퍼링크 필드 시작 (한글이 쓰는 매개변수 그대로)
fn hyperlink_begin(id: u32, url: &str) -> String {
    format!(
        r#"<hp:ctrl><hp:fieldBegin id="{id}" type="HYPERLINK" name="" editable="0" dirty="1" zorder="-1" fieldid="{id}" metaTag=""><hp:parameters cnt="6" name=""><hp:integerParam name="Prop">0</hp:integerParam><hp:stringParam name="Command">{}</hp:stringParam><hp:stringParam name="Path">{}</hp:stringParam><hp:stringParam name="Category">HWPHYPERLINK_TYPE_URL</hp:stringParam><hp:stringParam name="TargetType">HWPHYPERLINK_TARGET_BOOKMARK</hp:stringParam><hp:stringParam name="DocOpenType">HWPHYPERLINK_JUMP_CURRENTTAB</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>"#,
        escape(&hyperlink_command(url)),
        escape(url)
    )
}

/// 원본 하이퍼링크 필드 시작의 주소만 바꾼다 (명령 · 경로)
fn retarget_hyperlink(xml: &str, url: &str) -> String {
    let replace_param = |xml: &str, name: &str, value: &str| -> String {
        let open = format!(r#"name="{name}">"#);
        match xml.find(&open) {
            Some(at) => {
                let start = at + open.len();
                let end = xml[start..].find('<').map_or(xml.len(), |e| start + e);
                format!("{}{}{}", &xml[..start], escape(value), &xml[end..])
            }
            None => xml.to_string(),
        }
    };
    let xml = replace_param(xml, "Command", &hyperlink_command(url));
    replace_param(&xml, "Path", url)
}

/// 목록 정의를 새 문단 번호 정의(hh:numbering)로 더하고 그 번호를 돌려준다
fn ensure_numbering(header: &mut String, def: &ListDef) -> Result<u32, String> {
    let mut max = 0;
    let mut rest = header.as_str();
    while let Some(at) = rest.find("<hh:numbering ") {
        let tag_end = rest[at..].find('>').map_or(rest.len(), |e| at + e);
        let id: u32 = attr_in_tag(&rest[at..tag_end], "id").and_then(|v| v.parse().ok()).unwrap_or(0);
        max = max.max(id);
        rest = &rest[tag_end..];
    }
    let id = max + 1;
    let mut heads = String::new();
    for i in 0..7 {
        let Some(l) = def.levels.get(i).or(def.levels.last()) else { break };
        heads.push_str(&format!(
            r#"<hh:paraHead start="{}" level="{}" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="{}" charPrIDRef="4294967295" checkable="0">{}</hh:paraHead>"#,
            l.start.max(1),
            i + 1,
            hwpx_number_name(l.format.unwrap_or(NumberFormat::Digit)),
            escape_attr(&hwp_format(&l.text))
        ));
    }
    let item = format!(r#"<hh:numbering id="{id}" start="0">{heads}</hh:numbering>"#);
    if header.contains("<hh:numberings") {
        *header = append_items(header, "hh:numberings", &item, 1)?;
    } else {
        // 번호 목록이 없는 문서: 글머리표 · 문단 모양 목록 앞에 새로 만든다
        let at = header.find("<hh:bullets").or_else(|| header.find("<hh:paraProperties")).ok_or("header.xml에 문단 모양 목록이 없습니다.")?;
        header.insert_str(at, &format!(r#"<hh:numberings itemCnt="1">{item}</hh:numberings>"#));
    }
    Ok(id)
}

/// 번호 모양 → HWPX 번호 모양 이름
fn hwpx_number_name(f: NumberFormat) -> &'static str {
    match f {
        NumberFormat::CircledDigit => "CIRCLED_DIGIT",
        NumberFormat::RomanUpper => "ROMAN_CAPITAL",
        NumberFormat::RomanLower => "ROMAN_SMALL",
        NumberFormat::LatinUpper => "LATIN_CAPITAL",
        NumberFormat::LatinLower => "LATIN_SMALL",
        NumberFormat::CircledLatinUpper => "CIRCLED_LATIN_CAPITAL",
        NumberFormat::CircledLatinLower => "CIRCLED_LATIN_SMALL",
        NumberFormat::Hangul => "HANGUL_SYLLABLE",
        NumberFormat::CircledHangul => "CIRCLED_HANGUL_SYLLABLE",
        NumberFormat::HangulJamo => "HANGUL_JAMO",
        NumberFormat::CircledHangulJamo => "CIRCLED_HANGUL_JAMO",
        NumberFormat::HangulNumber => "HANGUL_PHONETIC",
        NumberFormat::HanjaNumber => "IDEOGRAPH",
        NumberFormat::CircledHanjaNumber => "CIRCLED_IDEOGRAPH",
        NumberFormat::Digit | NumberFormat::DigitZero => "DIGIT",
    }
}

/// 문단 모양의 머리(hh:heading)를 바꾼다. 없으면 정렬 뒤에 넣는다.
fn set_heading(xml: &str, heading: &str) -> String {
    if let Some(at) = xml.find("<hh:heading") {
        let end = at + xml[at..].find("/>").map_or(0, |e| e + 2);
        return format!("{}{}{}", &xml[..at], heading, &xml[end..]);
    }
    match xml.find("<hh:align") {
        Some(at) => {
            let end = at + xml[at..].find("/>").map_or(0, |e| e + 2);
            format!("{}{}{}", &xml[..end], heading, &xml[end..])
        }
        None => xml.to_string(),
    }
}

fn escape_attr(s: &str) -> String {
    escape(s).replace('"', "&quot;")
}

/// 목록 요소 끝에 항목들을 더하고 itemCnt를 늘린다
fn append_items(xml: &str, list: &str, items: &str, count: usize) -> Result<String, String> {
    let open = format!("<{list}");
    let close = format!("</{list}>");
    let start = xml.find(&open).ok_or_else(|| format!("header.xml에 {list}가 없습니다."))?;
    let tag_end = start + xml[start..].find('>').ok_or("header.xml이 잘렸습니다.")? + 1;
    let tag = &xml[start..tag_end];
    let old: usize = attr_in_tag(tag, "itemCnt").and_then(|v| v.parse().ok()).unwrap_or(0);
    let new_tag = set_attr(tag, "itemCnt", &(old + count).to_string());
    let end = xml.find(&close).ok_or_else(|| format!("header.xml의 {list}가 닫히지 않았습니다."))?;
    Ok(format!("{}{}{}{}{}", &xml[..start], new_tag, &xml[tag_end..end], items, &xml[end..]))
}

fn char_pr_xml(base: &str, id: u32, s: &CharStyle) -> String {
    let tag_end = base.find('>').map_or(base.len(), |e| e + 1);
    let mut tag = base[..tag_end].to_string();
    tag = set_attr(&tag, "id", &id.to_string());
    tag = set_attr(&tag, "height", &((s.size * 100.0).round() as i32).to_string());
    tag = set_attr(&tag, "textColor", &s.color);
    tag = set_attr(&tag, "shadeColor", s.shade.as_deref().unwrap_or("none"));
    let mut xml = format!("{tag}{}", &base[tag_end..]);
    const CLOSE: &str = "</hh:charPr>";
    xml = toggle_empty(&xml, "hh:bold", s.bold, CLOSE);
    xml = toggle_empty(&xml, "hh:italic", s.italic, CLOSE);
    xml = toggle_empty(&xml, "hh:supscript", s.superscript, CLOSE);
    xml = toggle_empty(&xml, "hh:subscript", s.subscript, CLOSE);
    let underline = if s.underline { "BOTTOM" } else { "NONE" };
    if xml.contains("<hh:underline") {
        xml = set_attr_all(&xml, "hh:underline", "type", underline);
    } else if s.underline {
        xml = xml.replace(CLOSE, &format!(r##"<hh:underline type="BOTTOM" shape="SOLID" color="#000000"/>{CLOSE}"##));
    }
    let strike = if s.strike { "SOLID" } else { "NONE" };
    if xml.contains("<hh:strikeout") {
        xml = set_attr_all(&xml, "hh:strikeout", "shape", strike);
    } else if s.strike {
        xml = xml.replace(CLOSE, &format!(r##"<hh:strikeout shape="SOLID" color="#000000"/>{CLOSE}"##));
    }
    let spacing = s.letter_spacing.to_string();
    for (_, key) in FONT_LANGS {
        xml = set_attr_all(&xml, "hh:spacing", key, &spacing);
    }
    // 장평은 바뀌었을 때만 (언어마다 다른 원래 값을 지키려고)
    let base_ratio = xml
        .find("<hh:ratio")
        .and_then(|at| attr_in(&xml[at..], "hangul"))
        .and_then(|v| v.parse::<i32>().ok())
        .unwrap_or(100);
    if base_ratio != s.ratio {
        let ratio = s.ratio.to_string();
        for (_, key) in FONT_LANGS {
            xml = set_attr_all(&xml, "hh:ratio", key, &ratio);
        }
    }
    xml
}

/// 태그 문자열에서 속성 값 (첫 태그만)
fn attr_in(tag: &str, name: &str) -> Option<String> {
    let end = tag.find('>')?;
    let head = &tag[..end];
    let key = format!(" {name}=\"");
    let at = head.find(&key)? + key.len();
    let close = head[at..].find('"')?;
    Some(head[at..at + close].to_string())
}

fn para_pr_xml(base: &str, id: u32, s: &ParaStyle) -> String {
    let tag_end = base.find('>').map_or(base.len(), |e| e + 1);
    let tag = set_attr(&base[..tag_end], "id", &id.to_string());
    let mut xml = format!("{tag}{}", &base[tag_end..]);
    let align = match s.align {
        Align::Left => "LEFT",
        Align::Right => "RIGHT",
        Align::Center => "CENTER",
        Align::Justify => "JUSTIFY",
        Align::Distribute => "DISTRIBUTE",
    };
    xml = set_attr_all(&xml, "hh:align", "horizontal", align);
    xml = set_attr_all(&xml, "hh:breakSetting", "pageBreakBefore", if s.page_break_before { "1" } else { "0" });

    // 여백 · 줄 간격: hp:case(신 단위)는 그대로, hp:default(구 단위)는 두 배 값이다
    let (kind, value) = match s.line_spacing {
        LineSpacing::Percent(v) => ("PERCENT", v),
        LineSpacing::Fixed(v) => ("FIXED", v),
        LineSpacing::BetweenLines(v) => ("BETWEEN_LINES", v),
        LineSpacing::AtLeast(v) => ("AT_LEAST", v),
        // Word 배수 줄 간격: 한 줄(글자 크기의 약 1.2배)을 한글 % 줄 간격으로
        LineSpacing::Multiple(v) => ("PERCENT", v * 12 / 10),
    };
    let fill = |part: &str, scale: i32| {
        let mut p = part.to_string();
        for (el, v) in [("hc:intent", s.indent), ("hc:left", s.left), ("hc:right", s.right), ("hc:prev", s.before), ("hc:next", s.after)] {
            p = set_attr_all(&p, el, "value", &(v * scale).to_string());
        }
        p = set_attr_all(&p, "hh:lineSpacing", "type", kind);
        let line = if kind == "PERCENT" { value } else { value * scale };
        set_attr_all(&p, "hh:lineSpacing", "value", &line.to_string())
    };
    match (xml.find("<hp:default>"), xml.find("</hp:default>")) {
        (Some(a), Some(b)) => {
            let (head, rest) = xml.split_at(a);
            let (default, tail) = rest.split_at(b - a);
            format!("{}{}{}", fill(head, 1), fill(default, 2), tail)
        }
        _ => fill(&xml, 1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::formats::hwpx;
    use std::path::Path;

    fn no_images(_: &str) -> Option<(String, Vec<u8>)> {
        None
    }

    #[test]
    fn edits_headers_and_adds_footnotes() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        // 머리말 글을 바꾸고 문단을 하나 더한다
        let header = &mut doc.sections[0].headers[0];
        header.paragraphs[0].inlines = vec![Inline::Text { style: 0, text: "새 머리말".into(), link: None, mark: None }];
        header.paragraphs[0].dirty = true;
        let mut second = Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: "둘째 줄".into(), link: None, mark: None }]);
        second.dirty = true;
        header.paragraphs.push(second);
        // 본문 셋째 문단 끝에 각주를 새로 단다
        let note_para = Paragraph::new(
            0,
            0,
            false,
            vec![
                Inline::AutoNumber { style: 0, kind: AutoNumberKind::Footnote, format: NumberFormat::Digit, number: 2, prefix: String::new(), suffix: ")".into(), src: None },
                Inline::Text { style: 0, text: " 새 각주".into(), link: None, mark: None },
            ],
        );
        let p = &mut doc.sections[0].paragraphs[3];
        p.inlines.push(Inline::Note { style: 0, endnote: false, paragraphs: vec![note_para], src: None, list: None });
        p.dirty = true;

        let back = hwpx::read_from(Cursor::new(write(&bytes, &doc, &no_images).unwrap())).unwrap();
        let h = &back.sections[0].headers[0].paragraphs;
        assert_eq!(h.len(), 2);
        assert!(matches!(&h[0].inlines[..], [.., Inline::Text { text, .. }] if text == "새 머리말"));
        let note = back.sections[0].paragraphs[3].inlines.iter().find_map(|i| match i {
            Inline::Note { paragraphs, .. } => Some(paragraphs),
            _ => None,
        });
        let note = note.expect("새 각주");
        assert!(matches!(&note[0].inlines[0], Inline::AutoNumber { kind: AutoNumberKind::Footnote, .. }));
        assert!(matches!(&note[0].inlines[1], Inline::Text { text, .. } if text == " 새 각주"));
        // 머리말이 든 첫 문단의 구역 정의는 그대로
        assert_eq!(back.sections[0].page.width, 59528);
    }

    #[test]
    fn changes_paper_and_margins() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        // A4 가로, 왼쪽 여백 20mm
        let page = &mut doc.sections[0].page;
        std::mem::swap(&mut page.width, &mut page.height);
        page.margin.left = 5669;
        let back = hwpx::read_from(Cursor::new(write(&bytes, &doc, &no_images).unwrap())).unwrap();
        assert_eq!((back.sections[0].page.width, back.sections[0].page.height), (84186, 59528));
        assert_eq!(back.sections[0].page.margin.left, 5669);

        // 그대로 두면 구역 정의도 그대로
        let same = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        let xml = "<hp:pagePr landscape=\"WIDELY\" width=\"59528\" height=\"84186\"><hp:margin header=\"4252\" footer=\"4252\" gutter=\"0\" left=\"8504\" right=\"8504\" top=\"5668\" bottom=\"4252\"/></hp:pagePr>";
        assert_eq!(patch_page(xml, &same.sections[0].page), xml);
    }

    #[test]
    fn adds_new_pictures_to_package() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        let png = std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/32x32.png")).unwrap();
        doc.images.insert("image9".into(), "new-key".into());
        let pic = Shape {
            kind: ShapeKind::Picture { image: "image9".into(), clip: None, effect: None },
            width: 7500,
            height: 3000,
            x: 0,
            y: 0,
            placement: None,
            line: None,
            fill: None,
            shadow: None,
            text: None,
            rotation: 0.0,
            caption: None,
            src: None,
        };
        let p = &mut doc.sections[0].paragraphs[3];
        p.inlines.push(Inline::Shape(pic));
        p.dirty = true;
        let source = |v: &str| (v == "new-key").then(|| ("image/png".to_string(), png.clone()));
        let saved = write(&bytes, &doc, &source).unwrap();

        let mut zip = ZipArchive::new(Cursor::new(saved.as_slice())).unwrap();
        assert!(zip.by_name("BinData/image9.png").is_ok());
        assert!(read_text(&mut zip, "Contents/content.hpf").unwrap().contains(r#"id="image9" href="BinData/image9.png""#));
        let back = hwpx::read_from(Cursor::new(saved)).unwrap();
        assert!(back.images["image9"].starts_with("data:image/png;base64,"));
        let found = back.sections[0].paragraphs[3].inlines.iter().any(|i| matches!(i, Inline::Shape(s) if s.width == 7500 && matches!(&s.kind, ShapeKind::Picture { image, .. } if image == "image9")));
        assert!(found, "새 그림이 문단에 있다");
    }

    fn sample_bytes() -> Vec<u8> {
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/sample.hwpx")).unwrap()
    }

    fn texts(doc: &FlowDocument) -> Vec<String> {
        doc.sections[0]
            .paragraphs
            .iter()
            .map(|p| {
                p.inlines
                    .iter()
                    .filter_map(|i| if let Inline::Text { text, .. } = i { Some(text.as_str()) } else { None })
                    .collect()
            })
            .collect()
    }

    #[test]
    fn unchanged_document_keeps_sections_verbatim() {
        let bytes = sample_bytes();
        let doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        let saved = write(&bytes, &doc, &no_images).unwrap();

        let mut a = ZipArchive::new(Cursor::new(bytes.as_slice())).unwrap();
        let mut b = ZipArchive::new(Cursor::new(saved.as_slice())).unwrap();
        assert_eq!(a.len(), b.len());
        for name in ["Contents/header.xml", "mimetype"] {
            assert_eq!(read_text(&mut a, name).unwrap(), read_text(&mut b, name).unwrap(), "{name}");
        }
        // 문단 사이 공백만 다를 수 있다
        let strip = |s: String| s.split_whitespace().collect::<String>();
        assert_eq!(
            strip(read_text(&mut a, "Contents/section0.xml").unwrap()),
            strip(read_text(&mut b, "Contents/section0.xml").unwrap())
        );
        assert_eq!(b.by_index(0).unwrap().name(), "mimetype", "mimetype이 맨 앞");
    }

    #[test]
    fn markpen_round_trip() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        let p = &mut doc.sections[0].paragraphs[0];
        p.inlines.retain(|i| matches!(i, Inline::Hidden { .. }));
        p.inlines.push(Inline::Text { style: 0, text: "앞 ".into(), link: None, mark: None });
        p.inlines.push(Inline::Text { style: 0, text: "칠한 글".into(), link: None, mark: Some("#FFFF00".into()) });
        p.inlines.push(Inline::Text { style: 0, text: " 뒤".into(), link: None, mark: None });
        p.dirty = true;
        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = hwpx::read_from(Cursor::new(saved)).unwrap();
        let marked: Vec<(String, Option<String>)> = back.sections[0].paragraphs[0]
            .inlines
            .iter()
            .filter_map(|i| if let Inline::Text { text, mark, .. } = i { Some((text.clone(), mark.clone())) } else { None })
            .collect();
        assert_eq!(marked, vec![("앞 ".into(), None), ("칠한 글".into(), Some("#FFFF00".into())), (" 뒤".into(), None)]);
    }

    #[test]
    fn edited_paragraphs_and_new_styles_round_trip() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();

        // 첫 문단(제목) 글자를 바꾸고, 새 문단을 넣고, 굵은 빨간 글자 모양을 새로 만든다
        let base_style = match &doc.sections[0].paragraphs[0].inlines.iter().find(|i| matches!(i, Inline::Text { .. })) {
            Some(Inline::Text { style, .. }) => *style,
            _ => panic!("제목 글자"),
        };
        let new_id = doc.char_styles.keys().max().unwrap() + 1;
        let base = &doc.char_styles[&0];
        let red = CharStyle {
            size: 15.0,
            color: "#FF0000".into(),
            shade: None,
            bold: true,
            italic: false,
            underline: true,
            strike: false,
            superscript: false,
            subscript: false,
            letter_spacing: 0,
            ratio: 100,
            text_shadow: None,
            outline: false,
            emboss: false,
            engrave: false,
            caps: false,
            small_caps: false,
            underline_style: None,
            underline_color: None,
            emphasis: None,
            revision: None,
            comment: false,
            fonts: base.fonts.clone(),
            serif: base.serif,
            src: None,
            base: Some(0),
        };
        doc.char_styles.insert(new_id, red);

        let first = &mut doc.sections[0].paragraphs[0];
        for i in first.inlines.iter_mut() {
            if let Inline::Text { text, .. } = i {
                *text = "고친 제목 & <꺾쇠>".into();
            }
        }
        first.dirty = true;
        let mut added = Paragraph::new(0, new_id, false, vec![Inline::Text { style: new_id, text: "새 문단".into(), link: None, mark: None }]);
        added.dirty = true;
        doc.sections[0].paragraphs.insert(1, added);
        let count = doc.sections[0].paragraphs.len();

        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = hwpx::read_from(Cursor::new(saved)).unwrap();
        let t = texts(&back);
        assert_eq!(back.sections[0].paragraphs.len(), count);
        assert_eq!(t[0], "고친 제목 & <꺾쇠>");
        assert_eq!(t[1], "새 문단");
        assert_eq!(t[2..], texts(&hwpx::read_from(Cursor::new(bytes)).unwrap())[1..]);
        let style = &back.char_styles[&new_id];
        assert!(style.bold && style.underline && !style.italic);
        assert_eq!((style.size, style.color.as_str()), (15.0, "#FF0000"));
        // 구역 정의(첫 문단 안 secPr) · 머리말이 살아 있다
        assert_eq!(back.sections[0].headers.len(), 1);
        assert_eq!(back.sections[0].page.width, 59528);
        let _ = base_style;
    }

    #[test]
    fn edits_inside_table_cells() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        let table = doc.sections[0]
            .paragraphs
            .iter_mut()
            .flat_map(|p| p.inlines.iter_mut())
            .find_map(|i| if let Inline::Table(t) = i { Some(t) } else { None })
            .unwrap();
        let cell = &mut table.rows[1][0];
        cell.paragraphs[0].inlines = vec![Inline::Text { style: 0, text: "칸 고침".into(), link: None, mark: None }];
        cell.paragraphs[0].dirty = true;
        let extra = Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: "칸 둘째 줄".into(), link: None, mark: None }]);
        cell.paragraphs.push(extra);

        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = hwpx::read_from(Cursor::new(saved)).unwrap();
        let table = back.sections[0]
            .paragraphs
            .iter()
            .flat_map(|p| &p.inlines)
            .find_map(|i| if let Inline::Table(t) = i { Some(t) } else { None })
            .unwrap();
        let cell = &table.rows[1][0];
        assert_eq!(cell.paragraphs.len(), 2);
        assert!(matches!(&cell.paragraphs[1].inlines[0], Inline::Text { text, .. } if text == "칸 둘째 줄"));
        assert_eq!(table.rows.len(), 5);
    }

    /// 실제 문서를 고치지 않고 저장해 다시 읽으면 글이 같아야 한다 (저장소에 없는 문서 폴더로 돌린다)
    ///   OMNIDOC_HWPX_DIR=... cargo test real_files_round_trip -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_files_round_trip() {
        let dir = std::env::var("OMNIDOC_HWPX_DIR").expect("OMNIDOC_HWPX_DIR");
        let mut failed = 0;
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("hwpx") {
                continue;
            }
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let bytes = std::fs::read(&path).unwrap();
            let Ok(mut doc) = hwpx::read_from(Cursor::new(bytes.clone())) else { continue };
            // 모든 본문 문단을 고친 것으로 표시해 새로 쓰는 길도 함께 시험한다
            for s in &mut doc.sections {
                for p in &mut s.paragraphs {
                    p.dirty = true;
                }
            }
            let result = write(&bytes, &doc, &no_images).and_then(|saved| hwpx::read_from(Cursor::new(saved)));
            match result {
                Ok(back) if texts(&back) == texts(&doc) && back.sections.len() == doc.sections.len() => println!("{name}: ok"),
                Ok(_) => {
                    failed += 1;
                    println!("{name}: 글이 달라짐");
                }
                Err(e) => {
                    failed += 1;
                    println!("{name}: 실패 - {e}");
                }
            }
        }
        assert_eq!(failed, 0);
    }

    #[test]
    fn new_and_restructured_tables_round_trip() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();

        // 기존 표: 맨 아래 줄을 지우고 첫 두 줄의 첫 칸을 합친다
        let ti = doc.sections[0].paragraphs.iter().position(|p| p.inlines.iter().any(|i| matches!(i, Inline::Table(_)))).unwrap();
        let p = &mut doc.sections[0].paragraphs[ti];
        let Some(Inline::Table(t)) = p.inlines.iter_mut().find(|i| matches!(i, Inline::Table(_))) else { panic!() };
        t.rows.pop();
        t.rows[1].remove(0);
        t.rows[0][0].row_span = 2;
        t.dirty = true;

        // 새 테두리와 새 2×2 표가 든 새 문단
        let fill_id = doc.border_fills.keys().max().unwrap() + 1;
        let solid = Border { style: BorderStyle::Solid, width: 0.12, color: "#000000".into() };
        doc.border_fills.insert(
            fill_id,
            BorderFill { left: Some(solid.clone()), right: Some(solid.clone()), top: Some(solid.clone()), bottom: Some(solid), background: Some("#FFEEDD".into()), slash: None, back_slash: None, src: None },
        );
        let cell = |text: &str| Cell {
            col_span: 1,
            row_span: 1,
            width: 10000,
            height: 1500,
            border_fill: Some(fill_id),
            v_align: VAlign::Middle,
            padding: [141, 510, 141, 510],
            paragraphs: vec![Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: text.into(), link: None, mark: None }])],
            list: None,
            dirty: false,
            props: None,
            row_props: None,
        };
        let table = Table {
            width: 20000,
            col_widths: vec![10000, 10000],
            border_fill: Some(fill_id),
            rows: vec![vec![cell("가"), cell("나")], vec![cell("다"), cell("라")]],
            repeat_rows: 0,
            caption: None,
            src: None,
            dirty: false,
        };
        let mut added = Paragraph::new(0, 0, false, vec![Inline::Table(table)]);
        added.dirty = true;
        doc.sections[0].paragraphs.insert(ti + 1, added);

        let back = hwpx::read_from(Cursor::new(write(&bytes, &doc, &no_images).unwrap())).unwrap();
        let tables: Vec<&Table> = back.sections[0]
            .paragraphs
            .iter()
            .flat_map(|p| &p.inlines)
            .filter_map(|i| if let Inline::Table(t) = i { Some(t) } else { None })
            .collect();
        assert_eq!(tables[0].rows.len(), 4);
        assert_eq!(tables[0].rows[0][0].row_span, 2);
        assert_eq!(tables[0].rows[1].len(), 2, "합친 칸 자리는 비운다");
        let fresh = tables[1];
        assert_eq!((fresh.rows.len(), fresh.col_widths.clone()), (2, vec![10000, 10000]));
        let texts: Vec<String> = fresh.rows.iter().flatten().map(|c| match &c.paragraphs[0].inlines[0] {
            Inline::Text { text, .. } => text.clone(),
            _ => String::new(),
        }).collect();
        assert_eq!(texts, ["가", "나", "다", "라"]);
        assert_eq!(back.border_fills[&fill_id].background.as_deref(), Some("#FFEEDD"));
    }

    #[test]
    fn adds_fonts_and_bullets_to_header() {
        let mut header = r#"<hh:head><hh:fontfaces itemCnt="2"><hh:fontface lang="HANGUL" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface><hh:fontface lang="LATIN" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"><hh:typeInfo/></hh:font></hh:fontface></hh:fontfaces><hh:paraProperties itemCnt="0"></hh:paraProperties></hh:head>"#.to_string();
        assert_eq!(ensure_font(&mut header, "HANGUL", "함초롬바탕").unwrap(), 0);
        assert_eq!(ensure_font(&mut header, "HANGUL", "맑은 고딕").unwrap(), 1);
        assert_eq!(ensure_font(&mut header, "LATIN", "맑은 고딕").unwrap(), 1);
        assert_eq!(ensure_font(&mut header, "HANGUL", "맑은 고딕").unwrap(), 1, "두 번째는 찾아 쓴다");
        assert!(header.contains(r#"<hh:fontface lang="HANGUL" fontCnt="2">"#));
        assert!(header.contains(r#"<hh:fontface lang="LATIN" fontCnt="2">"#));

        assert_eq!(ensure_bullet(&mut header, "●").unwrap(), 1);
        assert_eq!(ensure_bullet(&mut header, "●").unwrap(), 1);
        assert_eq!(ensure_bullet(&mut header, "■").unwrap(), 2);
        assert!(header.contains(r#"<hh:bullets itemCnt="2">"#));

        let para = r#"<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:heading type="NONE" idRef="0" level="0"/></hh:paraPr>"#;
        let with = set_heading(para, r#"<hh:heading type="BULLET" idRef="2" level="0"/>"#);
        assert!(with.contains(r#"type="BULLET" idRef="2""#) && !with.contains(r#"type="NONE""#));
    }

    #[test]
    fn saves_font_and_bullet_changes() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        let next = doc.char_styles.keys().max().unwrap() + 1;
        let base = &doc.char_styles[&0];
        let gothic = CharStyle { fonts: vec!["맑은 고딕".into()], src: None, base: Some(0), ..clone_char(base) };
        doc.char_styles.insert(next, gothic);
        let pnext = doc.para_styles.keys().max().unwrap() + 1;
        let pbase = &doc.para_styles[&0];
        let bulleted = ParaStyle { bullet: Some("■".into()), src: None, base: Some(0), ..clone_para(pbase) };
        doc.para_styles.insert(pnext, bulleted);
        let p = &mut doc.sections[0].paragraphs[2];
        p.style = pnext;
        for i in p.inlines.iter_mut() {
            if let Inline::Text { style, .. } = i {
                *style = next;
            }
        }
        p.dirty = true;

        let back = hwpx::read_from(Cursor::new(write(&bytes, &doc, &no_images).unwrap())).unwrap();
        assert_eq!(back.char_styles[&next].fonts, vec!["맑은 고딕".to_string()]);
        assert_eq!(back.para_styles[&pnext].bullet.as_deref(), Some("■"));
        assert_eq!(back.sections[0].paragraphs[2].style, pnext);
    }

    #[test]
    fn list_numbering_round_trip() {
        let bytes = sample_bytes();
        let mut doc = hwpx::read_from(Cursor::new(bytes.clone())).unwrap();
        super::super::common::add_list_paragraphs(&mut doc);
        let back = hwpx::read_from(Cursor::new(write(&bytes, &doc, &no_images).unwrap())).unwrap();
        let markers: Vec<_> = back.sections[0].paragraphs[1..5].iter().map(|p| p.marker.clone().unwrap_or_default()).collect();
        assert_eq!(markers, ["1.", "가.", "2.", "A)"]);
    }

    #[test]
    fn hyperlink_round_trip() {
        let read = |b: &[u8]| hwpx::read_from(Cursor::new(b.to_vec())).unwrap();
        let write = |b: &[u8], d: &FlowDocument| write(b, d, &no_images).unwrap();
        super::super::common::link_round_trip(&sample_bytes(), &read, &write);
    }

    fn clone_char(s: &CharStyle) -> CharStyle {
        serde_json::from_value(serde_json::to_value(s).unwrap()).unwrap()
    }

    fn clone_para(s: &ParaStyle) -> ParaStyle {
        serde_json::from_value(serde_json::to_value(s).unwrap()).unwrap()
    }

    #[test]
    fn patches_paragraph_style_both_units() {
        let base = r#"<hh:paraPr id="0"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/><hp:switch><hp:case><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/></hp:case><hp:default><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/></hp:default></hp:switch></hh:paraPr>"#;
        let style = ParaStyle {
            align: Align::Center,
            indent: 0,
            left: 1000,
            right: 0,
            before: 0,
            after: 0,
            line_spacing: LineSpacing::Percent(200),
            page_break_before: false,
            bullet: None,
            list: None,
            border_fill: None,
            border_offset: [0; 4],
            border_connect: false,
            tabs: vec![],
            auto_tab_right: false,
            src: None,
            base: Some(0),
        };
        let xml = para_pr_xml(base, 9, &style);
        assert!(xml.starts_with(r#"<hh:paraPr id="9">"#));
        assert!(xml.contains(r#"horizontal="CENTER""#));
        assert!(xml.contains(r#"<hc:left value="1000""#) && xml.contains(r#"<hc:left value="2000""#));
        assert_eq!(xml.matches(r#"value="200""#).count(), 2);
    }
}
