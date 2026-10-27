//! PDF 쓰기: 고친 객체 모음 (Store) · 전체 다시 쓰기 · 이어 쓰기 (증분 저장)

use super::crypt::Crypt;
use super::file::PdfFile;
use super::filters::deflate;
use super::object::{write_obj, Dict, Obj, Stream};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

/// 원본 파일 위에 고치고 더한 객체들
pub struct Store<'a> {
    pub base: Option<&'a PdfFile>,
    pub changed: BTreeMap<u32, Obj>,
    next: u32,
}

impl<'a> Store<'a> {
    pub fn new(base: Option<&'a PdfFile>) -> Self {
        let next = base.map(|b| b.max_num() + 1).unwrap_or(1);
        Store { base, changed: BTreeMap::new(), next }
    }

    pub fn get(&self, num: u32) -> Option<Obj> {
        if let Some(o) = self.changed.get(&num) {
            return Some(o.clone());
        }
        self.base?.get(num).map(|o| (*o).clone())
    }

    pub fn generation(&self, num: u32) -> u16 {
        match self.base {
            Some(b) if num < self.first_new() => b.gen_of(num),
            _ => 0,
        }
    }

    fn first_new(&self) -> u32 {
        self.base.map(|b| b.max_num() + 1).unwrap_or(1)
    }

    pub fn resolve(&self, o: &Obj) -> Obj {
        let mut cur = o.clone();
        for _ in 0..32 {
            match cur {
                Obj::Ref(n, _) => cur = self.get(n).unwrap_or(Obj::Null),
                _ => return cur,
            }
        }
        Obj::Null
    }

    pub fn dget(&self, d: &Dict, key: &str) -> Obj {
        d.get(key).map(|v| self.resolve(v)).unwrap_or(Obj::Null)
    }

    /// 새 객체를 넣고 참조를 돌려준다
    pub fn add(&mut self, obj: impl Into<Obj>) -> Obj {
        let n = self.alloc();
        self.changed.insert(n, obj.into());
        Obj::Ref(n, 0)
    }

    pub fn alloc(&mut self) -> u32 {
        let n = self.next;
        self.next += 1;
        n
    }

    pub fn set(&mut self, num: u32, obj: impl Into<Obj>) {
        self.changed.insert(num, obj.into());
    }

    pub fn ref_of(&self, num: u32) -> Obj {
        Obj::Ref(num, self.generation(num))
    }

    /// 다른 파일의 객체를 (참조한 것까지) 이 모음으로 옮긴다. map: 그 파일 번호 → 새 번호.
    /// skip(n) 이 Some 이면 그 객체로 따라가지 않고 그 값으로 바꾼다 (지운 쪽 → null 등).
    pub fn import(&mut self, src: &PdfFile, obj: &Obj, map: &mut HashMap<u32, u32>, skip: &dyn Fn(u32) -> Option<Obj>) -> Obj {
        let mut queue = VecDeque::new();
        let out = self.remap(obj, map, &mut queue, skip);
        while let Some(n) = queue.pop_front() {
            let new = map[&n];
            let o = src.get(n).map(|o| (*o).clone()).unwrap_or(Obj::Null);
            let mapped = self.remap(&o, map, &mut queue, skip);
            self.changed.insert(new, mapped);
        }
        out
    }

    fn remap(&mut self, o: &Obj, map: &mut HashMap<u32, u32>, queue: &mut VecDeque<u32>, skip: &dyn Fn(u32) -> Option<Obj>) -> Obj {
        match o {
            Obj::Ref(n, _) => {
                if let Some(&m) = map.get(n) {
                    return Obj::Ref(m, 0);
                }
                if let Some(v) = skip(*n) {
                    return v;
                }
                let m = self.alloc();
                map.insert(*n, m);
                queue.push_back(*n);
                Obj::Ref(m, 0)
            }
            Obj::Array(a) => Obj::Array(a.iter().map(|x| self.remap(x, map, queue, skip)).collect()),
            Obj::Dict(d) => Obj::Dict(self.remap_dict(d, map, queue, skip)),
            Obj::Stream(s) => Obj::Stream(Stream { dict: self.remap_dict(&s.dict, map, queue, skip), data: s.data.clone() }),
            _ => o.clone(),
        }
    }

    fn remap_dict(&mut self, d: &Dict, map: &mut HashMap<u32, u32>, queue: &mut VecDeque<u32>, skip: &dyn Fn(u32) -> Option<Obj>) -> Dict {
        Dict(d.0.iter().map(|(k, v)| (k.clone(), self.remap(v, map, queue, skip))).collect())
    }
}

pub struct WriteOpts {
    /// 걸 암호 (원본 암호를 그대로 쓰거나 새 암호). (열쇠, /Encrypt 사전)
    pub crypt: Option<(Crypt, Dict)>,
    /// 객체 스트림 · 교차 참조 스트림으로 줄여 쓰기
    pub compact: bool,
    /// 압축 안 된 스트림을 Flate 로
    pub compress: bool,
    pub version: String,
}

/// 참조할 수 있는 객체만 골라 처음부터 다시 쓴다. kill 번호를 가리키는 참조는 null 로.
pub fn write_full(store: &Store, trailer: &Dict, kill: &HashSet<u32>, opts: &WriteOpts) -> Vec<u8> {
    // 닿는 객체
    let mut reach: BTreeMap<u32, Obj> = BTreeMap::new();
    let mut queue: VecDeque<u32> = VecDeque::new();
    let push_refs = |o: &Obj, queue: &mut VecDeque<u32>| collect_refs(o, &mut |n| queue.push_back(n));
    for k in ["Root", "Info"] {
        if let Some(v) = trailer.get(k) {
            push_refs(v, &mut queue);
        }
    }
    while let Some(n) = queue.pop_front() {
        if reach.contains_key(&n) || kill.contains(&n) {
            continue;
        }
        let Some(mut o) = store.get(n) else {
            reach.insert(n, Obj::Null);
            continue;
        };
        scrub(&mut o, kill, store);
        push_refs(&o, &mut queue);
        reach.insert(n, o);
    }

    let mut out: Vec<u8> = Vec::new();
    let version = if opts.compact && opts.version.as_str() < "1.5" { "1.5".to_string() } else { opts.version.clone() };
    out.extend_from_slice(format!("%PDF-{version}\n").as_bytes());
    out.extend_from_slice(b"%\xE2\xE3\xCF\xD3\n");

    let mut trailer = trailer.clone();
    trailer.remove("Prev");
    trailer.remove("XRefStm");
    trailer.remove("Encrypt");
    let mut max = reach.keys().next_back().copied().unwrap_or(0);
    let enc_num = opts.crypt.as_ref().map(|_| {
        max += 1;
        max
    });

    // 객체 스트림에 넣을 것: 세대 0 · 스트림 아님
    let mut offsets: BTreeMap<u32, Entry> = BTreeMap::new();
    let mut packed: Vec<(u32, Vec<u8>)> = Vec::new();
    for (&n, o) in &reach {
        let gn = store.generation(n);
        if opts.compact && gn == 0 && !matches!(o, Obj::Stream(_)) {
            let mut b = Vec::new();
            write_obj(&mut b, o);
            packed.push((n, b));
            continue;
        }
        let mut o = o.clone();
        if opts.compress {
            compress_stream(&mut o);
        }
        if let Some((c, _)) = &opts.crypt {
            encrypt_obj(c, n, gn, &mut o);
        }
        offsets.insert(n, Entry::Off(out.len(), gn));
        write_indirect(&mut out, n, gn, &o);
    }
    if let (Some(n), Some((_, d))) = (enc_num, &opts.crypt) {
        offsets.insert(n, Entry::Off(out.len(), 0));
        write_indirect(&mut out, n, 0, &Obj::Dict(d.clone()));
        trailer.set("Encrypt", Obj::Ref(n, 0));
    }
    for chunk in packed.chunks(200) {
        max += 1;
        let stm = max;
        let mut head = Vec::new();
        let mut body = Vec::new();
        for (i, (n, b)) in chunk.iter().enumerate() {
            head.extend_from_slice(format!("{} {} ", n, body.len()).as_bytes());
            offsets.insert(*n, Entry::Comp(stm, i));
            body.extend_from_slice(b);
            body.push(b'\n');
        }
        let first = head.len();
        head.extend_from_slice(&body);
        let mut o = Obj::Stream(Stream {
            dict: Dict::new().with("Type", Obj::name("ObjStm")).with("N", chunk.len()).with("First", first).with("Filter", Obj::name("FlateDecode")),
            data: deflate(&head),
        });
        if let Some((c, _)) = &opts.crypt {
            encrypt_obj(c, stm, 0, &mut o);
        }
        offsets.insert(stm, Entry::Off(out.len(), 0));
        write_indirect(&mut out, stm, 0, &o);
    }
    if opts.compact {
        max += 1;
        let xn = max;
        offsets.insert(xn, Entry::Off(out.len(), 0));
        let at = out.len();
        let size = max + 1;
        write_xref_stream(&mut out, xn, &offsets, &trailer, size, None, &[(0, size)]);
        out.extend_from_slice(format!("startxref\n{at}\n%%EOF\n").as_bytes());
    } else {
        let at = out.len();
        let size = max + 1;
        write_xref_table(&mut out, &offsets, &[(0, size)]);
        trailer.set("Size", size);
        out.extend_from_slice(b"trailer\n");
        write_obj(&mut out, &Obj::Dict(trailer));
        out.extend_from_slice(format!("\nstartxref\n{at}\n%%EOF\n").as_bytes());
    }
    out
}

/// 원본 뒤에 고친 객체만 덧붙인다 (서명이 있는 문서를 지킬 때)
pub fn write_incremental(store: &Store, base: &PdfFile, trailer: &Dict, opts: &WriteOpts) -> Vec<u8> {
    let mut out = base.data.clone();
    if !out.ends_with(b"\n") {
        out.push(b'\n');
    }
    let prev = last_startxref(&base.data);
    let mut offsets: BTreeMap<u32, Entry> = BTreeMap::new();
    for (&n, o) in &store.changed {
        let gn = store.generation(n);
        let mut o = o.clone();
        if opts.compress {
            compress_stream(&mut o);
        }
        if let Some((c, _)) = &opts.crypt {
            encrypt_obj(c, n, gn, &mut o);
        }
        offsets.insert(n, Entry::Off(out.len(), gn));
        write_indirect(&mut out, n, gn, &o);
    }
    let max = offsets.keys().next_back().copied().unwrap_or(0).max(base.max_num());
    let mut trailer = trailer.clone();
    trailer.remove("XRefStm");
    trailer.remove("Prev");
    if let Some(p) = prev {
        trailer.set("Prev", p as i64);
    }
    // 원본이 교차 참조 스트림을 쓰면 이어 쓰기도 스트림으로
    let uses_stream = base.trailer.name("Type") == Some(b"XRef");
    let mut ranges: Vec<(u32, u32)> = Vec::new();
    for &n in offsets.keys() {
        match ranges.last_mut() {
            Some((s, c)) if *s + *c == n => *c += 1,
            _ => ranges.push((n, 1)),
        }
    }
    if uses_stream {
        let xn = max + 1;
        offsets.insert(xn, Entry::Off(out.len(), 0));
        match ranges.last_mut() {
            Some((s, c)) if *s + *c == xn => *c += 1,
            _ => ranges.push((xn, 1)),
        }
        let at = out.len();
        write_xref_stream(&mut out, xn, &offsets, &trailer, xn + 1, prev, &ranges);
        out.extend_from_slice(format!("startxref\n{at}\n%%EOF\n").as_bytes());
    } else {
        let at = out.len();
        write_xref_table(&mut out, &offsets, &ranges);
        trailer.set("Size", max + 1);
        out.extend_from_slice(b"trailer\n");
        write_obj(&mut out, &Obj::Dict(trailer));
        out.extend_from_slice(format!("\nstartxref\n{at}\n%%EOF\n").as_bytes());
    }
    out
}

fn last_startxref(data: &[u8]) -> Option<usize> {
    let tail = data.len().saturating_sub(2048);
    let at = super::parse::rfind(&data[tail..], b"startxref")? + tail;
    match super::parse::Lexer::new(data, at + 9).next() {
        super::parse::Tok::Int(v) => Some(v as usize),
        _ => None,
    }
}

#[derive(Clone, Copy)]
enum Entry {
    Off(usize, u16),
    Comp(u32, usize),
}

fn write_indirect(out: &mut Vec<u8>, n: u32, gn: u16, o: &Obj) {
    out.extend_from_slice(format!("{n} {gn} obj\n").as_bytes());
    write_obj(out, o);
    out.extend_from_slice(b"\nendobj\n");
}

fn write_xref_table(out: &mut Vec<u8>, offsets: &BTreeMap<u32, Entry>, ranges: &[(u32, u32)]) {
    out.extend_from_slice(b"xref\n");
    for &(start, count) in ranges {
        out.extend_from_slice(format!("{start} {count}\n").as_bytes());
        for n in start..start + count {
            match offsets.get(&n) {
                Some(Entry::Off(o, g)) => out.extend_from_slice(format!("{o:010} {g:05} n\r\n").as_bytes()),
                _ if n == 0 => out.extend_from_slice(b"0000000000 65535 f\r\n"),
                _ => out.extend_from_slice(b"0000000000 00001 f\r\n"),
            }
        }
    }
}

fn write_xref_stream(out: &mut Vec<u8>, xn: u32, offsets: &BTreeMap<u32, Entry>, trailer: &Dict, size: u32, prev: Option<usize>, ranges: &[(u32, u32)]) {
    let mut rows = Vec::new();
    for &(start, count) in ranges {
        for n in start..start + count {
            match offsets.get(&n) {
                Some(Entry::Off(o, g)) => {
                    rows.push(1u8);
                    rows.extend_from_slice(&(*o as u32).to_be_bytes());
                    rows.extend_from_slice(&g.to_be_bytes());
                }
                Some(Entry::Comp(s, i)) => {
                    rows.push(2u8);
                    rows.extend_from_slice(&s.to_be_bytes());
                    rows.extend_from_slice(&(*i as u16).to_be_bytes());
                }
                None => {
                    rows.push(0u8);
                    rows.extend_from_slice(&0u32.to_be_bytes());
                    rows.extend_from_slice(&(if n == 0 { 65535u16 } else { 1u16 }).to_be_bytes());
                }
            }
        }
    }
    let mut d = Dict::new();
    for (k, v) in &trailer.0 {
        if !matches!(k.as_slice(), b"Size" | b"Prev" | b"Type" | b"W" | b"Index" | b"Filter" | b"DecodeParms" | b"Length" | b"XRefStm") {
            d.0.push((k.clone(), v.clone()));
        }
    }
    d.set("Type", Obj::name("XRef"));
    d.set("Size", size);
    d.set("W", vec![Obj::Int(1), Obj::Int(4), Obj::Int(2)]);
    d.set("Index", Obj::Array(ranges.iter().flat_map(|&(s, c)| [Obj::from(s), Obj::from(c)]).collect()));
    if let Some(p) = prev {
        d.set("Prev", p as i64);
    }
    d.set("Filter", Obj::name("FlateDecode"));
    write_indirect(out, xn, 0, &Obj::Stream(Stream { dict: d, data: deflate(&rows) }));
}

fn compress_stream(o: &mut Obj) {
    if let Obj::Stream(s) = o {
        if s.dict.has("Filter") || s.data.len() < 64 || s.dict.name("Type") == Some(b"Metadata") || s.dict.has("ByteRange") {
            return;
        }
        let z = deflate(&s.data);
        if z.len() < s.data.len() {
            s.data = z;
            s.dict.set("Filter", Obj::name("FlateDecode"));
            s.dict.remove("DecodeParms");
        }
    }
}

fn encrypt_obj(c: &Crypt, n: u32, gn: u16, o: &mut Obj) {
    match o {
        Obj::Str(s) => *s = c.encrypt(n, gn, s, false),
        Obj::Array(a) => a.iter_mut().for_each(|x| encrypt_obj(c, n, gn, x)),
        Obj::Dict(d) => encrypt_dict(c, n, gn, d),
        Obj::Stream(s) => {
            encrypt_dict(c, n, gn, &mut s.dict);
            let skip = s.dict.name("Type") == Some(b"XRef") || (!c.encrypt_metadata && s.dict.name("Type") == Some(b"Metadata"));
            if !skip {
                s.data = c.encrypt(n, gn, &s.data, true);
            }
        }
        _ => {}
    }
}

fn encrypt_dict(c: &Crypt, n: u32, gn: u16, d: &mut Dict) {
    let is_sig = d.name("Type") == Some(b"Sig") || (d.has("ByteRange") && d.has("Contents"));
    for (k, v) in d.0.iter_mut() {
        if is_sig && k == b"Contents" {
            continue;
        }
        encrypt_obj(c, n, gn, v);
    }
}

pub fn collect_refs(o: &Obj, f: &mut dyn FnMut(u32)) {
    match o {
        Obj::Ref(n, _) => f(*n),
        Obj::Array(a) => a.iter().for_each(|x| collect_refs(x, f)),
        Obj::Dict(d) => d.0.iter().for_each(|(_, v)| collect_refs(v, f)),
        Obj::Stream(s) => s.dict.0.iter().for_each(|(_, v)| collect_refs(v, f)),
        _ => {}
    }
}

/// kill 번호 참조를 null 로, 없는 객체 참조도 null 로
fn scrub(o: &mut Obj, kill: &HashSet<u32>, store: &Store) {
    match o {
        Obj::Ref(n, _) if kill.contains(n) => *o = Obj::Null,
        Obj::Array(a) => a.iter_mut().for_each(|x| scrub(x, kill, store)),
        Obj::Dict(d) => {
            d.0.iter_mut().for_each(|(_, v)| scrub(v, kill, store));
            d.0.retain(|(_, v)| !matches!(v, Obj::Null));
        }
        Obj::Stream(s) => {
            s.dict.0.iter_mut().for_each(|(_, v)| scrub(v, kill, store));
            s.dict.0.retain(|(_, v)| !matches!(v, Obj::Null));
        }
        _ => {}
    }
}
