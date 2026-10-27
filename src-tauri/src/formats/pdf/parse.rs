//! PDF 어휘 · 구문 분석 (ISO 32000-1 7.2 · 7.3)

use super::object::{Dict, Obj, Stream};

pub fn is_white(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\r' | b'\n' | 0x0C | 0)
}

pub fn is_delim(c: u8) -> bool {
    matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

pub struct Lexer<'a> {
    pub buf: &'a [u8],
    pub pos: usize,
}

/// 낱말 하나
#[derive(Debug, Clone, PartialEq)]
pub enum Tok {
    Int(i64),
    Real(f64),
    Str(Vec<u8>),
    Name(Vec<u8>),
    ArrOpen,
    ArrClose,
    DictOpen,
    DictClose,
    /// true · false · null · obj · R · 연산자 등
    Word(Vec<u8>),
    Eof,
}

impl<'a> Lexer<'a> {
    pub fn new(buf: &'a [u8], pos: usize) -> Self {
        Lexer { buf, pos }
    }

    pub fn skip_ws(&mut self) {
        while self.pos < self.buf.len() {
            let c = self.buf[self.pos];
            if is_white(c) {
                self.pos += 1;
            } else if c == b'%' {
                while self.pos < self.buf.len() && !matches!(self.buf[self.pos], b'\r' | b'\n') {
                    self.pos += 1;
                }
            } else {
                break;
            }
        }
    }

    pub fn next(&mut self) -> Tok {
        self.skip_ws();
        let Some(&c) = self.buf.get(self.pos) else { return Tok::Eof };
        match c {
            b'[' => {
                self.pos += 1;
                Tok::ArrOpen
            }
            b']' => {
                self.pos += 1;
                Tok::ArrClose
            }
            b'{' | b'}' => {
                self.pos += 1;
                Tok::Word(vec![c])
            }
            b'<' if self.buf.get(self.pos + 1) == Some(&b'<') => {
                self.pos += 2;
                Tok::DictOpen
            }
            b'>' if self.buf.get(self.pos + 1) == Some(&b'>') => {
                self.pos += 2;
                Tok::DictClose
            }
            b'<' => Tok::Str(self.hex_string()),
            b'(' => Tok::Str(self.literal_string()),
            b'/' => Tok::Name(self.name()),
            b'>' | b')' => {
                self.pos += 1;
                self.next()
            }
            _ => {
                let start = self.pos;
                while self.pos < self.buf.len() && !is_white(self.buf[self.pos]) && !is_delim(self.buf[self.pos]) {
                    self.pos += 1;
                }
                let word = &self.buf[start..self.pos];
                if word.is_empty() {
                    self.pos += 1;
                    return self.next();
                }
                number(word).unwrap_or_else(|| Tok::Word(word.to_vec()))
            }
        }
    }

    fn name(&mut self) -> Vec<u8> {
        self.pos += 1;
        let mut out = Vec::new();
        while self.pos < self.buf.len() {
            let c = self.buf[self.pos];
            if is_white(c) || is_delim(c) {
                break;
            }
            if c == b'#' {
                if let (Some(h), Some(l)) = (self.buf.get(self.pos + 1).and_then(|&x| hex(x)), self.buf.get(self.pos + 2).and_then(|&x| hex(x))) {
                    out.push(h << 4 | l);
                    self.pos += 3;
                    continue;
                }
            }
            out.push(c);
            self.pos += 1;
        }
        out
    }

    fn hex_string(&mut self) -> Vec<u8> {
        self.pos += 1;
        let mut out = Vec::new();
        let mut hi: Option<u8> = None;
        while self.pos < self.buf.len() {
            let c = self.buf[self.pos];
            self.pos += 1;
            if c == b'>' {
                break;
            }
            if let Some(v) = hex(c) {
                match hi.take() {
                    Some(h) => out.push(h << 4 | v),
                    None => hi = Some(v),
                }
            }
        }
        if let Some(h) = hi {
            out.push(h << 4);
        }
        out
    }

    fn literal_string(&mut self) -> Vec<u8> {
        self.pos += 1;
        let mut out = Vec::new();
        let mut depth = 1;
        while self.pos < self.buf.len() {
            let c = self.buf[self.pos];
            self.pos += 1;
            match c {
                b'(' => {
                    depth += 1;
                    out.push(c);
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                    out.push(c);
                }
                b'\\' => {
                    let Some(&e) = self.buf.get(self.pos) else { break };
                    self.pos += 1;
                    match e {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'\r' => {
                            if self.buf.get(self.pos) == Some(&b'\n') {
                                self.pos += 1;
                            }
                        }
                        b'\n' => {}
                        b'0'..=b'7' => {
                            let mut v = (e - b'0') as u32;
                            for _ in 0..2 {
                                match self.buf.get(self.pos) {
                                    Some(&d @ b'0'..=b'7') => {
                                        v = v * 8 + (d - b'0') as u32;
                                        self.pos += 1;
                                    }
                                    _ => break,
                                }
                            }
                            out.push(v as u8);
                        }
                        _ => out.push(e),
                    }
                }
                b'\r' => {
                    // 줄 끝은 \n 하나로
                    if self.buf.get(self.pos) == Some(&b'\n') {
                        self.pos += 1;
                    }
                    out.push(b'\n');
                }
                _ => out.push(c),
            }
        }
        out
    }

    /// 객체 하나 (간접 참조 `n g R` 포함)
    pub fn object(&mut self) -> Option<Obj> {
        let t = self.next();
        self.object_from(t, 0)
    }

    fn object_from(&mut self, t: Tok, depth: usize) -> Option<Obj> {
        if depth > 200 {
            return None;
        }
        Some(match t {
            Tok::Int(v) => {
                // n g R ?
                let save = self.pos;
                if v >= 0 {
                    if let Tok::Int(g) = self.next() {
                        if g >= 0 && self.next() == Tok::Word(b"R".to_vec()) {
                            return Some(Obj::Ref(v as u32, g as u16));
                        }
                    }
                }
                self.pos = save;
                Obj::Int(v)
            }
            Tok::Real(v) => Obj::Real(v),
            Tok::Str(s) => Obj::Str(s),
            Tok::Name(n) => Obj::Name(n),
            Tok::ArrOpen => {
                let mut items = Vec::new();
                loop {
                    let t = self.next();
                    match t {
                        Tok::ArrClose | Tok::Eof => break,
                        Tok::DictClose => continue,
                        _ => {
                            if let Some(o) = self.object_from(t, depth + 1) {
                                items.push(o);
                            }
                        }
                    }
                }
                Obj::Array(items)
            }
            Tok::DictOpen => Obj::Dict(self.dict_body(depth)?),
            Tok::Word(w) => match w.as_slice() {
                b"true" => Obj::Bool(true),
                b"false" => Obj::Bool(false),
                b"null" => Obj::Null,
                _ => return None,
            },
            Tok::ArrClose | Tok::DictClose | Tok::Eof => return None,
        })
    }

    fn dict_body(&mut self, depth: usize) -> Option<Dict> {
        let mut d = Dict::new();
        loop {
            match self.next() {
                Tok::DictClose | Tok::Eof => break,
                Tok::Name(k) => {
                    let t = self.next();
                    if matches!(t, Tok::DictClose) {
                        break;
                    }
                    let v = self.object_from(t, depth + 1).unwrap_or(Obj::Null);
                    if !matches!(v, Obj::Null) {
                        // 같은 키는 처음 것
                        if !d.0.iter().any(|(x, _)| *x == k) {
                            d.0.push((k, v));
                        }
                    }
                }
                Tok::Word(w) if w == b"endobj" || w == b"stream" => {
                    // 닫히지 않은 사전
                    break;
                }
                _ => {}
            }
        }
        Some(d)
    }
}

pub fn hex(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

fn number(w: &[u8]) -> Option<Tok> {
    let s = std::str::from_utf8(w).ok()?;
    let first = *w.first()?;
    if !(first.is_ascii_digit() || matches!(first, b'+' | b'-' | b'.')) {
        return None;
    }
    if let Ok(v) = s.parse::<i64>() {
        return Some(Tok::Int(v));
    }
    // 1.2.3 · --5 같은 깨진 수도 앞부분만
    let mut clean = String::new();
    let mut dot = false;
    for (i, ch) in s.chars().enumerate() {
        match ch {
            '-' | '+' if i == 0 => clean.push(ch),
            '-' | '+' => {}
            '.' if !dot => {
                dot = true;
                clean.push('.');
            }
            '0'..='9' => clean.push(ch),
            _ => break,
        }
    }
    if clean.is_empty() || clean == "-" || clean == "+" || clean == "." {
        return if s.chars().all(|c| matches!(c, '-' | '+' | '.' | '0'..='9')) { Some(Tok::Real(0.0)) } else { None };
    }
    if dot {
        clean.parse::<f64>().ok().map(Tok::Real)
    } else {
        clean.parse::<i64>().ok().map(Tok::Int)
    }
}

/// 간접 객체 머리 `n g obj` 를 읽고 (번호, 세대, 본문 시작) 을 돌려준다
pub fn object_header(buf: &[u8], pos: usize) -> Option<(u32, u16, usize)> {
    let mut lx = Lexer::new(buf, pos);
    let Tok::Int(n) = lx.next() else { return None };
    let Tok::Int(g) = lx.next() else { return None };
    if lx.next() != Tok::Word(b"obj".to_vec()) {
        return None;
    }
    Some((n as u32, g as u16, lx.pos))
}

/// 간접 객체 본문. 스트림이면 길이를 length(참조일 수 있음) 로 알아낸다.
pub fn indirect_body(buf: &[u8], pos: usize, length: &dyn Fn(&Obj) -> Option<usize>) -> Option<Obj> {
    let mut lx = Lexer::new(buf, pos);
    let obj = lx.object()?;
    let Obj::Dict(dict) = obj else { return Some(obj) };
    if lx.next() != Tok::Word(b"stream".to_vec()) {
        return Some(Obj::Dict(dict));
    }
    // stream 다음 줄 끝 (CRLF 또는 LF, 드물게 CR)
    let mut start = lx.pos;
    if buf.get(start) == Some(&b'\r') {
        start += 1;
    }
    if buf.get(start) == Some(&b'\n') {
        start += 1;
    }
    let declared = dict.get("Length").and_then(length);
    let end = match declared {
        Some(len) if start + len <= buf.len() && ends_well(buf, start + len) => start + len,
        _ => find_endstream(buf, start)?,
    };
    Some(Obj::Stream(Stream { dict, data: buf[start..end].to_vec() }))
}

fn ends_well(buf: &[u8], at: usize) -> bool {
    let mut p = at;
    while p < buf.len() && is_white(buf[p]) && p < at + 4 {
        p += 1;
    }
    buf[p..].starts_with(b"endstream")
}

fn find_endstream(buf: &[u8], start: usize) -> Option<usize> {
    let at = find(&buf[start..], b"endstream")? + start;
    let mut end = at;
    if end > start && buf[end - 1] == b'\n' {
        end -= 1;
    }
    if end > start && buf[end - 1] == b'\r' {
        end -= 1;
    }
    Some(end)
}

pub fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

pub fn rfind(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).rposition(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_objects() {
        let src = b"<</Type/Page/Kids[1 0 R 2 0 R]/N -3.5/S(a\\(b\\)\\101)/H<414>/E 12/Na/A#20B>>";
        let o = Lexer::new(src, 0).object().unwrap();
        let d = o.as_dict().unwrap();
        assert_eq!(d.name("Type"), Some(&b"Page"[..]));
        assert_eq!(d.get("Kids").unwrap().as_array().unwrap()[1], Obj::Ref(2, 0));
        assert_eq!(d.get("N"), Some(&Obj::Real(-3.5)));
        assert_eq!(d.get("S").unwrap().as_str(), Some(&b"a(b)A"[..]));
        assert_eq!(d.get("H").unwrap().as_str(), Some(&b"A@"[..]));
        assert_eq!(d.get("E"), Some(&Obj::Int(12)));
        assert_eq!(d.name("Na"), Some(&b"A B"[..]));
    }

    #[test]
    fn reads_stream_with_wrong_length() {
        let src = b"5 0 obj <</Length 3>>\r\nstream\r\nhello world\r\nendstream endobj";
        let (n, g, at) = object_header(src, 0).unwrap();
        assert_eq!((n, g), (5, 0));
        let o = indirect_body(src, at, &|l| l.as_int().map(|v| v as usize)).unwrap();
        let Obj::Stream(s) = o else { panic!() };
        assert_eq!(s.data, b"hello world");
    }
}
