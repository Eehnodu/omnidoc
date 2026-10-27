//! PDF 객체 모델과 쓰기 (ISO 32000-1 7.3)

use std::fmt::Write as _;

#[derive(Clone, Debug, PartialEq)]
pub enum Obj {
    Null,
    Bool(bool),
    Int(i64),
    Real(f64),
    /// 문자열 (리터럴 · 16진 모두 바이트로)
    Str(Vec<u8>),
    /// 이름 (앞의 / 와 #xx 를 푼 바이트)
    Name(Vec<u8>),
    Array(Vec<Obj>),
    Dict(Dict),
    Stream(Stream),
    Ref(u32, u16),
}

/// 순서를 지키는 사전
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dict(pub Vec<(Vec<u8>, Obj)>);

/// 스트림: 사전 + 파일에 적힌 (필터로 감싼) 바이트
#[derive(Clone, Debug, PartialEq)]
pub struct Stream {
    pub dict: Dict,
    pub data: Vec<u8>,
}

impl Dict {
    pub fn new() -> Self {
        Dict(Vec::new())
    }
    pub fn get(&self, key: &str) -> Option<&Obj> {
        self.0.iter().find(|(k, _)| k == key.as_bytes()).map(|(_, v)| v)
    }
    pub fn get_mut(&mut self, key: &str) -> Option<&mut Obj> {
        self.0.iter_mut().find(|(k, _)| k == key.as_bytes()).map(|(_, v)| v)
    }
    pub fn has(&self, key: &str) -> bool {
        self.get(key).is_some()
    }
    pub fn set(&mut self, key: &str, value: impl Into<Obj>) {
        let value = value.into();
        if let Some(slot) = self.get_mut(key) {
            *slot = value;
        } else {
            self.0.push((key.as_bytes().to_vec(), value));
        }
    }
    pub fn remove(&mut self, key: &str) -> Option<Obj> {
        let i = self.0.iter().position(|(k, _)| k == key.as_bytes())?;
        Some(self.0.remove(i).1)
    }
    pub fn name(&self, key: &str) -> Option<&[u8]> {
        self.get(key).and_then(Obj::as_name)
    }
    pub fn with(mut self, key: &str, value: impl Into<Obj>) -> Self {
        self.set(key, value);
        self
    }
}

impl Obj {
    pub fn name(s: &str) -> Obj {
        Obj::Name(s.as_bytes().to_vec())
    }
    pub fn str(s: &str) -> Obj {
        Obj::Str(s.as_bytes().to_vec())
    }
    /// 글자를 PDF 문자열로 (ASCII 밖이 있으면 UTF-16BE + BOM)
    pub fn text(s: &str) -> Obj {
        Obj::Str(encode_text(s))
    }
    pub fn as_int(&self) -> Option<i64> {
        match self {
            Obj::Int(v) => Some(*v),
            Obj::Real(v) => Some(*v as i64),
            _ => None,
        }
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Obj::Int(v) => Some(*v as f64),
            Obj::Real(v) => Some(*v),
            _ => None,
        }
    }
    pub fn as_name(&self) -> Option<&[u8]> {
        match self {
            Obj::Name(n) => Some(n),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&[u8]> {
        match self {
            Obj::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_array(&self) -> Option<&Vec<Obj>> {
        match self {
            Obj::Array(a) => Some(a),
            _ => None,
        }
    }
    pub fn as_dict(&self) -> Option<&Dict> {
        match self {
            Obj::Dict(d) => Some(d),
            Obj::Stream(s) => Some(&s.dict),
            _ => None,
        }
    }
    pub fn as_dict_mut(&mut self) -> Option<&mut Dict> {
        match self {
            Obj::Dict(d) => Some(d),
            Obj::Stream(s) => Some(&mut s.dict),
            _ => None,
        }
    }
    pub fn as_ref(&self) -> Option<(u32, u16)> {
        match self {
            Obj::Ref(n, g) => Some((*n, *g)),
            _ => None,
        }
    }
    /// 숫자 배열 → f64 (사각형 · 행렬)
    pub fn as_numbers(&self) -> Option<Vec<f64>> {
        self.as_array()?.iter().map(Obj::as_f64).collect()
    }
}

impl From<i64> for Obj {
    fn from(v: i64) -> Self {
        Obj::Int(v)
    }
}
impl From<i32> for Obj {
    fn from(v: i32) -> Self {
        Obj::Int(v as i64)
    }
}
impl From<u32> for Obj {
    fn from(v: u32) -> Self {
        Obj::Int(v as i64)
    }
}
impl From<usize> for Obj {
    fn from(v: usize) -> Self {
        Obj::Int(v as i64)
    }
}
impl From<f64> for Obj {
    fn from(v: f64) -> Self {
        if v.fract() == 0.0 && v.abs() < 1e15 {
            Obj::Int(v as i64)
        } else {
            Obj::Real(v)
        }
    }
}
impl From<bool> for Obj {
    fn from(v: bool) -> Self {
        Obj::Bool(v)
    }
}
impl From<Dict> for Obj {
    fn from(v: Dict) -> Self {
        Obj::Dict(v)
    }
}
impl From<Vec<Obj>> for Obj {
    fn from(v: Vec<Obj>) -> Self {
        Obj::Array(v)
    }
}
impl From<Stream> for Obj {
    fn from(v: Stream) -> Self {
        Obj::Stream(v)
    }
}

/// 숫자 배열
pub fn nums(v: &[f64]) -> Obj {
    Obj::Array(v.iter().map(|&x| Obj::from(round(x))).collect())
}

/// 쓸 때 소수 자리를 줄인다
pub fn round(v: f64) -> f64 {
    (v * 10000.0).round() / 10000.0
}

/// PDF 글자 문자열 (PDFDocEncoding 으로 되면 그대로, 아니면 UTF-16BE)
pub fn encode_text(s: &str) -> Vec<u8> {
    if s.chars().all(|c| (c as u32) < 0x80) {
        return s.as_bytes().to_vec();
    }
    let mut out = vec![0xFE, 0xFF];
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_be_bytes());
    }
    out
}

/// PDF 글자 문자열 → String (UTF-16BE · UTF-8 BOM · PDFDocEncoding)
pub fn decode_text(b: &[u8]) -> String {
    if b.len() >= 2 && b[0] == 0xFE && b[1] == 0xFF {
        let units: Vec<u16> = b[2..].chunks(2).filter(|c| c.len() == 2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&units);
    }
    if b.len() >= 3 && b[..3] == [0xEF, 0xBB, 0xBF] {
        return String::from_utf8_lossy(&b[3..]).into_owned();
    }
    b.iter().map(|&c| pdfdoc_char(c)).collect()
}

fn pdfdoc_char(c: u8) -> char {
    const HIGH: [u16; 32] = [
        0x2022, 0x2020, 0x2021, 0x2026, 0x2014, 0x2013, 0x0192, 0x2044, 0x2039, 0x203A, 0x2212, 0x2030, 0x201E, 0x201C, 0x201D, 0x2018, 0x2019, 0x201A, 0x2122, 0xFB01, 0xFB02, 0x0141, 0x0152, 0x0160, 0x0178, 0x017D, 0x0131, 0x0142, 0x0153, 0x0161, 0x017E, 0xFFFD,
    ];
    match c {
        0x80..=0x9F => char::from_u32(HIGH[(c - 0x80) as usize] as u32).unwrap_or('\u{FFFD}'),
        0xA0 => '\u{20AC}',
        _ => c as char,
    }
}

/// 객체 → 바이트
pub fn write_obj(out: &mut Vec<u8>, obj: &Obj) {
    match obj {
        Obj::Null => out.extend_from_slice(b"null"),
        Obj::Bool(b) => out.extend_from_slice(if *b { b"true" } else { b"false" }),
        Obj::Int(v) => out.extend_from_slice(v.to_string().as_bytes()),
        Obj::Real(v) => out.extend_from_slice(fmt_real(*v).as_bytes()),
        Obj::Str(s) => write_string(out, s),
        Obj::Name(n) => write_name(out, n),
        Obj::Array(a) => {
            out.push(b'[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                write_obj(out, x);
            }
            out.push(b']');
        }
        Obj::Dict(d) => write_dict(out, d),
        Obj::Stream(s) => {
            let mut d = s.dict.clone();
            d.set("Length", s.data.len());
            write_dict(out, &d);
            out.extend_from_slice(b"\nstream\n");
            out.extend_from_slice(&s.data);
            out.extend_from_slice(b"\nendstream");
        }
        Obj::Ref(n, g) => {
            let _ = write!(Wrap(out), "{n} {g} R");
        }
    }
}

struct Wrap<'a>(&'a mut Vec<u8>);
impl std::fmt::Write for Wrap<'_> {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        self.0.extend_from_slice(s.as_bytes());
        Ok(())
    }
}

pub fn write_dict(out: &mut Vec<u8>, d: &Dict) {
    out.extend_from_slice(b"<<");
    for (k, v) in &d.0 {
        write_name(out, k);
        if !matches!(v, Obj::Name(_) | Obj::Array(_) | Obj::Dict(_) | Obj::Str(_)) {
            out.push(b' ');
        }
        write_obj(out, v);
    }
    out.extend_from_slice(b">>");
}

pub fn fmt_real(v: f64) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    if v.fract() == 0.0 && v.abs() < 1e15 {
        return format!("{}", v as i64);
    }
    let mut s = format!("{:.5}", v);
    while s.ends_with('0') {
        s.pop();
    }
    if s.ends_with('.') {
        s.pop();
    }
    if s == "-0" {
        s = "0".into();
    }
    s
}

fn write_name(out: &mut Vec<u8>, n: &[u8]) {
    out.push(b'/');
    for &c in n {
        if c <= b' ' || c >= 0x7F || b"#()<>[]{}/%".contains(&c) {
            let _ = write!(Wrap(out), "#{c:02X}");
        } else {
            out.push(c);
        }
    }
}

fn write_string(out: &mut Vec<u8>, s: &[u8]) {
    // 글자가 대부분이면 리터럴, 아니면 16진
    let binary = s.iter().filter(|&&c| c < 0x20 && !matches!(c, b'\n' | b'\r' | b'\t') || c >= 0x80).count();
    if binary * 4 > s.len() {
        out.push(b'<');
        for &c in s {
            let _ = write!(Wrap(out), "{c:02X}");
        }
        out.push(b'>');
        return;
    }
    out.push(b'(');
    for &c in s {
        match c {
            b'(' | b')' | b'\\' => {
                out.push(b'\\');
                out.push(c);
            }
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\n' => out.extend_from_slice(b"\\n"),
            _ => out.push(c),
        }
    }
    out.push(b')');
}
