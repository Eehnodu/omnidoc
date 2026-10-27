//! PDF → Word (DOCX) 내보내기: 쪽마다 문단 (글자 크기 · 굵게 · 정렬) 과 쪽 그림

use serde::Deserialize;
use std::io::Write;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPage {
    /// 쪽 크기 (pt)
    pub width: f64,
    pub height: f64,
    pub paragraphs: Vec<ExportPara>,
    /// 글자가 없는 쪽 (스캔) 은 쪽 그림 (PNG base64)
    #[serde(default)]
    pub image: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPara {
    pub text: String,
    /// pt
    pub size: f64,
    #[serde(default)]
    pub bold: bool,
    /// 0 왼쪽 · 1 가운데 · 2 오른쪽
    #[serde(default)]
    pub align: u8,
    /// 왼쪽 들여쓰기 (pt)
    #[serde(default)]
    pub indent: f64,
    /// 앞 문단과의 간격 (pt)
    #[serde(default)]
    pub space_before: f64,
}

fn esc(s: &str) -> String {
    s.chars()
        .filter(|&c| c == '\t' || c == '\n' || c >= ' ')
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn twips(pt: f64) -> i64 {
    (pt * 20.0).round() as i64
}

pub fn docx(pages: &[ExportPage]) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let mut body = String::new();
    let mut media: Vec<(String, Vec<u8>)> = Vec::new();
    for (i, p) in pages.iter().enumerate() {
        let last = i + 1 == pages.len();
        // 쪽마다 구역 (쪽 크기가 다를 수 있다)
        let sect = format!(
            r#"<w:sectPr><w:pgSz w:w="{}" w:h="{}"{}/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>"#,
            twips(p.width),
            twips(p.height),
            if p.width > p.height { r#" w:orient="landscape""# } else { "" }
        );
        let mut paras: Vec<String> = Vec::new();
        if let Some(img) = &p.image {
            let bytes = base64::engine::general_purpose::STANDARD.decode(img.split(',').next_back().unwrap_or("")).map_err(|e| e.to_string())?;
            let size = imagesize::blob_size(&bytes).map_err(|_| "쪽 그림을 읽지 못했습니다.".to_string())?;
            let n = media.len() + 1;
            media.push((format!("image{n}.png"), bytes));
            // 여백 안에 맞춘다
            let (mw, mh) = (p.width - 113.4, p.height - 113.4);
            let k = (mw / size.width as f64).min(mh / size.height as f64);
            let (cx, cy) = ((size.width as f64 * k * 12700.0) as i64, (size.height as f64 * k * 12700.0) as i64);
            paras.push(format!(
                r#"<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{n}" name="쪽 {}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="{n}" name="image{n}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg{n}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#,
                i + 1
            ));
        }
        for para in &p.paragraphs {
            let sz = (para.size * 2.0).round().clamp(2.0, 3276.0) as i64;
            let jc = match para.align {
                1 => r#"<w:jc w:val="center"/>"#,
                2 => r#"<w:jc w:val="right"/>"#,
                _ => "",
            };
            let ind = if para.indent > 1.0 { format!(r#"<w:ind w:left="{}"/>"#, twips(para.indent)) } else { String::new() };
            let b = if para.bold { "<w:b/><w:bCs/>" } else { "" };
            paras.push(format!(
                r#"<w:p><w:pPr><w:spacing w:before="{}" w:after="0" w:line="276" w:lineRule="auto"/>{ind}{jc}</w:pPr><w:r><w:rPr>{b}<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#,
                twips(para.space_before.clamp(0.0, 200.0)),
                esc(&para.text)
            ));
        }
        if paras.is_empty() {
            paras.push("<w:p/>".into());
        }
        if last {
            body.push_str(&paras.join(""));
            body.push_str(&sect);
        } else {
            // 구역 끝 문단에 sectPr (다음 쪽부터 새 구역)
            let lastp = paras.pop().unwrap_or_default();
            body.push_str(&paras.join(""));
            let with_sect = if lastp == "<w:p/>" { format!("<w:p><w:pPr>{sect}</w:pPr></w:p>") } else { lastp.replacen("<w:pPr>", &format!("<w:pPr>{sect}"), 1) };
            // sectPr 는 pPr 의 마지막 자식이어야 한다
            let fixed = move_sect_last(&with_sect);
            body.push_str(&fixed);
        }
    }
    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>{body}</w:body></w:document>"#
    );
    let styles = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="맑은 고딕" w:eastAsia="맑은 고딕" w:hAnsi="맑은 고딕" w:cs="맑은 고딕"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>"#;
    let mut rels = String::from(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#);
    for (i, (name, _)) in media.iter().enumerate() {
        rels.push_str(&format!(r#"<Relationship Id="rIdImg{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/{name}"/>"#, i + 1));
    }
    rels.push_str("</Relationships>");
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut put = |name: &str, data: &[u8]| -> Result<(), String> {
        zip.start_file(name, opts).map_err(|e| e.to_string())?;
        zip.write_all(data).map_err(|e| e.to_string())
    };
    put("[Content_Types].xml", content_types.as_bytes())?;
    put("_rels/.rels", root_rels.as_bytes())?;
    put("word/document.xml", document.as_bytes())?;
    put("word/styles.xml", styles.as_bytes())?;
    put("word/_rels/document.xml.rels", rels.as_bytes())?;
    for (name, data) in &media {
        put(&format!("word/media/{name}"), data)?;
    }
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

/// <w:pPr><w:sectPr…/>…</w:pPr> → sectPr 를 pPr 끝으로
fn move_sect_last(p: &str) -> String {
    let (Some(s), Some(e)) = (p.find("<w:sectPr>"), p.find("</w:sectPr>")) else { return p.to_string() };
    let sect = &p[s..e + "</w:sectPr>".len()];
    let without = format!("{}{}", &p[..s], &p[e + "</w:sectPr>".len()..]);
    without.replacen("</w:pPr>", &format!("{sect}</w:pPr>"), 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_docx_that_reads_back() {
        let pages = vec![
            ExportPage { width: 595.0, height: 842.0, paragraphs: vec![ExportPara { text: "제목 <&>".into(), size: 20.0, bold: true, align: 1, indent: 0.0, space_before: 0.0 }, ExportPara { text: "본문 문단".into(), size: 10.0, bold: false, align: 0, indent: 20.0, space_before: 6.0 }], image: None },
            ExportPage { width: 842.0, height: 595.0, paragraphs: vec![ExportPara { text: "가로 쪽".into(), size: 11.0, bold: false, align: 0, indent: 0.0, space_before: 0.0 }], image: None },
        ];
        let bytes = docx(&pages).unwrap();
        let doc = crate::formats::docx::read_from(std::io::Cursor::new(bytes)).unwrap();
        let text: String = doc.sections.iter().flat_map(|s| s.paragraphs.iter()).map(|p| format!("{:?}", p)).collect();
        assert!(text.contains("제목 <&>") && text.contains("가로 쪽"));
        assert_eq!(doc.sections.len(), 2);
    }
}
