//! vbaProject.bin (MS-OVBA) → 모듈 이름 · 원본 코드 · 프로시저 목록.
//!
//! 실행은 화면 쪽 VBA 실행기가 한다. 고친 모듈은 [`write_project`] 로 다시 쓴다
//! (고친 모듈만 소스를 새로 압축해 넣고, p-code 는 버려 Excel 이 열 때 다시 컴파일하게 한다).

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
    /// 고친 모듈 (저장할 때 소스를 새로 쓴다)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub edited: bool,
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
        out.push(VbaModule { procs: procedures(&code), name: m.name, kind: kind.into(), code: code.trim_matches('\n').to_string(), edited: false });
    }
    out
}


// ───────── 쓰기 ─────────

/// MS-OVBA 2.4.1 압축 (LZ77 꼴 CopyToken)
pub fn compress(data: &[u8]) -> Vec<u8> {
    let mut out = vec![1u8];
    for chunk in data.chunks(4096) {
        let c = compress_chunk(chunk);
        if c.len() >= 4096 && chunk.len() == 4096 {
            // 줄지 않으면 압축하지 않은 덩어리 (4096 바이트 그대로)
            out.extend_from_slice(&0x3FFFu16.to_le_bytes());
            out.extend_from_slice(chunk);
        } else {
            let header: u16 = 0x8000 | 0x3000 | ((c.len() + 2 - 3) as u16 & 0x0FFF);
            out.extend_from_slice(&header.to_le_bytes());
            out.extend_from_slice(&c);
        }
    }
    out
}

fn compress_chunk(chunk: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(chunk.len());
    // 세 바이트 머리 → 나온 자리들 (최근 것부터 몇 개만 본다)
    let mut seen: std::collections::HashMap<[u8; 3], Vec<usize>> = std::collections::HashMap::new();
    let mut pos = 0;
    let remember = |seen: &mut std::collections::HashMap<[u8; 3], Vec<usize>>, at: usize| {
        if at + 3 <= chunk.len() {
            seen.entry([chunk[at], chunk[at + 1], chunk[at + 2]]).or_default().push(at);
        }
    };
    while pos < chunk.len() {
        let flag_at = out.len();
        out.push(0);
        let mut flags = 0u8;
        for bit in 0..8 {
            if pos >= chunk.len() {
                break;
            }
            let mut bits = 4;
            while (1usize << bits) < pos {
                bits += 1;
            }
            let max_len = (0xFFFFusize >> bits) + 3;
            let (mut best_len, mut best_off) = (0usize, 0usize);
            if pos + 3 <= chunk.len() {
                if let Some(list) = seen.get(&[chunk[pos], chunk[pos + 1], chunk[pos + 2]]) {
                    for &cand in list.iter().rev().take(64) {
                        let mut l = 0;
                        while pos + l < chunk.len() && l < max_len && chunk[cand + l] == chunk[pos + l] {
                            l += 1;
                        }
                        if l > best_len {
                            best_len = l;
                            best_off = pos - cand;
                        }
                    }
                }
            }
            if best_len >= 3 {
                let token: u16 = (((best_off - 1) as u16) << (16 - bits)) | ((best_len - 3) as u16);
                out.extend_from_slice(&token.to_le_bytes());
                flags |= 1 << bit;
                for k in pos..pos + best_len {
                    remember(&mut seen, k);
                }
                pos += best_len;
            } else {
                out.push(chunk[pos]);
                remember(&mut seen, pos);
                pos += 1;
            }
        }
        out[flag_at] = flags;
    }
    out
}

/// PROJECT 스트림의 CMG · DPB · GC 값 (MS-OVBA 2.4.3 데이터 암호화)
fn encrypt_value(project_id: &str, data: &[u8], seed: u8) -> String {
    let version: u8 = 2;
    let proj_key: u8 = project_id.bytes().fold(0u8, |a, b| a.wrapping_add(b));
    let mut out = vec![seed, seed ^ version, seed ^ proj_key];
    let mut unenc1 = proj_key;
    let mut enc1 = seed ^ proj_key;
    let mut enc2 = seed ^ version;
    let mut push = |b: u8, out: &mut Vec<u8>| {
        let e = b ^ enc2.wrapping_add(unenc1);
        out.push(e);
        enc2 = enc1;
        enc1 = e;
        unenc1 = b;
    };
    for k in 0..((seed & 6) / 2) {
        push(k.wrapping_mul(37), &mut out);
    }
    for b in (data.len() as u32).to_le_bytes() {
        push(b, &mut out);
    }
    for &b in data {
        push(b, &mut out);
    }
    out.iter().map(|b| format!("{b:02X}")).collect()
}

fn seed_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(7)
}

fn record(out: &mut Vec<u8>, id: u16, data: &[u8]) {
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
}

fn utf16le(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect()
}

const WORKBOOK_BASE: &str = "0{00020819-0000-0000-C000-000000000046}";
const SHEET_BASE: &str = "0{00020820-0000-0000-C000-000000000046}";

/// 새 모듈의 Attribute 머리
fn attributes(m: &VbaModule) -> String {
    let mut a = format!("Attribute VB_Name = \"{}\"\r\n", m.name);
    match m.kind.as_str() {
        "document" => {
            let base = if m.name.eq_ignore_ascii_case("ThisWorkbook") { WORKBOOK_BASE } else { SHEET_BASE };
            a.push_str(&format!("Attribute VB_Base = \"{base}\"\r\nAttribute VB_GlobalNameSpace = False\r\nAttribute VB_Creatable = False\r\nAttribute VB_PredeclaredId = True\r\nAttribute VB_Exposed = True\r\nAttribute VB_TemplateDerived = False\r\nAttribute VB_Customizable = True\r\n"));
        }
        "class" => a.push_str("Attribute VB_GlobalNameSpace = False\r\nAttribute VB_Creatable = False\r\nAttribute VB_PredeclaredId = False\r\nAttribute VB_Exposed = False\r\n"),
        _ => {}
    }
    a
}

/// 모듈 레코드 (dir 스트림)
fn module_records(m: &VbaModule, enc: &'static encoding_rs::Encoding) -> Vec<u8> {
    let mut out = Vec::new();
    let mb = enc.encode(&m.name).0.into_owned();
    let uni = utf16le(&m.name);
    record(&mut out, 0x0019, &mb);
    record(&mut out, 0x0047, &uni);
    record(&mut out, 0x001A, &mb);
    record(&mut out, 0x0032, &uni);
    record(&mut out, 0x001C, &[]);
    record(&mut out, 0x0048, &[]);
    record(&mut out, 0x0031, &0u32.to_le_bytes());
    record(&mut out, 0x001E, &0u32.to_le_bytes());
    record(&mut out, 0x002C, &0xFFFFu16.to_le_bytes());
    record(&mut out, if m.kind == "standard" { 0x0021 } else { 0x0022 }, &[]);
    record(&mut out, 0x002B, &[]);
    out
}

fn source_bytes(header: &str, code: &str, enc: &'static encoding_rs::Encoding) -> Vec<u8> {
    let body = code.replace("\r\n", "\n").replace('\n', "\r\n");
    let text = format!("{header}{body}{}", if body.ends_with("\r\n") || body.is_empty() { "" } else { "\r\n" });
    enc.encode(&text).0.into_owned()
}

/// 기존 모듈 소스의 맨 앞 Attribute 줄들 (이름을 바꿨으면 VB_Name 도)
fn original_header(src: &str, name: &str) -> String {
    let mut out = String::new();
    for line in src.lines() {
        if !line.starts_with("Attribute VB_") && !line.starts_with("VERSION ") && !line.starts_with("BEGIN") && !line.starts_with("END") && !line.starts_with("  ") {
            break;
        }
        if line.starts_with("Attribute VB_Name") {
            out.push_str(&format!("Attribute VB_Name = \"{name}\"\r\n"));
        } else {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

/// PROJECT 스트림 줄 (모듈 종류마다)
fn project_line(m: &VbaModule) -> String {
    match m.kind.as_str() {
        "document" => format!("Document={}/&H00000000", m.name),
        "class" => format!("Class={}", m.name),
        "form" => format!("BaseClass={}", m.name),
        _ => format!("Module={}", m.name),
    }
}

fn project_wm(mods: &[VbaModule], enc: &'static encoding_rs::Encoding) -> Vec<u8> {
    let mut out = Vec::new();
    for m in mods {
        out.extend_from_slice(&enc.encode(&m.name).0);
        out.push(0);
        out.extend_from_slice(&utf16le(&m.name));
        out.extend_from_slice(&[0, 0]);
    }
    out.extend_from_slice(&[0, 0]);
    out
}

/// 모듈 목록 → vbaProject.bin. 원본이 있으면 고친 · 새 · 지운 모듈만 바꾸고 나머지는 그대로 둔다
pub fn write_project(original: Option<&[u8]>, modules: &[VbaModule]) -> Result<Vec<u8>, String> {
    match original {
        Some(bin) => update_project(bin, modules),
        None => new_project(modules),
    }
}

fn update_project(bin: &[u8], modules: &[VbaModule]) -> Result<Vec<u8>, String> {
    use std::io::Write;
    let mut cfb = cfb::CompoundFile::open(Cursor::new(bin.to_vec())).map_err(|e| format!("VBA 프로젝트를 열 수 없습니다: {e}"))?;
    let root = ["", "/_VBA_PROJECT_CUR"].into_iter().find(|b| cfb.is_stream(format!("{b}/VBA/dir"))).ok_or("VBA 프로젝트에 dir 스트림이 없습니다.")?;
    let base = format!("{root}/VBA");
    let read = |cfb: &mut cfb::CompoundFile<Cursor<Vec<u8>>>, path: &str| -> Vec<u8> {
        let mut v = Vec::new();
        let _ = cfb.open_stream(path).and_then(|mut s| s.read_to_end(&mut v));
        v
    };
    let dir = decompress(&read(&mut cfb, &format!("{base}/dir"))).ok_or("dir 스트림을 풀 수 없습니다.")?;
    let (cp, old_mods) = parse_dir(&dir);
    let enc = codepage_decoder(cp);
    // 고친 코드에 이 코드 페이지로 못 쓰는 글자(한글 등)가 있으면 949 로 바꾸고 모든 모듈을 다시 쓴다
    let fits = |e: &'static encoding_rs::Encoding, t: &str| !e.encode(t).2;
    let switch = cp != 949 && modules.iter().filter(|m| m.edited).any(|m| !fits(enc, &m.code) || !fits(enc, &m.name)) && modules.iter().all(|m| fits(encoding_rs::EUC_KR, &m.code));
    let out_enc = if switch { encoding_rs::EUC_KR } else { enc };
    // dir: 모듈 앞부분 (PROJECTMODULES 전) · 모듈마다 레코드 덩어리
    let mut p = 0;
    let mut prefix_end = dir.len();
    let mut blocks: Vec<(String, Vec<u8>)> = Vec::new();
    let mut cur: Option<(String, Vec<u8>)> = None;
    while p + 6 <= dir.len() {
        let id = u16::from_le_bytes([dir[p], dir[p + 1]]);
        let size = u32::from_le_bytes([dir[p + 2], dir[p + 3], dir[p + 4], dir[p + 5]]) as usize;
        let size = if id == 0x0009 { 6 } else { size };
        let end = (p + 6 + size).min(dir.len());
        if id == 0x000F && prefix_end == dir.len() {
            prefix_end = p;
        }
        if id == 0x0019 {
            cur = Some((String::new(), Vec::new()));
        }
        if let Some((_, buf)) = cur.as_mut() {
            buf.extend_from_slice(&dir[p..end]);
        }
        if id == 0x002B {
            if let Some((_, buf)) = cur.take() {
                let name = old_mods.get(blocks.len()).map(|m| m.name.clone()).unwrap_or_default();
                blocks.push((name, buf));
            }
        }
        p = end;
    }
    let mut prefix = dir[..prefix_end].to_vec();
    if switch {
        // PROJECTCODEPAGE 를 949 로
        let mut q = 0;
        while q + 6 <= prefix.len() {
            let id = u16::from_le_bytes([prefix[q], prefix[q + 1]]);
            let size = u32::from_le_bytes([prefix[q + 2], prefix[q + 3], prefix[q + 4], prefix[q + 5]]) as usize;
            let size = if id == 0x0009 { 6 } else { size };
            if id == 0x0003 && size == 2 {
                prefix[q + 6..q + 8].copy_from_slice(&949u16.to_le_bytes());
            }
            q += 6 + size;
        }
    }
    let mut new_dir = prefix;
    let mut module_bytes = Vec::new();
    let mut count = 0u16;
    let mut wm_mods: Vec<VbaModule> = Vec::new();
    // 지운 모듈의 스트림
    for (name, _) in &blocks {
        if !modules.iter().any(|m| m.name.eq_ignore_ascii_case(name)) {
            if let Some(om) = old_mods.iter().find(|m| &m.name == name) {
                let _ = cfb.remove_stream(format!("{base}/{}", om.stream));
            }
        }
    }
    for m in modules {
        let old = blocks.iter().find(|(n, _)| n.eq_ignore_ascii_case(&m.name));
        let om = old_mods.iter().find(|x| x.name.eq_ignore_ascii_case(&m.name));
        match (old, om) {
            (Some((_, recs)), Some(_)) if !m.edited && !switch => {
                module_bytes.extend_from_slice(recs);
            }
            (Some((_, recs)), Some(om)) => {
                // 고친 모듈: 원본 머리 + 새 코드, MODULEOFFSET 0
                let raw = read(&mut cfb, &format!("{base}/{}", om.stream));
                let src = raw.get(om.offset as usize..).and_then(decompress).unwrap_or_default();
                let text = enc.decode_without_bom_handling(&src).0.into_owned();
                let header = original_header(&text, &m.name);
                let bytes = compress(&source_bytes(&header, &m.code, out_enc));
                let mut s = cfb.create_stream(format!("{base}/{}", om.stream)).map_err(|e| e.to_string())?;
                s.write_all(&bytes).map_err(|e| e.to_string())?;
                drop(s);
                module_bytes.extend_from_slice(&zero_offset(recs));
            }
            _ => {
                // 새 모듈 (이름을 바꾼 모듈도 새로)
                let bytes = compress(&source_bytes(&attributes(m), &m.code, out_enc));
                let mut s = cfb.create_stream(format!("{base}/{}", m.name)).map_err(|e| e.to_string())?;
                s.write_all(&bytes).map_err(|e| e.to_string())?;
                drop(s);
                module_bytes.extend_from_slice(&module_records(m, out_enc));
            }
        }
        count += 1;
        wm_mods.push(m.clone());
    }
    // 이름을 바꿔 남은 옛 스트림
    for om in &old_mods {
        if !modules.iter().any(|m| m.name.eq_ignore_ascii_case(&om.name)) && cfb.is_stream(format!("{base}/{}", om.stream)) {
            let _ = cfb.remove_stream(format!("{base}/{}", om.stream));
        }
    }
    record(&mut new_dir, 0x000F, &count.to_le_bytes());
    record(&mut new_dir, 0x0013, &0xFFFFu16.to_le_bytes());
    new_dir.extend_from_slice(&module_bytes);
    record(&mut new_dir, 0x0010, &[]);
    {
        let mut s = cfb.create_stream(format!("{base}/dir")).map_err(|e| e.to_string())?;
        s.write_all(&compress(&new_dir)).map_err(|e| e.to_string())?;
    }
    // p-code 버리기: Excel 이 소스로 다시 컴파일한다
    {
        let mut s = cfb.create_stream(format!("{base}/_VBA_PROJECT")).map_err(|e| e.to_string())?;
        s.write_all(&[0xCC, 0x61, 0xFF, 0xFF, 0x00, 0x00, 0x00]).map_err(|e| e.to_string())?;
    }
    let srp: Vec<String> = cfb.read_storage(&base).map(|it| it.filter(|e| e.name().starts_with("__SRP_")).map(|e| e.path().to_string_lossy().replace('\\', "/")).collect()).unwrap_or_default();
    for path in srp {
        let _ = cfb.remove_stream(path);
    }
    // PROJECT · PROJECTwm
    let prj_path = format!("{root}/PROJECT");
    let prj = enc.decode_without_bom_handling(&read(&mut cfb, &prj_path)).0.into_owned();
    let mut lines: Vec<String> = Vec::new();
    let mut in_workspace = false;
    let mut placed = false;
    let is_module_line = |l: &str| l.starts_with("Module=") || l.starts_with("Class=") || l.starts_with("Document=") || l.starts_with("BaseClass=");
    for line in prj.lines() {
        if line.starts_with('[') {
            in_workspace = line == "[Workspace]";
        }
        if !in_workspace && is_module_line(line) {
            if !placed {
                lines.extend(modules.iter().map(project_line));
                placed = true;
            }
            continue;
        }
        if in_workspace && line.contains('=') {
            let name = line.split('=').next().unwrap_or("");
            if !modules.iter().any(|m| m.name == name) {
                continue;
            }
        }
        if !placed && line.starts_with("Name=") {
            lines.extend(modules.iter().map(project_line));
            placed = true;
        }
        lines.push(line.to_string());
    }
    if lines.iter().any(|l| l == "[Workspace]") {
        for m in modules {
            if !lines.iter().any(|l| l.starts_with(&format!("{}=", m.name))) {
                lines.push(format!("{}=0, 0, 0, 0, C", m.name));
            }
        }
    }
    let text = lines.join("\r\n") + "\r\n";
    {
        let mut s = cfb.create_stream(&prj_path).map_err(|e| e.to_string())?;
        s.write_all(&out_enc.encode(&text).0).map_err(|e| e.to_string())?;
    }
    {
        let mut s = cfb.create_stream(format!("{root}/PROJECTwm")).map_err(|e| e.to_string())?;
        s.write_all(&project_wm(&wm_mods, out_enc)).map_err(|e| e.to_string())?;
    }
    cfb.flush().map_err(|e| e.to_string())?;
    Ok(cfb.into_inner().into_inner())
}

/// 모듈 레코드 덩어리의 MODULEOFFSET 을 0 으로
fn zero_offset(recs: &[u8]) -> Vec<u8> {
    let mut out = recs.to_vec();
    let mut p = 0;
    while p + 6 <= out.len() {
        let id = u16::from_le_bytes([out[p], out[p + 1]]);
        let size = u32::from_le_bytes([out[p + 2], out[p + 3], out[p + 4], out[p + 5]]) as usize;
        if id == 0x0031 && size == 4 && p + 10 <= out.len() {
            out[p + 6..p + 10].copy_from_slice(&0u32.to_le_bytes());
        }
        p += 6 + size;
    }
    out
}

fn new_project(modules: &[VbaModule]) -> Result<Vec<u8>, String> {
    use std::io::Write;
    let enc = encoding_rs::EUC_KR;
    // Office 가 만드는 vbaProject.bin 처럼 OLE 판 3 (섹터 512) 으로 — create 의 기본값은 판 4 다
    let mut cfb = cfb::CompoundFile::create_with_version(cfb::Version::V3, Cursor::new(Vec::new())).map_err(|e| e.to_string())?;
    cfb.create_storage("/VBA").map_err(|e| e.to_string())?;
    let mut dir = Vec::new();
    record(&mut dir, 0x0001, &3u32.to_le_bytes());
    record(&mut dir, 0x0002, &0x0409u32.to_le_bytes());
    record(&mut dir, 0x0014, &0x0409u32.to_le_bytes());
    record(&mut dir, 0x0003, &949u16.to_le_bytes());
    record(&mut dir, 0x0004, b"VBAProject");
    record(&mut dir, 0x0005, &[]);
    record(&mut dir, 0x0040, &[]);
    record(&mut dir, 0x0006, &[]);
    record(&mut dir, 0x003D, &[]);
    record(&mut dir, 0x0007, &0u32.to_le_bytes());
    record(&mut dir, 0x0008, &0u32.to_le_bytes());
    // PROJECTVERSION: 크기 칸 4, 뒤에 6 바이트
    dir.extend_from_slice(&0x0009u16.to_le_bytes());
    dir.extend_from_slice(&4u32.to_le_bytes());
    dir.extend_from_slice(&0x5E6E3D2Bu32.to_le_bytes());
    dir.extend_from_slice(&0x0010u16.to_le_bytes());
    record(&mut dir, 0x000C, &[]);
    record(&mut dir, 0x003C, &[]);
    record(&mut dir, 0x000F, &(modules.len() as u16).to_le_bytes());
    record(&mut dir, 0x0013, &0xFFFFu16.to_le_bytes());
    for m in modules {
        dir.extend_from_slice(&module_records(m, enc));
        let bytes = compress(&source_bytes(&attributes(m), &m.code, enc));
        let mut s = cfb.create_stream(format!("/VBA/{}", m.name)).map_err(|e| e.to_string())?;
        s.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    record(&mut dir, 0x0010, &[]);
    cfb.create_stream("/VBA/dir").map_err(|e| e.to_string())?.write_all(&compress(&dir)).map_err(|e| e.to_string())?;
    cfb.create_stream("/VBA/_VBA_PROJECT").map_err(|e| e.to_string())?.write_all(&[0xCC, 0x61, 0xFF, 0xFF, 0x00, 0x00, 0x00]).map_err(|e| e.to_string())?;
    // PROJECT
    let n = seed_now();
    let id = format!("{{{:08X}-{:04X}-{:04X}-{:04X}-{:012X}}}", (n >> 16) as u32, (n >> 3) as u16, 0x4000 | ((n >> 9) as u16 & 0x0FFF), 0x8000 | ((n >> 5) as u16 & 0x3FFF), n & 0xFFFF_FFFF_FFFF);
    let mut text = format!("ID=\"{id}\"\r\n");
    for m in modules {
        text.push_str(&project_line(m));
        text.push_str("\r\n");
    }
    text.push_str("Name=\"VBAProject\"\r\nHelpContextID=\"0\"\r\nVersionCompatible32=\"393222000\"\r\n");
    text.push_str(&format!("CMG=\"{}\"\r\n", encrypt_value(&id, &[0, 0, 0, 0], (n & 0xFF) as u8)));
    text.push_str(&format!("DPB=\"{}\"\r\n", encrypt_value(&id, &[0], ((n >> 8) & 0xFF) as u8)));
    text.push_str(&format!("GC=\"{}\"\r\n", encrypt_value(&id, &[0xFF], ((n >> 16) & 0xFF) as u8)));
    text.push_str("\r\n[Host Extender Info]\r\n&H00000001={3832D640-CF90-11CF-8E43-00A0C911005A};VBE;&H00000000\r\n\r\n[Workspace]\r\n");
    for m in modules {
        text.push_str(&format!("{}=0, 0, 0, 0, C\r\n", m.name));
    }
    cfb.create_stream("/PROJECT").map_err(|e| e.to_string())?.write_all(&enc.encode(&text).0).map_err(|e| e.to_string())?;
    cfb.create_stream("/PROJECTwm").map_err(|e| e.to_string())?.write_all(&project_wm(modules, enc)).map_err(|e| e.to_string())?;
    cfb.flush().map_err(|e| e.to_string())?;
    Ok(cfb.into_inner().into_inner())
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

    /// OMNIDOC_VBA_BIN=vbaProject.bin cargo test --lib vba::tests::dump_dir -- --ignored --nocapture
    #[test]
    #[ignore]
    fn dump_dir() {
        let bin = std::fs::read(std::env::var("OMNIDOC_VBA_BIN").unwrap()).unwrap();
        let mut cfb = cfb::CompoundFile::open(Cursor::new(bin)).unwrap();
        for e in cfb.walk() {
            println!("entry {} {}", e.path().display(), e.len());
        }
        let mut raw = Vec::new();
        cfb.open_stream("/VBA/dir").unwrap().read_to_end(&mut raw).unwrap();
        let dir = decompress(&raw).unwrap();
        let mut p = 0;
        while p + 6 <= dir.len() {
            let id = u16::from_le_bytes([dir[p], dir[p + 1]]);
            let size = u32::from_le_bytes([dir[p + 2], dir[p + 3], dir[p + 4], dir[p + 5]]) as usize;
            let size = if id == 0x0009 { 6 } else { size };
            let data = &dir[p + 6..(p + 6 + size).min(dir.len())];
            println!("{id:#06x} {size} {:?}", String::from_utf8_lossy(&data[..data.len().min(60)]));
            p += 6 + size;
        }
        let mut prj = Vec::new();
        cfb.open_stream("/PROJECT").unwrap().read_to_end(&mut prj).unwrap();
        println!("PROJECT:
{}", String::from_utf8_lossy(&prj));
        let mut wm = Vec::new();
        if cfb.open_stream("/PROJECTwm").and_then(|mut s| s.read_to_end(&mut wm)).is_ok() {
            println!("PROJECTwm: {:?}", wm);
        }
        let mut vp = Vec::new();
        cfb.open_stream("/VBA/_VBA_PROJECT").unwrap().read_to_end(&mut vp).unwrap();
        println!("_VBA_PROJECT head: {:?}", &vp[..vp.len().min(16)]);
    }

    #[test]
    fn compress_round_trips() {
        let text = "Attribute VB_Name = \"Module1\"\r\nSub Hello()\r\n    MsgBox \"hello hello hello\"\r\nEnd Sub\r\n".repeat(300);
        let c = compress(text.as_bytes());
        assert!(c.len() < text.len());
        assert_eq!(decompress(&c).unwrap(), text.as_bytes());
        let short = b"abc";
        assert_eq!(decompress(&compress(short)).unwrap(), short);
    }

    #[test]
    fn encrypts_like_office() {
        // 원본 Excel 파일: ID {000...0} 의 CMG (보호 없음, seed 0x54)
        let v = encrypt_value("{00000000-0000-0000-0000-000000000000}", &[0, 0, 0, 0], 0x54);
        assert_eq!(&v[..6], "5456F8");
        assert_eq!(v.len(), 26);
    }

    #[test]
    fn new_project_reads_back() {
        let mods = vec![
            VbaModule { name: "ThisWorkbook".into(), kind: "document".into(), code: "Private Sub Workbook_Open()\nEnd Sub".into(), ..Default::default() },
            VbaModule { name: "Module1".into(), kind: "standard".into(), code: "Sub 안녕()\n    MsgBox \"안녕\"\nEnd Sub".into(), ..Default::default() },
        ];
        let bin = write_project(None, &mods).unwrap();
        let back = read_project(&bin);
        assert_eq!(back.len(), 2);
        assert_eq!(back[1].name, "Module1");
        assert!(back[1].code.contains("MsgBox \"안녕\""));
        assert_eq!(back[0].kind, "document");
        // 고쳐 쓰기: 모듈 하나 고치고 하나 더한다
        let mut next = back.clone();
        next[1].code = "Sub 바뀜()\nEnd Sub".into();
        next[1].edited = true;
        next.push(VbaModule { name: "Module2".into(), kind: "standard".into(), code: "Sub 둘()\nEnd Sub".into(), edited: true, ..Default::default() });
        let bin2 = write_project(Some(&bin), &next).unwrap();
        let back2 = read_project(&bin2);
        assert_eq!(back2.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), vec!["ThisWorkbook", "Module1", "Module2"]);
        assert!(back2[1].code.contains("바뀜"));
        // 모듈 지우기
        let bin3 = write_project(Some(&bin2), &next[..2]).unwrap();
        assert_eq!(read_project(&bin3).len(), 2);
    }

    /// Office 가 만든 vbaProject.bin 은 OLE 판 3 (섹터 512) 이다 (Office 추가 기능 6개에서 확인)
    #[test]
    fn new_project_is_ole_v3_like_office() {
        let mods = vec![VbaModule { name: "Module1".into(), kind: "standard".into(), code: "Sub A()\nEnd Sub".into(), ..Default::default() }];
        let bin = write_project(None, &mods).unwrap();
        assert_eq!(u16::from_le_bytes([bin[26], bin[27]]), 3);
        assert_eq!(u16::from_le_bytes([bin[30], bin[31]]), 9);
        assert_eq!(read_project(&bin)[0].name, "Module1");
    }

    #[test]
    fn finds_procedures() {
        let code = "Option Explicit\nSub Hello()\n MsgBox 1\nEnd Sub\nPrivate Sub Hidden()\nEnd Sub\nPublic Function Twice(x)\nEnd Function\nSub WithArg(a As Long)\nEnd Sub";
        let p = procedures(code);
        let names: Vec<(&str, bool)> = p.iter().map(|x| (x.name.as_str(), x.runnable)).collect();
        assert_eq!(names, vec![("Hello", true), ("Hidden", false), ("Twice", false), ("WithArg", false)]);
    }
}
