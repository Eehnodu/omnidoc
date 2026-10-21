//! vbaProject.bin (MS-OVBA) → 모듈 이름 · 원본 코드 · 프로시저 목록.
//!
//! VBA 를 실행하지는 않는다 (Microsoft VBA 런타임이 있어야 한다). 매크로 목록과 코드를 보여 주고,
//! 저장할 때는 vbaProject.bin 을 그대로 옮겨 Excel 에서 다시 실행할 수 있게 둔다.

use serde::{Deserialize, Serialize};
use std::io::{Cursor, Read};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VbaModule {
    pub name: String,
    /// standard (표준 모듈) · document (통합 문서 · 시트) · form (사용자 정의 폼) · class
    pub kind: String,
    /// Attribute 줄을 뺀 코드
    pub code: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub procs: Vec<VbaProc>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VbaProc {
    pub name: String,
    /// sub · function · property
    pub kind: String,
    /// Private 아님
    pub public: bool,
    /// 인수 없는 Public Sub (Excel 매크로 대화상자에 나오는 것)
    pub runnable: bool,
}

/// MS-OVBA 2.4.1 압축 풀기
pub fn decompress(data: &[u8]) -> Option<Vec<u8>> {
    if data.first() != Some(&1) {
        return None;
    }
    let mut out: Vec<u8> = Vec::with_capacity(data.len() * 2);
    let mut pos = 1;
    while pos + 2 <= data.len() {
        let header = u16::from_le_bytes([data[pos], data[pos + 1]]);
        let size = (header & 0x0FFF) as usize + 3;
        let compressed = header & 0x8000 != 0;
        let end = (pos + size).min(data.len());
        let mut p = pos + 2;
        let chunk_start = out.len();
        if !compressed {
            out.extend_from_slice(&data[p..(p + 4096).min(data.len())]);
            pos = p + 4096;
            continue;
        }
        while p < end {
            let flags = data[p];
            p += 1;
            for bit in 0..8 {
                if p >= end {
                    break;
                }
                if flags & (1 << bit) == 0 {
                    out.push(data[p]);
                    p += 1;
                } else {
                    if p + 2 > end {
                        return Some(out);
                    }
                    let token = u16::from_le_bytes([data[p], data[p + 1]]);
                    p += 2;
                    let diff = out.len() - chunk_start;
                    let mut bits = 4;
                    while (1usize << bits) < diff {
                        bits += 1;
                    }
                    let bits = bits.min(12);
                    let len_mask = 0xFFFFu16 >> bits;
                    let length = (token & len_mask) as usize + 3;
                    let offset = (token >> (16 - bits)) as usize + 1;
                    if offset > out.len() {
                        return Some(out);
                    }
                    let from = out.len() - offset;
                    for k in 0..length {
                        let b = out[from + k];
                        out.push(b);
                    }
                }
            }
        }
        pos = end;
    }
    Some(out)
}

fn codepage_decoder(cp: u16) -> &'static encoding_rs::Encoding {
    match cp {
        949 => encoding_rs::EUC_KR,
        932 => encoding_rs::SHIFT_JIS,
        936 => encoding_rs::GBK,
        950 => encoding_rs::BIG5,
        65001 => encoding_rs::UTF_8,
        1250 => encoding_rs::WINDOWS_1250,
        1251 => encoding_rs::WINDOWS_1251,
        1253 => encoding_rs::WINDOWS_1253,
        1254 => encoding_rs::WINDOWS_1254,
        1255 => encoding_rs::WINDOWS_1255,
        1256 => encoding_rs::WINDOWS_1256,
        1257 => encoding_rs::WINDOWS_1257,
        1258 => encoding_rs::WINDOWS_1258,
        874 => encoding_rs::WINDOWS_874,
        _ => encoding_rs::WINDOWS_1252,
    }
}

struct DirModule {
    name: String,
    stream: String,
    offset: u32,
    document: bool,
}

/// dir 스트림 (압축 푼 것) → 코드 페이지 · 모듈들
fn parse_dir(dir: &[u8]) -> (u16, Vec<DirModule>) {
    let mut cp = 1252u16;
    let mut mods: Vec<DirModule> = Vec::new();
    let mut cur: Option<DirModule> = None;
    let mut name_unicode: Option<String> = None;
    let mut stream_unicode: Option<String> = None;
    let mut p = 0;
    let utf16 = |b: &[u8]| String::from_utf16_lossy(&b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>());
    while p + 6 <= dir.len() {
        let id = u16::from_le_bytes([dir[p], dir[p + 1]]);
        let size = u32::from_le_bytes([dir[p + 2], dir[p + 3], dir[p + 4], dir[p + 5]]) as usize;
        p += 6;
        // PROJECTVERSION 은 크기 칸이 4 인데 6 바이트가 따라온다
        let size = if id == 0x0009 { 6 } else { size };
        if p + size > dir.len() {
            break;
        }
        let data = &dir[p..p + size];
        p += size;
        let dec = |b: &[u8]| codepage_decoder(cp).decode_without_bom_handling(b).0.into_owned();
        match id {
            0x0003 if size >= 2 => cp = u16::from_le_bytes([data[0], data[1]]),
            0x0019 => {
                cur = Some(DirModule { name: dec(data), stream: String::new(), offset: 0, document: false });
                name_unicode = None;
                stream_unicode = None;
            }
            0x0047 => name_unicode = Some(utf16(data)),
            0x001A => {
                if let Some(m) = cur.as_mut() {
                    m.stream = dec(data);
                }
            }
            0x0032 => stream_unicode = Some(utf16(data)),
            0x0031 if size >= 4 => {
                if let Some(m) = cur.as_mut() {
                    m.offset = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
                }
            }
            0x0022 => {
                if let Some(m) = cur.as_mut() {
                    m.document = true;
                }
            }
            0x002B => {
                if let Some(mut m) = cur.take() {
                    if let Some(n) = name_unicode.take().filter(|n| !n.is_empty()) {
                        m.name = n;
                    }
                    if let Some(s) = stream_unicode.take().filter(|s| !s.is_empty()) {
                        m.stream = s;
                    }
                    if m.stream.is_empty() {
                        m.stream = m.name.clone();
                    }
                    mods.push(m);
                }
            }
            _ => {}
        }
    }
    (cp, mods)
}

/// 코드 → 프로시저 목록
pub fn procedures(code: &str) -> Vec<VbaProc> {
    let mut out = Vec::new();
    for line in code.lines() {
        let mut words = line.trim().split_whitespace().peekable();
        let mut public = true;
        let mut first = true;
        while let Some(w) = words.peek().copied() {
            match w.to_ascii_lowercase().as_str() {
                "private" => public = false,
                "public" | "friend" | "static" => {}
                _ => break,
            }
            first = false;
            words.next();
        }
        let _ = first;
        let Some(kw) = words.next() else { continue };
        let kind = match kw.to_ascii_lowercase().as_str() {
            "sub" => "sub",
            "function" => "function",
            "property" => {
                words.next();
                "property"
            }
            _ => continue,
        };
        let rest: String = words.collect::<Vec<_>>().join(" ");
        let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
        if name.is_empty() {
            continue;
        }
        let args = rest[name.len()..].trim_start();
        let no_args = args.starts_with("()") || args.is_empty();
        out.push(VbaProc { runnable: kind == "sub" && public && no_args, name, kind: kind.into(), public });
    }
    out
}

/// vbaProject.bin → 모듈들 (읽지 못하면 빈 목록)
pub fn read_project(bin: &[u8]) -> Vec<VbaModule> {
    let Ok(mut cfb) = cfb::CompoundFile::open(Cursor::new(bin)) else { return Vec::new() };
    // VBA 저장소 경로 (보통 /VBA, 가끔 /_VBA_PROJECT_CUR/VBA)
    let base = ["/VBA", "/_VBA_PROJECT_CUR/VBA"].into_iter().find(|b| cfb.is_stream(format!("{b}/dir"))).unwrap_or("/VBA");
    let mut dir_raw = Vec::new();
    if cfb.open_stream(format!("{base}/dir")).and_then(|mut s| s.read_to_end(&mut dir_raw)).is_err() {
        return Vec::new();
    }
    let Some(dir) = decompress(&dir_raw) else { return Vec::new() };
    let (cp, mods) = parse_dir(&dir);
    let mut out = Vec::new();
    for m in mods {
        let mut raw = Vec::new();
        if cfb.open_stream(format!("{base}/{}", m.stream)).and_then(|mut s| s.read_to_end(&mut raw)).is_err() {
            continue;
        }
        let src = raw.get(m.offset as usize..).and_then(decompress).unwrap_or_default();
        let text = codepage_decoder(cp).decode_without_bom_handling(&src).0.into_owned();
        let code: String = text.lines().filter(|l| !(l.starts_with("Attribute ") && l.contains("VB_"))).collect::<Vec<_>>().join("\n");
        // MODULETYPE 0x0022 = 통합 문서 · 시트 · 사용자 정의 폼 · 클래스
        let kind = if !m.document {
            "standard"
        } else if text.contains("Attribute VB_Base = \"0{000208") {
            "document"
        } else if text.contains("Attribute VB_Base") {
            "form"
        } else {
            "class"
        };
        out.push(VbaModule { procs: procedures(&code), name: m.name, kind: kind.into(), code: code.trim_matches('\n').to_string() });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Office 가 깔아 둔 추가 기능(.xlam)의 VBA 프로젝트를 읽어 본다
    /// OMNIDOC_VBA_SRC=...XLAM cargo test --lib vba::tests::reads_real_project -- --ignored --nocapture
    #[test]
    #[ignore]
    fn reads_real_project() {
        let path = std::env::var("OMNIDOC_VBA_SRC").unwrap();
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
        let mut bin = Vec::new();
        zip.by_name("xl/vbaProject.bin").unwrap().read_to_end(&mut bin).unwrap();
        let mods = read_project(&bin);
        assert!(!mods.is_empty());
        for m in &mods {
            println!("== {} ({}) {} lines, procs {:?}", m.name, m.kind, m.code.lines().count(), m.procs.iter().map(|p| &p.name).collect::<Vec<_>>());
            println!("{}", m.code.lines().take(6).collect::<Vec<_>>().join("
"));
        }
    }

    #[test]
    fn finds_procedures() {
        let code = "Option Explicit\nSub Hello()\n MsgBox 1\nEnd Sub\nPrivate Sub Hidden()\nEnd Sub\nPublic Function Twice(x)\nEnd Function\nSub WithArg(a As Long)\nEnd Sub";
        let p = procedures(code);
        let names: Vec<(&str, bool)> = p.iter().map(|x| (x.name.as_str(), x.runnable)).collect();
        assert_eq!(names, vec![("Hello", true), ("Hidden", false), ("Twice", false), ("WithArg", false)]);
    }
}
