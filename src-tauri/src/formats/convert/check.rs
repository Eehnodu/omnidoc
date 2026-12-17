//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 시험용 구조 검사기. 한글이 만든 표본에서도 통과하는 규칙만 둔다 (표본에도 돌려 규칙을 확인한다).
//! - HWP: 문단 머리의 글자 수 · 글자 모양 수 · 줄 수 · 영역 수 · 컨트롤 마스크가 자식 레코드와 맞는지,
//!   확장 컨트롤 글자와 컨트롤 레코드가 순서대로 짝이 맞는지, 목록의 마지막 문단 표시, 문단 목록 머리의
//!   문단 수, 모든 참조 번호가 DocInfo 개수(ID_MAPPINGS) 안인지, BIN_DATA 마다 BinData 스트림이 있는지.
//! - HWPX: header.xml 의 itemCnt · fontCnt · secCnt, 본문 · 바탕쪽의 참조 번호, content.hpf 목록과 파일.

use super::to_hwp::*;
use crate::formats::hwp::{records, Record};
use flate2::read::DeflateDecoder;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};

/// 검사하며 센 것 (시험이 내용을 견줄 때 쓴다)
#[derive(Debug, Default, Clone, PartialEq)]
pub(super) struct Stats {
    pub paragraphs: usize,
    pub controls: HashMap<String, usize>,
    pub bins: usize,
    /// 본문 레코드 (종류, 수준) 순서
    pub shape: Vec<Vec<(u16, u16)>>,
    /// 레코드 종류별 크기들 (표본과 견준다)
    pub sizes: HashMap<u16, Vec<usize>>,
}

fn u16_at(d: &[u8], p: usize) -> u16 {
    d.get(p..p + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).unwrap_or(0)
}

fn u32_at(d: &[u8], p: usize) -> u32 {
    d.get(p..p + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}

fn id_name(id: u32) -> String {
    id.to_be_bytes().iter().map(|&b| b as char).collect()
}

fn children(recs: &[Record], i: usize) -> Vec<usize> {
    let level = recs[i].level;
    let mut out = Vec::new();
    let mut j = i + 1;
    while j < recs.len() && recs[j].level > level {
        if recs[j].level == level + 1 {
            out.push(j);
        }
        j += 1;
    }
    out
}

fn read_stream(cfb: &mut cfb::CompoundFile<Cursor<&[u8]>>, path: &str) -> Result<Vec<u8>, String> {
    let mut s = cfb.open_stream(path).map_err(|e| format!("{path}: {e}"))?;
    let mut v = Vec::new();
    s.read_to_end(&mut v).map_err(|e| e.to_string())?;
    Ok(v)
}

fn inflate(d: &[u8]) -> Result<Vec<u8>, String> {
    let mut v = Vec::new();
    DeflateDecoder::new(d).read_to_end(&mut v).map_err(|e| format!("압축 풀기: {e}"))?;
    Ok(v)
}

/// DocInfo 개수 (ID_MAPPINGS 순서)
struct Counts {
    bin: u32,
    fonts: [u32; 7],
    fills: u32,
    chars: u32,
    tabs: u32,
    numberings: u32,
    bullets: u32,
    paras: u32,
    styles: u32,
}

/// HWP 파일 검사. 문제가 있으면 문제 목록을 돌려준다.
pub(super) fn hwp(bytes: &[u8]) -> Result<Stats, Vec<String>> {
    let mut errs = Vec::new();
    let mut stats = Stats::default();
    let mut cfb = cfb::CompoundFile::open(Cursor::new(bytes)).map_err(|e| vec![format!("OLE: {e}")])?;
    if cfb.version() != cfb::Version::V3 {
        errs.push(format!("OLE 판이 3이 아닙니다: {:?}", cfb.version()));
    }
    let fh = read_stream(&mut cfb, "/FileHeader").map_err(|e| vec![e])?;
    if fh.len() != 256 || !fh.starts_with(b"HWP Document File") {
        errs.push("FileHeader 가 256바이트 서명이 아닙니다".into());
    }
    let compressed = u32_at(&fh, 36) & 1 != 0;
    let unpack = |d: Vec<u8>| if compressed { inflate(&d) } else { Ok(d) };
    let info = unpack(read_stream(&mut cfb, "/DocInfo").map_err(|e| vec![e])?).map_err(|e| vec![e])?;
    let recs = records(&info).map_err(|e| vec![e])?;
    let Some(map) = recs.iter().find(|r| r.tag == TAG_ID_MAPPINGS) else { return Err(vec!["ID_MAPPINGS 가 없습니다".into()]) };
    let m = |k: usize| u32_at(map.data, k * 4);
    let c = Counts {
        bin: m(0),
        fonts: [m(1), m(2), m(3), m(4), m(5), m(6), m(7)],
        fills: m(8),
        chars: m(9),
        tabs: m(10),
        numberings: m(11),
        bullets: m(12),
        paras: m(13),
        styles: m(14),
    };
    let count = |tag: u16| recs.iter().filter(|r| r.tag == tag).count() as u32;
    for (tag, want, name) in [
        (TAG_BIN_DATA, c.bin, "BIN_DATA"),
        (TAG_FACE_NAME, c.fonts.iter().sum(), "FACE_NAME"),
        (TAG_BORDER_FILL, c.fills, "BORDER_FILL"),
        (TAG_CHAR_SHAPE, c.chars, "CHAR_SHAPE"),
        (TAG_TAB_DEF, c.tabs, "TAB_DEF"),
        (TAG_NUMBERING, c.numberings, "NUMBERING"),
        (TAG_BULLET, c.bullets, "BULLET"),
        (TAG_PARA_SHAPE, c.paras, "PARA_SHAPE"),
        (TAG_STYLE, c.styles, "STYLE"),
    ] {
        if count(tag) != want {
            errs.push(format!("{name}: ID_MAPPINGS {want}개인데 레코드 {}개", count(tag)));
        }
    }
    for r in recs.iter().filter(|r| r.tag == TAG_DOCUMENT_PROPERTIES) {
        let _ = r;
    }
    // 그림 스트림
    for (k, r) in recs.iter().filter(|r| r.tag == TAG_BIN_DATA).enumerate() {
        let attr = u16_at(r.data, 0);
        if attr & 0xF != 1 {
            continue;
        }
        let id = u16_at(r.data, 2);
        let len = u16_at(r.data, 4) as usize;
        let ext: String = String::from_utf16_lossy(&(0..len).map(|i| u16_at(r.data, 6 + i * 2)).collect::<Vec<_>>());
        let path = format!("/BinData/BIN{id:04X}.{ext}");
        if !cfb.is_stream(&path) {
            errs.push(format!("BIN_DATA {}: {path} 스트림이 없습니다", k + 1));
        }
        stats.bins += 1;
    }
    // 글자 모양 · 문단 모양 안의 참조
    for (k, r) in recs.iter().filter(|r| r.tag == TAG_CHAR_SHAPE).enumerate() {
        for lang in 0..7 {
            if u16_at(r.data, lang * 2) as u32 >= c.fonts[lang] {
                errs.push(format!("CHAR_SHAPE {k}: 글꼴 {lang}번 언어 번호가 범위 밖"));
            }
        }
        let fill = u16_at(r.data, 68) as u32;
        if r.data.len() >= 70 && (fill == 0 || fill > c.fills) {
            errs.push(format!("CHAR_SHAPE {k}: 테두리/배경 {fill} 범위 밖"));
        }
    }
    for (k, r) in recs.iter().filter(|r| r.tag == TAG_PARA_SHAPE).enumerate() {
        let attr = u32_at(r.data, 0);
        let (tab, head, fill) = (u16_at(r.data, 28) as u32, u16_at(r.data, 30) as u32, u16_at(r.data, 32) as u32);
        if tab >= c.tabs.max(1) {
            errs.push(format!("PARA_SHAPE {k}: 탭 {tab} 범위 밖"));
        }
        if fill > c.fills {
            errs.push(format!("PARA_SHAPE {k}: 테두리/배경 {fill} 범위 밖"));
        }
        match (attr >> 23) & 3 {
            2 if head == 0 || head > c.numberings => errs.push(format!("PARA_SHAPE {k}: 번호 {head} 범위 밖")),
            3 if head == 0 || head > c.bullets => errs.push(format!("PARA_SHAPE {k}: 글머리표 {head} 범위 밖")),
            _ => {}
        }
    }
    for (k, r) in recs.iter().filter(|r| r.tag == TAG_STYLE).enumerate() {
        let a = u16_at(r.data, 0) as usize;
        let b = u16_at(r.data, 2 + a * 2) as usize;
        let p = 4 + (a + b) * 2 + 4;
        if u16_at(r.data, p) as u32 >= c.paras || u16_at(r.data, p + 2) as u32 >= c.chars {
            errs.push(format!("STYLE {k}: 모양 번호 범위 밖"));
        }
    }

    for i in 0.. {
        let path = format!("/BodyText/Section{i}");
        if !cfb.is_stream(&path) {
            break;
        }
        let data = match read_stream(&mut cfb, &path).and_then(unpack) {
            Ok(d) => d,
            Err(e) => {
                errs.push(e);
                continue;
            }
        };
        let recs = match records(&data) {
            Ok(r) => r,
            Err(e) => {
                errs.push(format!("{path}: {e}"));
                continue;
            }
        };
        stats.shape.push(recs.iter().map(|r| (r.tag, r.level)).collect());
        for r in &recs {
            stats.sizes.entry(r.tag).or_default().push(r.data.len());
        }
        section(&recs, &c, &path, &mut errs, &mut stats);
    }
    if stats.shape.is_empty() {
        errs.push("BodyText/Section0 이 없습니다".into());
    }
    if errs.is_empty() { Ok(stats) } else { Err(errs) }
}

fn section(recs: &[Record], c: &Counts, path: &str, errs: &mut Vec<String>, stats: &mut Stats) {
    // 수준이 갑자기 깊어지지 않는다
    let mut prev = 0u16;
    for (i, r) in recs.iter().enumerate() {
        if i == 0 && r.level != 0 {
            errs.push(format!("{path}: 첫 레코드 수준 {}", r.level));
        }
        if r.level > prev + 1 {
            errs.push(format!("{path} #{i}: 수준이 {prev} → {} 로 건너뜁니다", r.level));
        }
        prev = r.level;
    }
    // 본문 문단 목록
    let top: Vec<usize> = (0..recs.len()).filter(|&i| recs[i].level == 0).collect();
    if top.iter().any(|&i| recs[i].tag != TAG_PARA_HEADER) {
        errs.push(format!("{path}: 수준 0에 문단 아닌 레코드가 있습니다"));
    }
    last_marks(recs, &top, &format!("{path} 본문"), errs);
    for (i, r) in recs.iter().enumerate() {
        match r.tag {
            TAG_PARA_HEADER => paragraph(recs, i, c, path, errs, stats),
            TAG_CTRL_HEADER => control(recs, i, c, path, errs),
            _ => {}
        }
    }
}

/// 목록의 마지막 문단만 글자 수 최상위 비트가 켜져 있다
fn last_marks(recs: &[Record], paras: &[usize], what: &str, errs: &mut Vec<String>) {
    for (k, &i) in paras.iter().enumerate() {
        let last = u32_at(recs[i].data, 0) & LAST_IN_LIST != 0;
        if last != (k + 1 == paras.len()) {
            errs.push(format!("{what}: {}번째 문단의 마지막 표시가 {last}", k + 1));
        }
    }
}

fn paragraph(recs: &[Record], i: usize, c: &Counts, path: &str, errs: &mut Vec<String>, stats: &mut Stats) {
    stats.paragraphs += 1;
    let h = recs[i].data;
    let at = format!("{path} 문단 #{i}");
    let kids = children(recs, i);
    let find = |tag: u16| kids.iter().copied().find(|&j| recs[j].tag == tag).map(|j| recs[j].data);
    let count = u32_at(h, 0) & !LAST_IN_LIST;
    let text: Vec<u16> = find(TAG_PARA_TEXT).map(|d| d.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect()).unwrap_or_default();
    if text.is_empty() {
        if count != 1 {
            errs.push(format!("{at}: 글자 레코드 없이 글자 수 {count}"));
        }
    } else {
        if count as usize != text.len() {
            errs.push(format!("{at}: 글자 수 {count} ≠ 글자 레코드 {}", text.len()));
        }
        if text.last() != Some(&13) {
            errs.push(format!("{at}: 글자가 문단 끝(13)으로 끝나지 않습니다"));
        }
    }
    let pshape = u16_at(h, 8) as u32;
    if pshape >= c.paras {
        errs.push(format!("{at}: 문단 모양 {pshape} 범위 밖"));
    }
    if (h[10] as u32) >= c.styles.max(1) {
        errs.push(format!("{at}: 스타일 {} 범위 밖", h[10]));
    }
    // 글자 모양: (위치, 번호) 개수 · 첫 위치 0 · 늘어나는 위치 · 번호 범위
    let pcs = find(TAG_PARA_CHAR_SHAPE).unwrap_or(&[]);
    if pcs.len() / 8 != u16_at(h, 12) as usize || pcs.is_empty() {
        errs.push(format!("{at}: 글자 모양 수 {} ≠ 레코드 {}", u16_at(h, 12), pcs.len() / 8));
    }
    let mut last_pos = None;
    for k in 0..pcs.len() / 8 {
        let (pos, id) = (u32_at(pcs, k * 8), u32_at(pcs, k * 8 + 4));
        if k == 0 && pos != 0 {
            errs.push(format!("{at}: 첫 글자 모양 위치 {pos}"));
        }
        if last_pos.is_some_and(|l| pos <= l) || pos >= count.max(1) {
            errs.push(format!("{at}: 글자 모양 위치 {pos} 순서 · 범위"));
        }
        last_pos = Some(pos);
        if id >= c.chars {
            errs.push(format!("{at}: 글자 모양 {id} 범위 밖"));
        }
    }
    // 줄 배치
    let segs = find(TAG_PARA_LINE_SEG).unwrap_or(&[]);
    if segs.len() % 36 != 0 || segs.len() / 36 != u16_at(h, 16) as usize || segs.is_empty() {
        errs.push(format!("{at}: 줄 수 {} ≠ 줄 배치 {}", u16_at(h, 16), segs.len() as f32 / 36.0));
    }
    let mut last_start = None;
    for k in 0..segs.len() / 36 {
        let start = u32_at(segs, k * 36);
        if last_start.is_some_and(|l| start <= l) || start >= count.max(1) || (k == 0 && start != 0) {
            errs.push(format!("{at}: 줄 시작 {start} 순서 · 범위"));
        }
        last_start = Some(start);
    }
    // 영역 태그
    let ranges = find(TAG_PARA_RANGE_TAG).map(|d| d.len() / 12).unwrap_or(0);
    if ranges != u16_at(h, 14) as usize {
        errs.push(format!("{at}: 영역 수 {} ≠ 레코드 {ranges}", u16_at(h, 14)));
    }
    // 컨트롤 글자와 컨트롤 레코드, 마스크
    let mut mask = 0u32;
    let mut ids = Vec::new();
    let mut k = 0;
    while k < text.len() {
        let code = text[k];
        if code < 32 && code != 13 {
            mask |= 1 << code;
        }
        match code {
            1 | 2 | 3 | 11 | 12 | 14..=18 | 21..=23 => {
                if text.get(k + 7) != Some(&code) {
                    errs.push(format!("{at}: 컨트롤 글자 {code} 가 8글자로 닫히지 않습니다"));
                }
                ids.push(text.get(k + 1).copied().unwrap_or(0) as u32 | (text.get(k + 2).copied().unwrap_or(0) as u32) << 16);
                k += 8;
            }
            4..=9 | 19 | 20 => k += 8,
            _ => k += 1,
        }
    }
    if mask != u32_at(h, 4) {
        errs.push(format!("{at}: 컨트롤 마스크 {:#x} ≠ 글자 {:#x}", u32_at(h, 4), mask));
    }
    let ctrls: Vec<u32> = kids.iter().filter(|&&j| recs[j].tag == TAG_CTRL_HEADER).map(|&j| u32_at(recs[j].data, 0)).collect();
    if ids != ctrls {
        errs.push(format!("{at}: 컨트롤 글자 {:?} ≠ 컨트롤 레코드 {:?}", ids.iter().map(|&x| id_name(x)).collect::<Vec<_>>(), ctrls.iter().map(|&x| id_name(x)).collect::<Vec<_>>()));
    }
    for id in ctrls {
        *stats.controls.entry(id_name(id)).or_default() += 1;
    }
}

/// 컨트롤 아래 문단 목록 · 참조 번호
fn control(recs: &[Record], i: usize, c: &Counts, path: &str, errs: &mut Vec<String>) {
    let d = recs[i].data;
    let id = u32_at(d, 0);
    let at = format!("{path} {} #{i}", id_name(id));
    let kids = children(recs, i);
    // 문단 목록 머리마다 뒤따르는 문단 수
    let mut lists: Vec<(usize, Vec<usize>)> = Vec::new();
    let mut walk = |kids: &[usize]| {
        for (k, &j) in kids.iter().enumerate() {
            if recs[j].tag != TAG_LIST_HEADER {
                continue;
            }
            let paras: Vec<usize> = kids[k + 1..].iter().copied().take_while(|&q| recs[q].tag == TAG_PARA_HEADER).collect();
            lists.push((j, paras));
        }
    };
    walk(&kids);
    // 그리기 개체 요소 아래 (글상자)
    let mut stack: Vec<usize> = kids.iter().copied().filter(|&j| recs[j].tag == TAG_SHAPE_COMPONENT).collect();
    while let Some(s) = stack.pop() {
        let sk = children(recs, s);
        walk(&sk);
        stack.extend(sk.iter().copied().filter(|&j| recs[j].tag == TAG_SHAPE_COMPONENT));
        if let Some(&p) = sk.iter().find(|&&j| recs[j].tag == TAG_SHAPE_PICTURE) {
            let bin = u16_at(recs[p].data, 71) as u32;
            if bin == 0 || bin > c.bin {
                errs.push(format!("{at}: 그림 BinData {bin} 범위 밖"));
            }
        }
        // 그림 채우기의 BinData 번호
        let sd = recs[s].data;
        let _ = sd;
    }
    for (j, paras) in &lists {
        let n = u32_at(recs[*j].data, 0) as usize & 0xFFFF;
        if n != paras.len() {
            errs.push(format!("{at}: 문단 목록 머리 {n}개 ≠ 뒤따르는 문단 {}", paras.len()));
        }
        last_marks(recs, paras, &at, errs);
    }
    match &id.to_be_bytes() {
        b"tbl " => {
            let Some(&t) = kids.iter().find(|&&j| recs[j].tag == TAG_TABLE) else {
                errs.push(format!("{at}: TABLE 레코드가 없습니다"));
                return;
            };
            let td = recs[t].data;
            let rows = u16_at(td, 4) as usize;
            let cells: usize = (0..rows).map(|r| u16_at(td, 18 + r * 2) as usize).sum();
            let fill = u16_at(td, 18 + rows * 2) as u32;
            if fill > c.fills {
                errs.push(format!("{at}: 표 테두리 {fill} 범위 밖"));
            }
            let cell_lists: Vec<usize> = kids.iter().copied().skip_while(|&j| j != t).filter(|&j| recs[j].tag == TAG_LIST_HEADER).collect();
            if cells != cell_lists.len() {
                errs.push(format!("{at}: 행마다 칸 수 합 {cells} ≠ 칸 {}", cell_lists.len()));
            }
            let cols = u16_at(td, 6);
            for j in cell_lists {
                let l = recs[j].data;
                let (col, row, cs, rs) = (u16_at(l, 8), u16_at(l, 10), u16_at(l, 12), u16_at(l, 14));
                if col + cs > cols || row as usize + rs as usize > rows || cs == 0 || rs == 0 {
                    errs.push(format!("{at}: 칸 ({row},{col}) 걸침 ({rs},{cs}) 이 표 밖"));
                }
                if u16_at(l, 32) as u32 > c.fills {
                    errs.push(format!("{at}: 칸 테두리 {} 범위 밖", u16_at(l, 32)));
                }
            }
        }
        b"secd" => {
            let outline = u16_at(d, 18) as u32;
            if outline > c.numberings {
                errs.push(format!("{at}: 개요 번호 {outline} 범위 밖"));
            }
            for &j in kids.iter().filter(|&&j| recs[j].tag == 0x4B) {
                if u16_at(recs[j].data, 12) as u32 > c.fills {
                    errs.push(format!("{at}: 쪽 테두리 범위 밖"));
                }
            }
        }
        _ => {}
    }
}

// ───── HWPX ─────

/// HWPX 패키지 검사
pub(super) fn hwpx(bytes: &[u8]) -> Result<(), Vec<String>> {
    let mut errs = Vec::new();
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| vec![format!("zip: {e}")])?;
    let names: Vec<String> = zip.file_names().map(String::from).collect();
    {
        let first = zip.by_index(0).map_err(|e| vec![e.to_string()])?;
        if first.name() != "mimetype" || first.compression() != zip::CompressionMethod::Stored {
            errs.push("첫 항목이 압축하지 않은 mimetype 이 아닙니다".into());
        }
    }
    let mut read = |name: &str| -> Option<String> {
        let mut f = zip.by_name(name).ok()?;
        let mut s = String::new();
        f.read_to_string(&mut s).ok()?;
        Some(s)
    };
    let Some(hpf) = read("Contents/content.hpf") else { return Err(vec!["content.hpf 가 없습니다".into()]) };
    let Some(header) = read("Contents/header.xml") else { return Err(vec!["header.xml 이 없습니다".into()]) };
    let hpf_doc = roxmltree::Document::parse(&hpf).map_err(|e| vec![format!("content.hpf: {e}")])?;
    let mut items: HashMap<String, String> = HashMap::new();
    for n in hpf_doc.descendants().filter(|n| n.tag_name().name() == "item") {
        let (id, href) = (n.attribute("id").unwrap_or(""), n.attribute("href").unwrap_or(""));
        if !names.iter().any(|x| x == href) {
            errs.push(format!("목록의 {href} 파일이 없습니다"));
        }
        items.insert(id.to_string(), href.to_string());
    }
    for n in names.iter().filter(|n| n.starts_with("BinData/")) {
        if !items.values().any(|h| h == n) {
            errs.push(format!("{n} 이 content.hpf 목록에 없습니다"));
        }
    }
    let spine: Vec<String> = hpf_doc.descendants().filter(|n| n.tag_name().name() == "itemref").filter_map(|n| n.attribute("idref").map(String::from)).collect();
    for s in &spine {
        if !items.contains_key(s) {
            errs.push(format!("spine 의 {s} 가 목록에 없습니다"));
        }
    }

    let head = roxmltree::Document::parse(&header).map_err(|e| vec![format!("header.xml: {e}")])?;
    let count_of = |list: &str, item: &str| -> usize {
        head.descendants().find(|n| n.tag_name().name() == list).map(|n| n.children().filter(|c| c.tag_name().name() == item).count()).unwrap_or(0)
    };
    for (list, item) in [("fontfaces", "fontface"), ("borderFills", "borderFill"), ("charProperties", "charPr"), ("tabProperties", "tabPr"), ("numberings", "numbering"), ("bullets", "bullet"), ("paraProperties", "paraPr"), ("styles", "style")] {
        if let Some(n) = head.descendants().find(|n| n.tag_name().name() == list) {
            let want: usize = n.attribute("itemCnt").and_then(|v| v.parse().ok()).unwrap_or(usize::MAX);
            if want != count_of(list, item) {
                errs.push(format!("{list}: itemCnt {want} ≠ {}", count_of(list, item)));
            }
        }
    }
    let mut font_counts = Vec::new();
    for f in head.descendants().filter(|n| n.tag_name().name() == "fontface") {
        let want: usize = f.attribute("fontCnt").and_then(|v| v.parse().ok()).unwrap_or(usize::MAX);
        let have = f.children().filter(|c| c.tag_name().name() == "font").count();
        if want != have {
            errs.push(format!("fontface {:?}: fontCnt {want} ≠ {have}", f.attribute("lang")));
        }
        font_counts.push(have);
    }
    let ids = |item: &str| -> HashSet<String> { head.descendants().filter(|n| n.tag_name().name() == item && n.parent().is_some_and(|p| p.tag_name().name() != "bullet")).filter_map(|n| n.attribute("id").map(String::from)).collect() };
    let (fills, chars, paras, tabs, nums, bullets, styles) = (ids("borderFill"), ids("charPr"), ids("paraPr"), ids("tabPr"), ids("numbering"), ids("bullet"), ids("style"));
    let sections: Vec<&String> = items.iter().filter(|(_, h)| h.starts_with("Contents/section")).map(|(_, h)| h).collect();
    if let Some(sc) = head.root_element().attribute("secCnt") {
        if sc.parse::<usize>().ok() != Some(sections.len()) {
            errs.push(format!("secCnt {sc} ≠ 구역 {}", sections.len()));
        }
    }
    let refs = |doc: &roxmltree::Document, what: &str, errs: &mut Vec<String>| {
        for n in doc.descendants().filter(|n| n.is_element()) {
            for a in n.attributes() {
                let v = a.value();
                let bad = match a.name() {
                    "borderFillIDRef" => !fills.contains(v),
                    "charPrIDRef" => v != "4294967295" && !chars.contains(v),
                    "paraPrIDRef" => !paras.contains(v),
                    "tabPrIDRef" => !tabs.contains(v),
                    "styleIDRef" => n.tag_name().name() != "dutmal" && !styles.contains(v),
                    "binaryItemIDRef" => !items.contains_key(v),
                    "prIDRef" => !chars.contains(v),
                    _ => false,
                };
                if bad {
                    errs.push(format!("{what}: <{}> {}=\"{v}\" 가 없는 번호", n.tag_name().name(), a.name()));
                }
            }
            match n.tag_name().name() {
                "heading" => {
                    let id = n.attribute("idRef").unwrap_or("0");
                    let bad = match n.attribute("type") {
                        Some("NUMBER") => !nums.contains(id),
                        Some("BULLET") => !bullets.contains(id),
                        _ => false,
                    };
                    if bad {
                        errs.push(format!("{what}: 문단 머리 {:?} {id} 가 없는 번호", n.attribute("type")));
                    }
                }
                "fontRef" => {
                    for (k, (_, lang)) in [("HANGUL", "hangul"), ("LATIN", "latin"), ("HANJA", "hanja"), ("JAPANESE", "japanese"), ("OTHER", "other"), ("SYMBOL", "symbol"), ("USER", "user")].iter().enumerate() {
                        let v: usize = n.attribute(*lang).and_then(|v| v.parse().ok()).unwrap_or(usize::MAX);
                        if v >= font_counts.get(k).copied().unwrap_or(0) {
                            errs.push(format!("{what}: fontRef {lang}={v} 범위 밖"));
                        }
                    }
                }
                "masterPage" if n.attribute("idRef").is_some() => {
                    let id = n.attribute("idRef").unwrap_or("");
                    if !items.contains_key(id) {
                        errs.push(format!("{what}: 바탕쪽 {id} 가 목록에 없습니다"));
                    }
                }
                _ => {}
            }
        }
    };
    refs(&head, "header.xml", &mut errs);
    let mut others: Vec<String> = items.values().filter(|h| h.starts_with("Contents/section") || h.starts_with("Contents/masterpage")).cloned().collect();
    others.sort();
    for name in others {
        let Some(xml) = read(&name) else {
            errs.push(format!("{name} 을 읽을 수 없습니다"));
            continue;
        };
        match roxmltree::Document::parse(&xml) {
            Ok(doc) => refs(&doc, &name, &mut errs),
            Err(e) => errs.push(format!("{name}: {e}")),
        }
    }
    if errs.is_empty() { Ok(()) } else { Err(errs) }
}
