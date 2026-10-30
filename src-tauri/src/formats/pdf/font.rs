//! 넣을 글자용 글꼴: 시스템 TrueType 글꼴을 읽어 쓴 글자만 담은 서브셋으로 심는다 (Type0 · CIDFontType2 · Identity-H)

use super::filters::deflate;
use super::object::{Dict, Obj, Stream};
use super::write::Store;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;

pub struct TtFont {
    data: Vec<u8>,
    /// 글꼴 시작 위치 (TTC 안)
    base: usize,
    tables: HashMap<[u8; 4], (usize, usize)>,
    pub units: f64,
    pub num_glyphs: u16,
    cmap: HashMap<u32, u16>,
    advances: Vec<u16>,
    pub ascent: f64,
    pub descent: f64,
    pub cap_height: f64,
    pub bbox: [f64; 4],
    pub name: String,
    pub bold: bool,
    pub italic: bool,
}

fn u16_at(d: &[u8], p: usize) -> u16 {
    d.get(p..p + 2).map(|b| u16::from_be_bytes([b[0], b[1]])).unwrap_or(0)
}
fn i16_at(d: &[u8], p: usize) -> i16 {
    u16_at(d, p) as i16
}
fn u32_at(d: &[u8], p: usize) -> u32 {
    d.get(p..p + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}

impl TtFont {
    /// 파일에서 글꼴 하나 (TTC 면 family 이름이 맞는 것, 없으면 첫째)
    pub fn load(path: &std::path::Path, family: Option<&str>) -> Option<TtFont> {
        let data = std::fs::read(path).ok()?;
        if data.starts_with(b"ttcf") {
            let n = u32_at(&data, 8) as usize;
            let offsets: Vec<usize> = (0..n).map(|i| u32_at(&data, 12 + i * 4) as usize).collect();
            let fonts: Vec<TtFont> = offsets.iter().filter_map(|&o| TtFont::parse(data.clone(), o)).collect();
            if let Some(f) = family {
                if let Some(i) = fonts.iter().position(|x| x.family_names().iter().any(|n| n.eq_ignore_ascii_case(f))) {
                    return fonts.into_iter().nth(i);
                }
            }
            return fonts.into_iter().next();
        }
        TtFont::parse(data, 0)
    }

    fn parse(data: Vec<u8>, base: usize) -> Option<TtFont> {
        let n = u16_at(&data, base + 4) as usize;
        let mut tables = HashMap::new();
        for i in 0..n {
            let r = base + 12 + i * 16;
            let tag: [u8; 4] = data.get(r..r + 4)?.try_into().ok()?;
            tables.insert(tag, (u32_at(&data, r + 8) as usize, u32_at(&data, r + 12) as usize));
        }
        // CFF 글꼴은 서브셋을 만들지 않는다
        if !tables.contains_key(b"glyf") || !tables.contains_key(b"loca") {
            return None;
        }
        let mut f = TtFont {
            data,
            base,
            tables,
            units: 1000.0,
            num_glyphs: 0,
            cmap: HashMap::new(),
            advances: Vec::new(),
            ascent: 800.0,
            descent: -200.0,
            cap_height: 700.0,
            bbox: [0.0, -200.0, 1000.0, 900.0],
            name: String::new(),
            bold: false,
            italic: false,
        };
        let (head, _) = *f.tables.get(b"head")?;
        f.units = u16_at(&f.data, head + 18).max(16) as f64;
        let s = 1000.0 / f.units;
        f.bbox = [i16_at(&f.data, head + 36) as f64 * s, i16_at(&f.data, head + 38) as f64 * s, i16_at(&f.data, head + 40) as f64 * s, i16_at(&f.data, head + 42) as f64 * s];
        let style = u16_at(&f.data, head + 44);
        f.bold = style & 1 != 0;
        f.italic = style & 2 != 0;
        let (maxp, _) = *f.tables.get(b"maxp")?;
        f.num_glyphs = u16_at(&f.data, maxp + 4);
        let (hhea, _) = *f.tables.get(b"hhea")?;
        f.ascent = i16_at(&f.data, hhea + 4) as f64 * s;
        f.descent = i16_at(&f.data, hhea + 6) as f64 * s;
        let metrics = u16_at(&f.data, hhea + 34) as usize;
        if let Some(&(os2, len)) = f.tables.get(b"OS/2") {
            if len >= 90 {
                f.cap_height = i16_at(&f.data, os2 + 88) as f64 * s;
            }
            // 글자 모양 줄 (typo) 을 쓰는 글꼴
            let typo_a = i16_at(&f.data, os2 + 68) as f64 * s;
            let typo_d = i16_at(&f.data, os2 + 70) as f64 * s;
            if f.ascent == 0.0 && typo_a != 0.0 {
                f.ascent = typo_a;
                f.descent = typo_d;
            }
        }
        if let Some(&(hmtx, _)) = f.tables.get(b"hmtx") {
            let mut last = 0;
            for i in 0..f.num_glyphs as usize {
                if i < metrics {
                    last = u16_at(&f.data, hmtx + i * 4);
                }
                f.advances.push(last);
            }
        }
        f.read_cmap();
        f.name = f.postscript_name().unwrap_or_else(|| "Font".into());
        Some(f)
    }

    fn read_cmap(&mut self) {
        let Some(&(cmap, _)) = self.tables.get(b"cmap") else { return };
        let d = &self.data;
        let n = u16_at(d, cmap + 2) as usize;
        let mut best: Option<(u32, usize)> = None;
        for i in 0..n {
            let r = cmap + 4 + i * 8;
            let (pid, eid, off) = (u16_at(d, r), u16_at(d, r + 2), u32_at(d, r + 4) as usize);
            let score = match (pid, eid) {
                (3, 10) => 4,
                (0, 4) | (0, 6) => 3,
                (3, 1) => 2,
                (0, _) => 1,
                _ => 0,
            };
            if score > 0 && best.is_none_or(|b| score > b.0) {
                best = Some((score, cmap + off));
            }
        }
        let Some((_, t)) = best else { return };
        match u16_at(d, t) {
            4 => {
                let segs = u16_at(d, t + 6) as usize / 2;
                let ends = t + 14;
                let starts = ends + segs * 2 + 2;
                let deltas = starts + segs * 2;
                let ranges = deltas + segs * 2;
                for s in 0..segs {
                    let (end, start) = (u16_at(d, ends + s * 2) as u32, u16_at(d, starts + s * 2) as u32);
                    let delta = u16_at(d, deltas + s * 2);
                    let ro = u16_at(d, ranges + s * 2) as usize;
                    if start > end || end == 0xFFFF && start == 0xFFFF {
                        continue;
                    }
                    for c in start..=end {
                        let g = if ro == 0 {
                            (c as u16).wrapping_add(delta)
                        } else {
                            let p = ranges + s * 2 + ro + (c - start) as usize * 2;
                            let g = u16_at(d, p);
                            if g == 0 {
                                0
                            } else {
                                g.wrapping_add(delta)
                            }
                        };
                        if g != 0 {
                            self.cmap.insert(c, g);
                        }
                    }
                }
            }
            12 => {
                let groups = u32_at(d, t + 12) as usize;
                for i in 0..groups {
                    let r = t + 16 + i * 12;
                    let (s, e, g) = (u32_at(d, r), u32_at(d, r + 4), u32_at(d, r + 8));
                    for c in s..=e.min(s + 0x10000) {
                        self.cmap.insert(c, (g + c - s) as u16);
                    }
                }
            }
            _ => {}
        }
    }

    fn names(&self, id: u16) -> Vec<String> {
        let Some(&(name, _)) = self.tables.get(b"name") else { return vec![] };
        let d = &self.data;
        let count = u16_at(d, name + 2) as usize;
        let strings = name + u16_at(d, name + 4) as usize;
        let mut out = Vec::new();
        for i in 0..count {
            let r = name + 6 + i * 12;
            let (pid, nid, len, off) = (u16_at(d, r), u16_at(d, r + 6), u16_at(d, r + 8) as usize, u16_at(d, r + 10) as usize);
            if nid != id {
                continue;
            }
            let Some(b) = d.get(strings + off..strings + off + len) else { continue };
            let s = if pid == 3 || pid == 0 {
                String::from_utf16_lossy(&b.chunks(2).filter(|c| c.len() == 2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>())
            } else {
                String::from_utf8_lossy(b).into_owned()
            };
            if !s.is_empty() {
                out.push(s);
            }
        }
        out
    }

    pub fn family_names(&self) -> Vec<String> {
        self.names(1)
    }

    fn postscript_name(&self) -> Option<String> {
        let n = self.names(6).into_iter().next()?;
        Some(n.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect())
    }

    pub fn glyph(&self, c: char) -> u16 {
        self.cmap.get(&(c as u32)).copied().unwrap_or(0)
    }

    pub fn has(&self, c: char) -> bool {
        self.glyph(c) != 0
    }

    /// 글자 너비 (1000 단위)
    pub fn advance(&self, gid: u16) -> f64 {
        self.advances.get(gid as usize).copied().unwrap_or(0) as f64 * 1000.0 / self.units
    }

    fn glyph_range(&self, gid: u16) -> (usize, usize) {
        let (loca, _) = self.tables[b"loca"];
        let (head, _) = self.tables[b"head"];
        let long = i16_at(&self.data, head + 50) == 1;
        let g = gid as usize;
        if long {
            (u32_at(&self.data, loca + g * 4) as usize, u32_at(&self.data, loca + g * 4 + 4) as usize)
        } else {
            (u16_at(&self.data, loca + g * 2) as usize * 2, u16_at(&self.data, loca + g * 2 + 2) as usize * 2)
        }
    }

    /// 쓴 글리프만 남긴 글꼴 파일 (글리프 번호는 그대로)
    pub fn subset(&self, used: &BTreeSet<u16>) -> Vec<u8> {
        let (glyf, _) = self.tables[b"glyf"];
        // 합성 글리프의 부품까지
        let mut keep: BTreeSet<u16> = used.clone();
        keep.insert(0);
        let mut stack: Vec<u16> = keep.iter().copied().collect();
        while let Some(g) = stack.pop() {
            let (s, e) = self.glyph_range(g);
            if e <= s {
                continue;
            }
            let p = glyf + s;
            if i16_at(&self.data, p) >= 0 {
                continue;
            }
            let mut q = p + 10;
            loop {
                let flags = u16_at(&self.data, q);
                let comp = u16_at(&self.data, q + 2);
                if comp < self.num_glyphs && keep.insert(comp) {
                    stack.push(comp);
                }
                q += 4 + if flags & 1 != 0 { 4 } else { 2 };
                q += if flags & 8 != 0 {
                    2
                } else if flags & 0x40 != 0 {
                    4
                } else if flags & 0x80 != 0 {
                    8
                } else {
                    0
                };
                if flags & 0x20 == 0 || q >= self.data.len() {
                    break;
                }
            }
        }
        let mut new_glyf = Vec::new();
        let mut loca = Vec::new();
        for g in 0..self.num_glyphs {
            loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
            if keep.contains(&g) {
                let (s, e) = self.glyph_range(g);
                if e > s {
                    new_glyf.extend_from_slice(&self.data[glyf + s..(glyf + e).min(self.data.len())]);
                    while new_glyf.len() % 4 != 0 {
                        new_glyf.push(0);
                    }
                }
            }
        }
        loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
        let table = |tag: &[u8; 4]| -> Option<Vec<u8>> {
            let &(o, l) = self.tables.get(tag)?;
            self.data.get(o..o + l).map(|b| b.to_vec())
        };
        let mut head = table(b"head").unwrap_or_default();
        if head.len() >= 54 {
            head[8..12].copy_from_slice(&[0, 0, 0, 0]);
            head[50..52].copy_from_slice(&1i16.to_be_bytes());
        }
        // 안 쓴 글리프 너비는 0 (압축이 잘 되게)
        let mut hmtx = table(b"hmtx").unwrap_or_default();
        let metrics = table(b"hhea").map(|h| u16_at(&h, 34) as usize).unwrap_or(0);
        for g in 0..metrics.min(hmtx.len() / 4) {
            if !keep.contains(&(g as u16)) {
                hmtx[g * 4..g * 4 + 4].copy_from_slice(&[0, 0, 0, 0]);
            }
        }
        // 빈 cmap (Identity 로 글리프 번호를 바로 쓴다)
        let cmap: Vec<u8> = vec![0, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12, 0, 4, 0, 32, 0, 0, 0, 2, 0, 2, 0, 0, 0, 0, 0xFF, 0xFF, 0, 0, 0xFF, 0xFF, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let mut tables: Vec<([u8; 4], Vec<u8>)> = vec![(*b"cmap", cmap), (*b"glyf", new_glyf), (*b"head", head), (*b"hhea", table(b"hhea").unwrap_or_default()), (*b"hmtx", hmtx), (*b"loca", loca), (*b"maxp", table(b"maxp").unwrap_or_default())];
        for tag in [b"cvt ", b"fpgm", b"prep", b"OS/2", b"post"] {
            if let Some(t) = table(tag) {
                let t = if tag == b"post" && t.len() >= 32 {
                    // 글리프 이름은 빼고 머리만 (형식 3)
                    let mut p = t[..32].to_vec();
                    p[0..4].copy_from_slice(&[0, 3, 0, 0]);
                    p
                } else {
                    t
                };
                tables.push((*tag, t));
            }
        }
        tables.sort_by(|a, b| a.0.cmp(&b.0));
        let n = tables.len() as u16;
        let mut sr = 1u16;
        let mut es = 0u16;
        while sr * 2 <= n {
            sr *= 2;
            es += 1;
        }
        let mut out = Vec::new();
        out.extend_from_slice(&0x00010000u32.to_be_bytes());
        out.extend_from_slice(&n.to_be_bytes());
        out.extend_from_slice(&(sr * 16).to_be_bytes());
        out.extend_from_slice(&es.to_be_bytes());
        out.extend_from_slice(&(n * 16 - sr * 16).to_be_bytes());
        let mut offset = 12 + 16 * tables.len();
        let mut body = Vec::new();
        for (tag, t) in &tables {
            out.extend_from_slice(tag);
            out.extend_from_slice(&checksum(t).to_be_bytes());
            out.extend_from_slice(&(offset as u32).to_be_bytes());
            out.extend_from_slice(&(t.len() as u32).to_be_bytes());
            body.extend_from_slice(t);
            while body.len() % 4 != 0 {
                body.push(0);
            }
            offset = 12 + 16 * tables.len() + body.len();
        }
        out.extend_from_slice(&body);
        let _ = self.base;
        out
    }
}

fn checksum(b: &[u8]) -> u32 {
    let mut sum = 0u32;
    for c in b.chunks(4) {
        let mut w = [0u8; 4];
        w[..c.len()].copy_from_slice(c);
        sum = sum.wrapping_add(u32::from_be_bytes(w));
    }
    sum
}

// ───── 시스템 글꼴 찾기 ─────

/// 고를 수 있는 글꼴 이름 → (파일, TTC 안 이름)
const SYSTEM_FONTS: &[(&str, &str, &str, Option<&str>)] = &[
    ("맑은 고딕", "malgun.ttf", "malgunbd.ttf", None),
    ("굴림", "gulim.ttc", "gulim.ttc", Some("Gulim")),
    ("돋움", "gulim.ttc", "gulim.ttc", Some("Dotum")),
    ("바탕", "batang.ttc", "batang.ttc", Some("Batang")),
    ("궁서", "batang.ttc", "batang.ttc", Some("Gungsuh")),
    ("나눔고딕", "NanumGothic.ttf", "NanumGothicBold.ttf", None),
    ("나눔명조", "NanumMyeongjo.ttf", "NanumMyeongjoBold.ttf", None),
    ("Arial", "arial.ttf", "arialbd.ttf", None),
    ("Times New Roman", "times.ttf", "timesbd.ttf", None),
    ("Courier New", "cour.ttf", "courbd.ttf", None),
    ("Segoe UI", "segoeui.ttf", "segoeuib.ttf", None),
    ("Calibri", "calibri.ttf", "calibrib.ttf", None),
    ("Verdana", "verdana.ttf", "verdanab.ttf", None),
    ("Georgia", "georgia.ttf", "georgiab.ttf", None),
    // macOS
    ("애플 고딕", "AppleGothic.ttf", "AppleGothic.ttf", None),
    ("애플 명조", "AppleMyungjo.ttf", "AppleMyungjo.ttf", None),
    ("Arial", "Arial.ttf", "Arial Bold.ttf", None),
    ("Times New Roman", "Times New Roman.ttf", "Times New Roman Bold.ttf", None),
    ("Courier New", "Courier New.ttf", "Courier New Bold.ttf", None),
    ("Verdana", "Verdana.ttf", "Verdana Bold.ttf", None),
    ("Georgia", "Georgia.ttf", "Georgia Bold.ttf", None),
];

fn font_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(w) = std::env::var("WINDIR") {
        dirs.push(std::path::Path::new(&w).join("Fonts"));
    }
    if let Ok(l) = std::env::var("LOCALAPPDATA") {
        dirs.push(std::path::Path::new(&l).join("Microsoft").join("Windows").join("Fonts"));
    }
    dirs.push("/usr/share/fonts/truetype".into());
    dirs.push("/Library/Fonts".into());
    dirs.push("/System/Library/Fonts".into());
    dirs.push("/System/Library/Fonts/Supplemental".into());
    if let Ok(h) = std::env::var("HOME") {
        dirs.push(std::path::Path::new(&h).join("Library").join("Fonts"));
    }
    dirs
}

fn find_file(name: &str) -> Option<std::path::PathBuf> {
    font_dirs().into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}

/// 이 컴퓨터에서 쓸 수 있는 글꼴 이름
pub fn available() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for f in SYSTEM_FONTS.iter().filter(|f| find_file(f.1).is_some()) {
        if !out.iter().any(|x| x == f.0) {
            out.push(f.0.to_string());
        }
    }
    out
}

fn load_family(family: &str, bold: bool) -> Option<TtFont> {
    let spec = SYSTEM_FONTS.iter().filter(|f| f.0.eq_ignore_ascii_case(family)).find(|f| find_file(f.1).is_some())?;
    let file = if bold { find_file(spec.2).or_else(|| find_file(spec.1)) } else { find_file(spec.1) }?;
    TtFont::load(&file, spec.3)
}

// ───── 저장하는 동안 쓰는 글꼴 묶음 ─────

pub struct FontUse {
    pub font: Rc<TtFont>,
    pub used: BTreeSet<u16>,
    pub unicode: BTreeMap<u16, String>,
    /// 미리 잡아 둔 Type0 글꼴 객체 번호
    pub num: u32,
    /// 굵게를 흉내 내야 하는지 (굵은 파일이 없을 때)
    pub fake_bold: bool,
}

#[derive(Default)]
pub struct FontBook {
    fonts: Vec<FontUse>,
    keys: HashMap<(String, bool), Option<usize>>,
}

/// 글자 줄을 글꼴별 조각으로: (글꼴 차례, 16진 글리프 문자열, 너비 1000단위 합)
pub struct Run {
    pub font: usize,
    pub hex: String,
    pub width: f64,
}

impl FontBook {
    fn get(&mut self, store: &mut Store, family: &str, bold: bool) -> Option<usize> {
        let key = (family.to_string(), bold);
        if let Some(v) = self.keys.get(&key) {
            return *v;
        }
        let loaded = load_family(family, bold).map(|f| {
            let fake = bold && !f.bold;
            (f, fake)
        });
        let idx = loaded.map(|(f, fake_bold)| {
            self.fonts.push(FontUse { font: Rc::new(f), used: BTreeSet::new(), unicode: BTreeMap::new(), num: store.alloc(), fake_bold });
            self.fonts.len() - 1
        });
        self.keys.insert(key, idx);
        idx
    }

    pub fn font(&self, i: usize) -> &FontUse {
        &self.fonts[i]
    }

    /// 글자를 그릴 글꼴 조각으로 나눈다. 고른 글꼴에 없는 글자는 맑은 고딕 · 바탕 · Arial 순으로.
    pub fn runs(&mut self, store: &mut Store, family: &str, bold: bool, text: &str) -> Vec<Run> {
        let primary = self.get(store, family, bold);
        let mut fallbacks = Vec::new();
        for f in ["맑은 고딕", "애플 고딕", "굴림", "바탕", "Arial", "Segoe UI"] {
            if let Some(i) = self.get(store, f, bold) {
                fallbacks.push(i);
            }
        }
        let mut runs: Vec<Run> = Vec::new();
        for c in text.chars() {
            let pick = primary.filter(|&i| self.fonts[i].font.has(c)).or_else(|| fallbacks.iter().copied().find(|&i| self.fonts[i].font.has(c))).or(primary).or(fallbacks.first().copied());
            let Some(fi) = pick else { continue };
            let fu = &mut self.fonts[fi];
            let g = fu.font.glyph(c);
            fu.used.insert(g);
            fu.unicode.entry(g).or_insert_with(|| c.to_string());
            let w = fu.font.advance(g);
            match runs.last_mut() {
                Some(r) if r.font == fi => {
                    r.hex.push_str(&format!("{g:04X}"));
                    r.width += w;
                }
                _ => runs.push(Run { font: fi, hex: format!("{g:04X}"), width: w }),
            }
        }
        runs
    }

    /// 글자 줄 너비 (pt)
    pub fn measure(&mut self, store: &mut Store, family: &str, bold: bool, text: &str, size: f64) -> f64 {
        self.runs(store, family, bold, text).iter().map(|r| r.width).sum::<f64>() * size / 1000.0
    }

    /// 자원 이름 (/F_o12 처럼 객체 번호로)
    pub fn res_name(&self, i: usize) -> String {
        format!("OD{}", self.fonts[i].num)
    }

    /// 다 쓴 뒤 글꼴 객체들을 만든다
    pub fn finish(self, store: &mut Store) {
        for fu in self.fonts {
            if fu.used.is_empty() {
                // 아무 데서도 안 썼어도 참조는 있을 수 있어 빈 글꼴로 둔다
            }
            let f = &fu.font;
            let tag: String = {
                let mut h = fu.num as u64 * 2654435761 + fu.used.len() as u64;
                (0..6)
                    .map(|_| {
                        let c = (b'A' + (h % 26) as u8) as char;
                        h /= 26;
                        c
                    })
                    .collect()
            };
            let base = format!("{tag}+{}", f.name);
            let file = f.subset(&fu.used);
            let file_len = file.len();
            let file_ref = store.add(Stream { dict: Dict::new().with("Length1", file_len).with("Filter", Obj::name("FlateDecode")), data: deflate(&file) });
            let flags = 4 | if f.italic { 64 } else { 0 };
            let desc = Dict::new()
                .with("Type", Obj::name("FontDescriptor"))
                .with("FontName", Obj::Name(base.clone().into_bytes()))
                .with("Flags", flags)
                .with("FontBBox", super::object::nums(&f.bbox))
                .with("ItalicAngle", if f.italic { -12 } else { 0 })
                .with("Ascent", f.ascent.round())
                .with("Descent", f.descent.round())
                .with("CapHeight", f.cap_height.round())
                .with("StemV", if f.bold || fu.fake_bold { 120 } else { 80 })
                .with("FontFile2", file_ref);
            let desc_ref = store.add(desc);
            // /W [g [w] ...]
            let mut w = Vec::new();
            for &g in &fu.used {
                w.push(Obj::from(g as u32));
                w.push(Obj::Array(vec![Obj::from(f.advance(g).round())]));
            }
            let cid = Dict::new()
                .with("Type", Obj::name("Font"))
                .with("Subtype", Obj::name("CIDFontType2"))
                .with("BaseFont", Obj::Name(base.clone().into_bytes()))
                .with("CIDSystemInfo", Dict::new().with("Registry", Obj::str("Adobe")).with("Ordering", Obj::str("Identity")).with("Supplement", 0))
                .with("FontDescriptor", desc_ref)
                .with("DW", 1000)
                .with("W", Obj::Array(w))
                .with("CIDToGIDMap", Obj::name("Identity"));
            let cid_ref = store.add(cid);
            let tounicode = store.add(Stream { dict: Dict::new().with("Filter", Obj::name("FlateDecode")), data: deflate(to_unicode(&fu.unicode).as_bytes()) });
            let t0 = Dict::new()
                .with("Type", Obj::name("Font"))
                .with("Subtype", Obj::name("Type0"))
                .with("BaseFont", Obj::Name(base.into_bytes()))
                .with("Encoding", Obj::name("Identity-H"))
                .with("DescendantFonts", vec![cid_ref])
                .with("ToUnicode", tounicode);
            store.set(fu.num, t0);
        }
    }
}

fn to_unicode(map: &BTreeMap<u16, String>) -> String {
    let mut s = String::from("/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n");
    let entries: Vec<_> = map.iter().collect();
    for chunk in entries.chunks(100) {
        s.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for (g, u) in chunk {
            let hex: String = u.encode_utf16().map(|x| format!("{x:04X}")).collect();
            s.push_str(&format!("<{:04X}> <{}>\n", g, hex));
        }
        s.push_str("endbfchar\n");
    }
    s.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subsets_malgun_when_present() {
        let Some(path) = find_file("malgun.ttf") else { return };
        let f = TtFont::load(&path, None).unwrap();
        let g = f.glyph('한');
        assert!(g != 0);
        assert!(f.advance(g) > 500.0);
        let used: BTreeSet<u16> = [g, f.glyph('A')].into_iter().collect();
        let sub = f.subset(&used);
        let back = TtFont::parse(sub.clone(), 0).unwrap();
        assert_eq!(back.num_glyphs, f.num_glyphs);
        assert!(sub.len() < 400_000, "subset {}", sub.len());
    }
}
