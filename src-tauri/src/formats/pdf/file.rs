//! PDF 파일 읽기: 교차 참조 (표 · 스트림 · 혼합) · 객체 스트림 · 암호 · 쪽 트리

use super::crypt::{Crypt, CryptError};
use super::filters;
use super::object::{Dict, Obj};
use super::parse::{find, indirect_body, object_header, rfind, Lexer, Tok};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

#[derive(Debug)]
pub enum PdfError {
    /// 암호가 필요하거나 틀림
    Password,
    Other(String),
}

impl std::fmt::Display for PdfError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PdfError::Password => write!(f, "암호가 필요합니다"),
            PdfError::Other(s) => write!(f, "{s}"),
        }
    }
}

#[derive(Clone, Copy, Debug)]
enum XEntry {
    Off(usize, u16),
    /// 객체 스트림 번호, 그 안의 차례
    Comp(u32, usize),
}

pub struct PdfFile {
    pub data: Vec<u8>,
    xref: BTreeMap<u32, XEntry>,
    pub trailer: Dict,
    pub crypt: Option<Crypt>,
    /// /Encrypt 사전 (원본 그대로)
    pub encrypt: Option<Dict>,
    encrypt_num: Option<u32>,
    cache: RefCell<HashMap<u32, Rc<Obj>>>,
    objstm: RefCell<HashMap<u32, Rc<Vec<(u32, usize, usize)>>>>,
    objstm_data: RefCell<HashMap<u32, Rc<Vec<u8>>>>,
    scanned: RefCell<Option<HashMap<u32, (usize, u16)>>>,
    pub version: String,
    /// 교차 참조를 다시 만들었는지 (깨진 파일)
    pub rebuilt: bool,
}

/// 쪽 하나: 객체 번호와 물려받은 값 (Resources · MediaBox · CropBox · Rotate) 을 채운 사전
#[derive(Clone, Debug)]
pub struct Page {
    pub num: u32,
    pub gn: u16,
    pub dict: Dict,
}

impl PdfFile {
    pub fn open(data: Vec<u8>, password: &str) -> Result<PdfFile, PdfError> {
        let start = find(&data[..data.len().min(1024)], b"%PDF-").unwrap_or(0);
        let version = data.get(start + 5..start + 8).map(|v| String::from_utf8_lossy(v).into_owned()).unwrap_or_else(|| "1.4".into());
        let mut f = PdfFile {
            data,
            xref: BTreeMap::new(),
            trailer: Dict::new(),
            crypt: None,
            encrypt: None,
            encrypt_num: None,
            cache: RefCell::new(HashMap::new()),
            objstm: RefCell::new(HashMap::new()),
            objstm_data: RefCell::new(HashMap::new()),
            scanned: RefCell::new(None),
            version,
            rebuilt: false,
        };
        let ok = f.read_xref_chain(start);
        if !ok || !f.trailer.has("Root") || f.root_dict().is_none() {
            f.rebuild();
            f.rebuilt = true;
        }
        if f.root_dict().is_none() {
            return Err(PdfError::Other("PDF 구조를 읽을 수 없습니다.".into()));
        }
        f.setup_crypt(password)?;
        Ok(f)
    }

    fn setup_crypt(&mut self, password: &str) -> Result<(), PdfError> {
        let Some(enc) = self.trailer.get("Encrypt").cloned() else { return Ok(()) };
        let (dict, num) = match enc {
            Obj::Ref(n, _) => (self.get(n).and_then(|o| o.as_dict().cloned()), Some(n)),
            Obj::Dict(d) => (Some(d), None),
            _ => (None, None),
        };
        let Some(dict) = dict else { return Ok(()) };
        let id0 = self.trailer.get("ID").and_then(Obj::as_array).and_then(|a| a.first()).and_then(Obj::as_str).unwrap_or(&[]).to_vec();
        let crypt = Crypt::open(&dict, &id0, password).map_err(|e| match e {
            CryptError::Password => PdfError::Password,
            CryptError::Unsupported(s) => PdfError::Other(format!("지원하지 않는 암호 방식입니다: {s}")),
        })?;
        self.crypt = Some(crypt);
        self.encrypt = Some(dict);
        self.encrypt_num = num;
        // 암호를 걸기 전에 읽은 객체는 버린다
        self.cache.borrow_mut().clear();
        self.objstm.borrow_mut().clear();
        self.objstm_data.borrow_mut().clear();
        Ok(())
    }

    // ───── 교차 참조 ─────

    fn read_xref_chain(&mut self, start: usize) -> bool {
        let tail = self.data.len().saturating_sub(2048);
        let Some(at) = rfind(&self.data[tail..], b"startxref").map(|p| p + tail) else { return false };
        let mut lx = Lexer::new(&self.data, at + 9);
        let Tok::Int(mut offset) = lx.next() else { return false };
        let mut seen = HashSet::new();
        let mut first = true;
        loop {
            let mut off = offset as usize;
            if off >= self.data.len() {
                // 앞에 쓰레기가 붙은 파일은 %PDF 자리만큼 밀린다
                off += start;
                if off >= self.data.len() {
                    return !first;
                }
            }
            if !seen.insert(off) {
                break;
            }
            let Some(trailer) = self.read_xref_at(off).or_else(|| (start > 0).then(|| self.read_xref_at(off + start)).flatten()) else { return !first };
            if first {
                self.trailer = trailer.clone();
                first = false;
            }
            // 혼합 파일: 표 + 숨은 교차 참조 스트림
            if let Some(stm) = trailer.get("XRefStm").and_then(Obj::as_int) {
                if seen.insert(stm as usize) {
                    self.read_xref_at(stm as usize);
                }
            }
            match trailer.get("Prev").and_then(Obj::as_int) {
                Some(p) => offset = p,
                None => break,
            }
        }
        !first
    }

    /// 교차 참조 한 덩이를 읽어 (이미 있는 번호는 두고) 넣고 그 트레일러를 돌려준다
    fn read_xref_at(&mut self, off: usize) -> Option<Dict> {
        let mut lx = Lexer::new(&self.data, off);
        lx.skip_ws();
        if self.data[lx.pos..].starts_with(b"xref") {
            lx.pos += 4;
            loop {
                match lx.next() {
                    Tok::Int(first) => {
                        let Tok::Int(count) = lx.next() else { return None };
                        for i in 0..count.max(0) {
                            let (Tok::Int(o), Tok::Int(g), Tok::Word(kind)) = (lx.next(), lx.next(), lx.next()) else { break };
                            let num = (first + i) as u32;
                            if kind == b"n" && o > 0 {
                                self.xref.entry(num).or_insert(XEntry::Off(o as usize, g as u16));
                            } else {
                                // 지운 객체: 더 오래된 덩이의 값을 막는다
                                self.xref.entry(num).or_insert(XEntry::Off(0, 0));
                            }
                        }
                    }
                    Tok::Word(w) if w == b"trailer" => {
                        let t = lx.object()?;
                        return t.as_dict().cloned();
                    }
                    _ => return None,
                }
            }
        }
        // 교차 참조 스트림
        let (_, _, body) = object_header(&self.data, lx.pos)?;
        let obj = indirect_body(&self.data, body, &|l| l.as_int().map(|v| v as usize))?;
        let Obj::Stream(s) = obj else { return None };
        if s.dict.name("Type") != Some(b"XRef") {
            return None;
        }
        let raw = filters::decode(&s.dict, &s.data)?;
        let w: Vec<usize> = s.dict.get("W")?.as_numbers()?.iter().map(|&x| x as usize).collect();
        if w.len() < 3 {
            return None;
        }
        let size = s.dict.get("Size").and_then(Obj::as_int).unwrap_or(0);
        let index: Vec<i64> = s.dict.get("Index").and_then(Obj::as_numbers).map(|v| v.iter().map(|&x| x as i64).collect()).unwrap_or_else(|| vec![0, size]);
        let row = w[0] + w[1] + w[2];
        let mut p = 0;
        let field = |b: &[u8], n: usize| -> u64 { b.iter().take(n).fold(0u64, |a, &x| a << 8 | x as u64) };
        for pair in index.chunks(2) {
            if pair.len() < 2 {
                break;
            }
            for i in 0..pair[1].max(0) {
                if p + row > raw.len() {
                    break;
                }
                let r = &raw[p..p + row];
                p += row;
                let kind = if w[0] == 0 { 1 } else { field(r, w[0]) };
                let a = field(&r[w[0]..], w[1]);
                let b = field(&r[w[0] + w[1]..], w[2]);
                let num = (pair[0] + i) as u32;
                let e = match kind {
                    0 => XEntry::Off(0, 0),
                    1 => XEntry::Off(a as usize, b as u16),
                    2 => XEntry::Comp(a as u32, b as usize),
                    _ => continue,
                };
                self.xref.entry(num).or_insert(e);
            }
        }
        Some(s.dict)
    }

    /// 교차 참조가 깨졌을 때: 파일 전체에서 `n g obj` 를 찾아 다시 만든다
    fn rebuild(&mut self) {
        let table = self.scan();
        self.xref.clear();
        for (&n, &(off, g)) in &table {
            self.xref.insert(n, XEntry::Off(off, g));
        }
        // 객체 스트림 안의 객체
        let stms: Vec<u32> = table.keys().copied().collect();
        for n in stms {
            if let Some(o) = self.get(n) {
                if let Obj::Stream(s) = &*o {
                    if s.dict.name("Type") == Some(b"ObjStm") {
                        if let Some(list) = self.objstm_index(n) {
                            for (i, &(num, _, _)) in list.iter().enumerate() {
                                self.xref.entry(num).or_insert(XEntry::Comp(n, i));
                            }
                        }
                    }
                }
            }
        }
        self.cache.borrow_mut().clear();
        // 트레일러: 마지막 trailer 사전, 없으면 카탈로그를 찾는다
        let mut trailer = Dict::new();
        let mut at = self.data.len();
        while let Some(p) = rfind(&self.data[..at], b"trailer") {
            if let Some(Obj::Dict(d)) = Lexer::new(&self.data, p + 7).object() {
                if d.has("Root") {
                    trailer = d;
                    break;
                }
            }
            at = p;
        }
        if !trailer.has("Root") {
            for (&n, _) in self.xref.clone().iter() {
                if let Some(o) = self.get(n) {
                    if let Some(d) = o.as_dict() {
                        if d.name("Type") == Some(b"XRef") && d.has("Root") {
                            for k in ["Root", "Info", "ID", "Encrypt"] {
                                if let Some(v) = d.get(k) {
                                    trailer.set(k, v.clone());
                                }
                            }
                        }
                        if !trailer.has("Root") && d.name("Type") == Some(b"Catalog") {
                            trailer.set("Root", Obj::Ref(n, self.gen_of(n)));
                        }
                    }
                }
            }
        }
        trailer.remove("Prev");
        trailer.remove("XRefStm");
        self.trailer = trailer;
    }

    fn scan(&self) -> HashMap<u32, (usize, u16)> {
        if let Some(t) = self.scanned.borrow().as_ref() {
            return t.clone();
        }
        let mut table = HashMap::new();
        let d = &self.data;
        let mut i = 0;
        while let Some(p) = find(&d[i..], b"obj").map(|p| p + i) {
            i = p + 3;
            // 뒤로 가며 `n g ` 찾기
            let mut q = p;
            while q > 0 && super::parse::is_white(d[q - 1]) {
                q -= 1;
            }
            let ge = q;
            while q > 0 && d[q - 1].is_ascii_digit() {
                q -= 1;
            }
            if q == ge {
                continue;
            }
            let gs = q;
            while q > 0 && super::parse::is_white(d[q - 1]) {
                q -= 1;
            }
            let ne = q;
            while q > 0 && d[q - 1].is_ascii_digit() {
                q -= 1;
            }
            if q == ne || ne == gs {
                continue;
            }
            let (Ok(n), Ok(g)) = (std::str::from_utf8(&d[q..ne]).unwrap_or("").parse::<u32>(), std::str::from_utf8(&d[gs..ge]).unwrap_or("").parse::<u16>()) else { continue };
            table.insert(n, (q, g));
        }
        *self.scanned.borrow_mut() = Some(table.clone());
        table
    }

    // ───── 객체 ─────

    pub fn root_dict(&self) -> Option<Dict> {
        let r = self.trailer.get("Root")?;
        self.resolve(r).as_dict().cloned()
    }

    pub fn max_num(&self) -> u32 {
        let size = self.trailer.get("Size").and_then(Obj::as_int).unwrap_or(0).max(0) as u32;
        self.xref.keys().next_back().copied().unwrap_or(0).max(size.saturating_sub(1))
    }

    pub fn gen_of(&self, num: u32) -> u16 {
        match self.xref.get(&num) {
            Some(XEntry::Off(_, g)) => *g,
            _ => 0,
        }
    }

    pub fn get(&self, num: u32) -> Option<Rc<Obj>> {
        if let Some(o) = self.cache.borrow().get(&num) {
            return Some(o.clone());
        }
        let obj = self.load(num)?;
        let rc = Rc::new(obj);
        self.cache.borrow_mut().insert(num, rc.clone());
        Some(rc)
    }

    fn load(&self, num: u32) -> Option<Obj> {
        match *self.xref.get(&num)? {
            XEntry::Off(0, _) => None,
            XEntry::Off(off, gn) => {
                let at = match object_header(&self.data, off) {
                    Some((n, _, body)) if n == num => Some(body),
                    _ => None,
                };
                let body = match at {
                    Some(b) => b,
                    None => {
                        let (o, _) = *self.scan().get(&num)?;
                        object_header(&self.data, o)?.2
                    }
                };
                let length = |l: &Obj| -> Option<usize> {
                    match l {
                        Obj::Int(v) => Some(*v as usize),
                        Obj::Ref(n, _) if *n != num => self.get(*n).and_then(|o| o.as_int()).map(|v| v as usize),
                        _ => None,
                    }
                };
                let mut obj = indirect_body(&self.data, body, &length)?;
                if let Some(c) = &self.crypt {
                    if Some(num) != self.encrypt_num {
                        let skip_stream = match &obj {
                            Obj::Stream(s) => s.dict.name("Type") == Some(b"XRef") || (!c.encrypt_metadata && s.dict.name("Type") == Some(b"Metadata")) || is_identity_crypt(&s.dict),
                            _ => false,
                        };
                        decrypt_obj(c, num, gn, &mut obj, skip_stream);
                    }
                }
                Some(obj)
            }
            XEntry::Comp(stm, idx) => {
                let list = self.objstm_index(stm)?;
                let data = self.objstm_data.borrow().get(&stm)?.clone();
                let &(n, start, end) = list.get(idx).filter(|e| e.0 == num).or_else(|| list.iter().find(|e| e.0 == num))?;
                let _ = n;
                let mut lx = Lexer::new(&data[..end.min(data.len())], start);
                lx.object()
            }
        }
    }

    /// 객체 스트림 차례: (번호, 시작, 끝)
    fn objstm_index(&self, stm: u32) -> Option<Rc<Vec<(u32, usize, usize)>>> {
        if let Some(l) = self.objstm.borrow().get(&stm) {
            return Some(l.clone());
        }
        let o = self.get(stm)?;
        let Obj::Stream(s) = &*o else { return None };
        let data = filters::decode(&s.dict, &s.data)?;
        let n = s.dict.get("N").and_then(Obj::as_int).unwrap_or(0).max(0) as usize;
        let first = s.dict.get("First").and_then(Obj::as_int).unwrap_or(0).max(0) as usize;
        let mut lx = Lexer::new(&data, 0);
        let mut pairs = Vec::new();
        for _ in 0..n {
            let (Tok::Int(num), Tok::Int(off)) = (lx.next(), lx.next()) else { break };
            pairs.push((num as u32, first + off as usize));
        }
        let mut list = Vec::new();
        for (i, &(num, start)) in pairs.iter().enumerate() {
            let end = pairs.get(i + 1).map(|p| p.1).unwrap_or(data.len());
            list.push((num, start, end.max(start)));
        }
        let rc = Rc::new(list);
        self.objstm.borrow_mut().insert(stm, rc.clone());
        self.objstm_data.borrow_mut().insert(stm, Rc::new(data));
        Some(rc)
    }

    /// 참조면 따라간다 (없으면 null)
    pub fn resolve(&self, o: &Obj) -> Obj {
        let mut cur = o.clone();
        for _ in 0..32 {
            match cur {
                Obj::Ref(n, _) => cur = self.get(n).map(|r| (*r).clone()).unwrap_or(Obj::Null),
                _ => return cur,
            }
        }
        Obj::Null
    }

    /// 사전 값 (참조 따라감)
    pub fn dget(&self, d: &Dict, key: &str) -> Obj {
        d.get(key).map(|v| self.resolve(v)).unwrap_or(Obj::Null)
    }

    // ───── 쪽 ─────

    pub fn pages(&self) -> Vec<Page> {
        let mut out = Vec::new();
        let Some(root) = self.root_dict() else { return out };
        let Some(pages) = root.get("Pages") else { return out };
        let mut seen = HashSet::new();
        self.walk_pages(pages, &Dict::new(), &mut out, &mut seen, 0);
        out
    }

    fn walk_pages(&self, node: &Obj, inherited: &Dict, out: &mut Vec<Page>, seen: &mut HashSet<u32>, depth: usize) {
        if depth > 64 {
            return;
        }
        let (num, gn) = match node {
            Obj::Ref(n, g) => (*n, *g),
            _ => return,
        };
        if !seen.insert(num) {
            return;
        }
        let Some(obj) = self.get(num) else { return };
        let Some(d) = obj.as_dict() else { return };
        let mut inh = inherited.clone();
        for k in ["Resources", "MediaBox", "CropBox", "Rotate"] {
            if let Some(v) = d.get(k) {
                inh.set(k, v.clone());
            }
        }
        let is_pages = d.name("Type") == Some(b"Pages") || (d.name("Type").is_none() && d.has("Kids"));
        if is_pages {
            if let Obj::Array(kids) = self.dget(d, "Kids") {
                for k in &kids {
                    self.walk_pages(k, &inh, out, seen, depth + 1);
                }
            }
            return;
        }
        let mut dict = d.clone();
        for (k, v) in &inh.0 {
            if !dict.0.iter().any(|(x, _)| x == k) {
                dict.0.push((k.clone(), v.clone()));
            }
        }
        if !dict.has("MediaBox") {
            dict.set("MediaBox", vec![Obj::Int(0), Obj::Int(0), Obj::Int(612), Obj::Int(792)]);
        }
        out.push(Page { num, gn, dict });
    }

    /// 쪽 트리의 중간 마디 (쪽이 아닌 /Pages) 번호
    pub fn page_tree_nodes(&self) -> HashSet<u32> {
        let mut out = HashSet::new();
        let Some(root) = self.root_dict() else { return out };
        let mut stack = vec![root.get("Pages").cloned().unwrap_or(Obj::Null)];
        while let Some(n) = stack.pop() {
            let Obj::Ref(num, _) = n else { continue };
            if !out.insert(num) {
                continue;
            }
            if let Some(o) = self.get(num) {
                if let Some(d) = o.as_dict() {
                    if d.has("Kids") {
                        if let Obj::Array(kids) = self.dget(d, "Kids") {
                            stack.extend(kids);
                        }
                    } else {
                        out.remove(&num);
                    }
                }
            }
        }
        out
    }
}

fn is_identity_crypt(d: &Dict) -> bool {
    match d.get("Filter") {
        Some(Obj::Name(n)) => n == b"Crypt",
        Some(Obj::Array(a)) => a.first().and_then(Obj::as_name) == Some(b"Crypt"),
        _ => false,
    }
}

fn decrypt_obj(c: &Crypt, num: u32, gn: u16, o: &mut Obj, skip_stream: bool) {
    match o {
        Obj::Str(s) => *s = c.decrypt(num, gn, s, false),
        Obj::Array(a) => a.iter_mut().for_each(|x| decrypt_obj(c, num, gn, x, false)),
        Obj::Dict(d) => decrypt_dict(c, num, gn, d),
        Obj::Stream(s) => {
            decrypt_dict(c, num, gn, &mut s.dict);
            if !skip_stream {
                s.data = c.decrypt(num, gn, &s.data, true);
            }
        }
        _ => {}
    }
}

fn decrypt_dict(c: &Crypt, num: u32, gn: u16, d: &mut Dict) {
    // 서명 사전의 /Contents 는 암호화하지 않는다
    let is_sig = d.name("Type") == Some(b"Sig") || (d.has("ByteRange") && d.has("Contents"));
    for (k, v) in d.0.iter_mut() {
        if is_sig && k == b"Contents" {
            continue;
        }
        decrypt_obj(c, num, gn, v, false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_sample_hybrid_file() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../test_file/sample.pdf");
        let f = PdfFile::open(std::fs::read(path).unwrap(), "").unwrap();
        let pages = f.pages();
        assert_eq!(pages.len(), 1);
        assert!(pages[0].dict.has("Resources"));
        assert!(f.root_dict().unwrap().has("Outlines"));
    }

    #[test]
    fn rebuilds_broken_xref() {
        let doc = b"%PDF-1.4\n1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj\n2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj\n3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>> endobj\ntrailer <</Root 1 0 R/Size 4>>\nstartxref\n999\n%%EOF";
        let f = PdfFile::open(doc.to_vec(), "").unwrap();
        assert_eq!(f.pages().len(), 1);
    }
}
