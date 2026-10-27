//! 스트림 필터 풀기 · 감싸기 (ISO 32000-1 7.4)

use super::object::{Dict, Obj};
use std::io::{Read, Write};

/// 스트림 바이트를 필터대로 푼다. 그림 필터(DCT · JPX · JBIG2 · CCITT)를 만나면 거기서 멈추고 None.
pub fn decode(dict: &Dict, data: &[u8]) -> Option<Vec<u8>> {
    let filters: Vec<Vec<u8>> = match dict.get("Filter").or_else(|| dict.get("F")) {
        Some(Obj::Name(n)) => vec![n.clone()],
        Some(Obj::Array(a)) => a.iter().filter_map(|x| x.as_name().map(|n| n.to_vec())).collect(),
        _ => vec![],
    };
    let parms: Vec<Option<&Dict>> = match dict.get("DecodeParms").or_else(|| dict.get("DP")) {
        Some(Obj::Dict(d)) => vec![Some(d)],
        Some(Obj::Array(a)) => a.iter().map(|x| x.as_dict()).collect(),
        _ => vec![],
    };
    let mut buf = data.to_vec();
    for (i, f) in filters.iter().enumerate() {
        let parm = parms.get(i).copied().flatten();
        buf = match f.as_slice() {
            b"FlateDecode" | b"Fl" => predict(inflate(&buf), parm)?,
            b"LZWDecode" | b"LZW" => {
                let early = parm.and_then(|p| p.get("EarlyChange")).and_then(Obj::as_int).unwrap_or(1) != 0;
                predict(lzw(&buf, early), parm)?
            }
            b"ASCIIHexDecode" | b"AHx" => ascii_hex(&buf),
            b"ASCII85Decode" | b"A85" => ascii85(&buf),
            b"RunLengthDecode" | b"RL" => run_length(&buf),
            b"Crypt" => buf,
            _ => return None,
        };
    }
    Some(buf)
}

pub fn inflate(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut z = flate2::read::ZlibDecoder::new(data);
    if z.read_to_end(&mut out).is_ok() {
        return out;
    }
    // 깨진 끝 · zlib 머리가 없는 경우: 읽은 데까지
    let mut out2 = Vec::new();
    let mut z = flate2::read::ZlibDecoder::new(data);
    let mut chunk = [0u8; 8192];
    loop {
        match z.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => out2.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    if out2.is_empty() {
        let mut d = flate2::read::DeflateDecoder::new(data);
        let _ = d.read_to_end(&mut out2);
    }
    out2
}

pub fn deflate(data: &[u8]) -> Vec<u8> {
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    let _ = z.write_all(data);
    z.finish().unwrap_or_default()
}

fn predict(data: Vec<u8>, parm: Option<&Dict>) -> Option<Vec<u8>> {
    let Some(p) = parm else { return Some(data) };
    let predictor = p.get("Predictor").and_then(Obj::as_int).unwrap_or(1);
    if predictor < 2 {
        return Some(data);
    }
    let colors = p.get("Colors").and_then(Obj::as_int).unwrap_or(1).max(1) as usize;
    let bpc = p.get("BitsPerComponent").and_then(Obj::as_int).unwrap_or(8).max(1) as usize;
    let columns = p.get("Columns").and_then(Obj::as_int).unwrap_or(1).max(1) as usize;
    let bpp = (colors * bpc).div_ceil(8);
    let row = (colors * bpc * columns).div_ceil(8);
    if predictor == 2 {
        // TIFF 예측 (8비트만)
        let mut out = data;
        if bpc == 8 {
            for r in out.chunks_mut(row) {
                for i in bpp..r.len() {
                    r[i] = r[i].wrapping_add(r[i - bpp]);
                }
            }
        }
        return Some(out);
    }
    // PNG 예측: 줄마다 앞에 종류 바이트
    let mut out = Vec::with_capacity(data.len());
    let mut prev = vec![0u8; row];
    for chunk in data.chunks(row + 1) {
        if chunk.len() < 2 {
            break;
        }
        let kind = chunk[0];
        let mut cur = chunk[1..].to_vec();
        cur.resize(row, 0);
        for i in 0..row {
            let a = if i >= bpp { cur[i - bpp] } else { 0 };
            let b = prev[i];
            let c = if i >= bpp { prev[i - bpp] } else { 0 };
            cur[i] = match kind {
                1 => cur[i].wrapping_add(a),
                2 => cur[i].wrapping_add(b),
                3 => cur[i].wrapping_add(((a as u16 + b as u16) / 2) as u8),
                4 => cur[i].wrapping_add(paeth(a, b, c)),
                _ => cur[i],
            };
        }
        out.extend_from_slice(&cur);
        prev = cur;
    }
    Some(out)
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i16 + b as i16 - c as i16;
    let (pa, pb, pc) = ((p - a as i16).abs(), (p - b as i16).abs(), (p - c as i16).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

fn ascii_hex(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut hi = None;
    for &c in data {
        if c == b'>' {
            break;
        }
        if let Some(v) = super::parse::hex(c) {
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

fn ascii85(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut group = [0u8; 5];
    let mut n = 0;
    let mut i = 0;
    if data.starts_with(b"<~") {
        i = 2;
    }
    while i < data.len() {
        let c = data[i];
        i += 1;
        if c == b'~' {
            break;
        }
        if super::parse::is_white(c) {
            continue;
        }
        if c == b'z' && n == 0 {
            out.extend_from_slice(&[0, 0, 0, 0]);
            continue;
        }
        if !(b'!'..=b'u').contains(&c) {
            continue;
        }
        group[n] = c - b'!';
        n += 1;
        if n == 5 {
            let v = group.iter().fold(0u64, |acc, &d| acc * 85 + d as u64) as u32;
            out.extend_from_slice(&v.to_be_bytes());
            n = 0;
        }
    }
    if n > 1 {
        for g in group.iter_mut().skip(n) {
            *g = 84;
        }
        let v = group.iter().fold(0u64, |acc, &d| acc * 85 + d as u64) as u32;
        out.extend_from_slice(&v.to_be_bytes()[..n - 1]);
    }
    out
}

fn run_length(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < data.len() {
        let len = data[i];
        i += 1;
        if len == 128 {
            break;
        }
        if len < 128 {
            let n = len as usize + 1;
            out.extend_from_slice(&data[i..(i + n).min(data.len())]);
            i += n;
        } else if i < data.len() {
            out.extend(std::iter::repeat_n(data[i], 257 - len as usize));
            i += 1;
        }
    }
    out
}

fn lzw(data: &[u8], early: bool) -> Vec<u8> {
    let mut out = Vec::new();
    let mut table: Vec<Vec<u8>> = (0..256).map(|i| vec![i as u8]).collect();
    table.push(vec![]);
    table.push(vec![]);
    let mut width = 9;
    let mut bitbuf: u32 = 0;
    let mut bits = 0;
    let mut prev: Option<Vec<u8>> = None;
    let mut i = 0;
    loop {
        while bits < width {
            if i >= data.len() {
                return out;
            }
            bitbuf = (bitbuf << 8) | data[i] as u32;
            bits += 8;
            i += 1;
        }
        let code = ((bitbuf >> (bits - width)) & ((1 << width) - 1)) as usize;
        bits -= width;
        if code == 256 {
            table.truncate(258);
            width = 9;
            prev = None;
            continue;
        }
        if code == 257 {
            break;
        }
        let entry = if code < table.len() {
            table[code].clone()
        } else if let Some(p) = &prev {
            let mut e = p.clone();
            e.push(p[0]);
            e
        } else {
            break;
        };
        out.extend_from_slice(&entry);
        if let Some(p) = prev {
            let mut e = p;
            e.push(entry[0]);
            table.push(e);
        }
        let limit = table.len() + if early { 1 } else { 0 };
        if limit >= (1 << width) && width < 12 {
            width += 1;
        }
        prev = Some(entry);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_flate_and_ascii() {
        let d = deflate(b"hello hello hello");
        assert_eq!(inflate(&d), b"hello hello hello");
        assert_eq!(ascii_hex(b"48 65 6C6C6F>"), b"Hello");
        assert_eq!(ascii85(b"<~87cURD]i,\"Ebo80~>"), b"Hello World!");
        assert_eq!(run_length(&[2, b'a', b'b', b'c', 254, b'x', 128]), b"abcxxx");
    }

    #[test]
    fn png_up_predictor() {
        let rows = [2u8, 1, 1, 2, 1, 1];
        let parm = Dict::new().with("Predictor", 12).with("Columns", 2);
        assert_eq!(predict(rows.to_vec(), Some(&parm)).unwrap(), vec![1, 1, 2, 2]);
    }
}
