//! 그리기 연산 만들기: 색 · 선 · 도형 · 글자 (심은 글꼴) · 그림 XObject · 투명도

use super::font::FontBook;
use super::object::{fmt_real, Dict, Obj, Stream};
use super::write::Store;
use super::{ImageData, Rect, Rgb};
use base64::Engine;
use std::collections::BTreeMap;

#[derive(Default)]
pub struct Draw {
    pub ops: String,
    pub fonts: BTreeMap<String, Obj>,
    pub xobjects: BTreeMap<String, Obj>,
    pub gstates: BTreeMap<String, Obj>,
}

pub fn n(v: f64) -> String {
    fmt_real(super::object::round(v))
}

/// 타원 근사 상수
const K: f64 = 0.5522847498;

impl Draw {
    pub fn new() -> Self {
        Draw::default()
    }

    pub fn raw(&mut self, s: &str) {
        self.ops.push_str(s);
        self.ops.push('\n');
    }

    pub fn fill_color(&mut self, c: Rgb) {
        self.raw(&format!("{} {} {} rg", n(c[0]), n(c[1]), n(c[2])));
    }

    pub fn stroke_color(&mut self, c: Rgb) {
        self.raw(&format!("{} {} {} RG", n(c[0]), n(c[1]), n(c[2])));
    }

    pub fn line_width(&mut self, w: f64) {
        self.raw(&format!("{} w", n(w)));
    }

    /// 투명도 · 섞기 (ExtGState)
    pub fn alpha(&mut self, fill: f64, stroke: f64, multiply: bool) {
        if fill >= 1.0 && stroke >= 1.0 && !multiply {
            return;
        }
        let name = format!("ODgs{}x{}{}", (fill * 100.0).round(), (stroke * 100.0).round(), if multiply { "m" } else { "" });
        let mut d = Dict::new().with("Type", Obj::name("ExtGState")).with("ca", fill).with("CA", stroke);
        if multiply {
            d.set("BM", Obj::name("Multiply"));
        }
        self.gstates.insert(name.clone(), Obj::Dict(d));
        self.raw(&format!("/{name} gs"));
    }

    pub fn rect_path(&mut self, r: Rect) {
        self.raw(&format!("{} {} {} {} re", n(r[0].min(r[2])), n(r[1].min(r[3])), n((r[2] - r[0]).abs()), n((r[3] - r[1]).abs())));
    }

    pub fn ellipse_path(&mut self, r: Rect) {
        let (x0, y0, x1, y1) = (r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3]));
        let (cx, cy, rx, ry) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0, (x1 - x0) / 2.0, (y1 - y0) / 2.0);
        let (kx, ky) = (rx * K, ry * K);
        self.raw(&format!("{} {} m", n(cx + rx), n(cy)));
        self.raw(&format!("{} {} {} {} {} {} c", n(cx + rx), n(cy + ky), n(cx + kx), n(cy + ry), n(cx), n(cy + ry)));
        self.raw(&format!("{} {} {} {} {} {} c", n(cx - kx), n(cy + ry), n(cx - rx), n(cy + ky), n(cx - rx), n(cy)));
        self.raw(&format!("{} {} {} {} {} {} c", n(cx - rx), n(cy - ky), n(cx - kx), n(cy - ry), n(cx), n(cy - ry)));
        self.raw(&format!("{} {} {} {} {} {} c", n(cx + kx), n(cy - ry), n(cx + rx), n(cy - ky), n(cx + rx), n(cy)));
        self.raw("h");
    }

    pub fn poly_path(&mut self, pts: &[f64], close: bool) {
        for (i, p) in pts.chunks(2).filter(|c| c.len() == 2).enumerate() {
            self.raw(&format!("{} {} {}", n(p[0]), n(p[1]), if i == 0 { "m" } else { "l" }));
        }
        if close {
            self.raw("h");
        }
    }

    /// 부드러운 펜 선 (가운데 점을 잇는 2차 곡선)
    pub fn smooth_path(&mut self, pts: &[f64]) {
        let p: Vec<(f64, f64)> = pts.chunks(2).filter(|c| c.len() == 2).map(|c| (c[0], c[1])).collect();
        if p.is_empty() {
            return;
        }
        self.raw(&format!("{} {} m", n(p[0].0), n(p[0].1)));
        if p.len() == 1 {
            self.raw(&format!("{} {} l", n(p[0].0 + 0.01), n(p[0].1)));
            return;
        }
        if p.len() < 3 {
            self.raw(&format!("{} {} l", n(p[1].0), n(p[1].1)));
            return;
        }
        for i in 1..p.len() - 1 {
            let (mx, my) = ((p[i].0 + p[i + 1].0) / 2.0, (p[i].1 + p[i + 1].1) / 2.0);
            // 2차 → 3차 곡선
            let (sx, sy) = if i == 1 { p[0] } else { ((p[i - 1].0 + p[i].0) / 2.0, (p[i - 1].1 + p[i].1) / 2.0) };
            let c1 = (sx + 2.0 / 3.0 * (p[i].0 - sx), sy + 2.0 / 3.0 * (p[i].1 - sy));
            let c2 = (mx + 2.0 / 3.0 * (p[i].0 - mx), my + 2.0 / 3.0 * (p[i].1 - my));
            self.raw(&format!("{} {} {} {} {} {} c", n(c1.0), n(c1.1), n(c2.0), n(c2.1), n(mx), n(my)));
        }
        let last = p[p.len() - 1];
        self.raw(&format!("{} {} l", n(last.0), n(last.1)));
    }

    pub fn dash(&mut self, d: &Option<Vec<f64>>) {
        if let Some(d) = d {
            if !d.is_empty() {
                self.raw(&format!("[{}] 0 d", d.iter().map(|&x| n(x)).collect::<Vec<_>>().join(" ")));
            }
        }
    }

    /// 글자 한 줄 (기준선 x, y). 정렬은 x 를 기준으로 (0 왼쪽 · 1 가운데 · 2 오른쪽). 너비(pt)를 돌려준다.
    #[allow(clippy::too_many_arguments)]
    pub fn text_line(&mut self, store: &mut Store, book: &mut FontBook, family: &str, bold: bool, italic: bool, size: f64, x: f64, y: f64, align: u8, text: &str, color: Rgb) -> f64 {
        let runs = book.runs(store, family, bold, text);
        let width: f64 = runs.iter().map(|r| r.width).sum::<f64>() * size / 1000.0;
        let x0 = match align {
            1 => x - width / 2.0,
            2 => x - width,
            _ => x,
        };
        if runs.is_empty() {
            return 0.0;
        }
        self.raw("BT");
        self.fill_color(color);
        let fake_bold = runs.iter().any(|r| book.font(r.font).fake_bold);
        if fake_bold {
            self.stroke_color(color);
            self.raw(&format!("{} w 2 Tr", n(size * 0.03)));
        }
        if italic {
            self.raw(&format!("1 0 0.2 1 {} {} Tm", n(x0), n(y)));
        } else {
            self.raw(&format!("1 0 0 1 {} {} Tm", n(x0), n(y)));
        }
        for r in &runs {
            let name = book.res_name(r.font);
            self.fonts.insert(name.clone(), Obj::Ref(book.font(r.font).num, 0));
            self.raw(&format!("/{name} {} Tf <{}> Tj", n(size), r.hex));
        }
        self.raw("ET");
        width
    }

    /// 보이지 않는 글자 (Tr 3) 를 기준선 x, y 에서 너비 width 에 맞춰
    #[allow(clippy::too_many_arguments)]
    pub fn invisible_text(&mut self, store: &mut Store, book: &mut FontBook, family: &str, size: f64, x: f64, y: f64, width: Option<f64>, text: &str) {
        let runs = book.runs(store, family, false, text);
        if runs.is_empty() {
            return;
        }
        let natural: f64 = runs.iter().map(|r| r.width).sum::<f64>() * size / 1000.0;
        let tz = match width {
            Some(w) if natural > 0.0 && w > 0.0 => (w / natural * 100.0).clamp(10.0, 1000.0),
            _ => 100.0,
        };
        self.raw("BT 3 Tr");
        self.raw(&format!("{} Tz 1 0 0 1 {} {} Tm", n(tz), n(x), n(y)));
        for r in &runs {
            let name = book.res_name(r.font);
            self.fonts.insert(name.clone(), Obj::Ref(book.font(r.font).num, 0));
            self.raw(&format!("/{name} {} Tf <{}> Tj", n(size), r.hex));
        }
        self.raw("ET");
    }

    /// 그림을 사각형에 (XObject 하나 만들어 넣는다)
    pub fn image(&mut self, store: &mut Store, img: &ImageData, r: Rect) -> Option<()> {
        let xo = image_xobject(store, img)?;
        let name = format!("ODim{}", xo.as_ref().map(|x| x.0).unwrap_or(0));
        self.xobjects.insert(name.clone(), xo);
        self.raw("q");
        self.raw(&format!("{} 0 0 {} {} {} cm", n((r[2] - r[0]).abs()), n((r[3] - r[1]).abs()), n(r[0].min(r[2])), n(r[1].min(r[3]))));
        self.raw(&format!("/{name} Do"));
        self.raw("Q");
        Some(())
    }

    pub fn resources(&self) -> Dict {
        let mut d = Dict::new();
        let map = |m: &BTreeMap<String, Obj>| Dict(m.iter().map(|(k, v)| (k.as_bytes().to_vec(), v.clone())).collect());
        if !self.fonts.is_empty() {
            d.set("Font", map(&self.fonts));
        }
        if !self.xobjects.is_empty() {
            d.set("XObject", map(&self.xobjects));
        }
        if !self.gstates.is_empty() {
            d.set("ExtGState", map(&self.gstates));
        }
        d
    }

    /// 모양 스트림 (폼 XObject)
    pub fn form(&self, bbox: Rect, matrix: Option<[f64; 6]>) -> Stream {
        let mut d = Dict::new().with("Type", Obj::name("XObject")).with("Subtype", Obj::name("Form")).with("BBox", super::object::nums(&bbox)).with("Resources", self.resources());
        if let Some(m) = matrix {
            d.set("Matrix", super::object::nums(&m));
        }
        Stream { dict: d, data: self.ops.as_bytes().to_vec() }
    }
}

/// 그림 XObject (JPEG 는 그대로, RGBA 는 RGB + 알파 마스크)
pub fn image_xobject(store: &mut Store, img: &ImageData) -> Option<Obj> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(img.data.split(',').next_back().unwrap_or("")).ok()?;
    if img.format == "jpeg" {
        let comps = jpeg_components(&bytes).unwrap_or(3);
        let cs = match comps {
            1 => "DeviceGray",
            4 => "DeviceCMYK",
            _ => "DeviceRGB",
        };
        let mut d = Dict::new()
            .with("Type", Obj::name("XObject"))
            .with("Subtype", Obj::name("Image"))
            .with("Width", img.width)
            .with("Height", img.height)
            .with("ColorSpace", Obj::name(cs))
            .with("BitsPerComponent", 8)
            .with("Filter", Obj::name("DCTDecode"));
        if comps == 4 {
            // Adobe CMYK JPEG 은 뒤집혀 있다
            d.set("Decode", super::object::nums(&[1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 0.0]));
        }
        return Some(store.add(Stream { dict: d, data: bytes }));
    }
    let px = (img.width * img.height) as usize;
    if bytes.len() < px * 4 {
        return None;
    }
    let mut rgb = Vec::with_capacity(px * 3);
    let mut alpha = Vec::with_capacity(px);
    for p in bytes.chunks(4).take(px) {
        rgb.extend_from_slice(&p[..3]);
        alpha.push(p[3]);
    }
    let mut d = Dict::new()
        .with("Type", Obj::name("XObject"))
        .with("Subtype", Obj::name("Image"))
        .with("Width", img.width)
        .with("Height", img.height)
        .with("ColorSpace", Obj::name("DeviceRGB"))
        .with("BitsPerComponent", 8)
        .with("Filter", Obj::name("FlateDecode"));
    if alpha.iter().any(|&a| a != 255) {
        let mask = Dict::new()
            .with("Type", Obj::name("XObject"))
            .with("Subtype", Obj::name("Image"))
            .with("Width", img.width)
            .with("Height", img.height)
            .with("ColorSpace", Obj::name("DeviceGray"))
            .with("BitsPerComponent", 8)
            .with("Filter", Obj::name("FlateDecode"));
        let m = store.add(Stream { dict: mask, data: super::filters::deflate(&alpha) });
        d.set("SMask", m);
    }
    Some(store.add(Stream { dict: d, data: super::filters::deflate(&rgb) }))
}

fn jpeg_components(b: &[u8]) -> Option<u8> {
    let mut i = 2;
    while i + 9 < b.len() {
        if b[i] != 0xFF {
            i += 1;
            continue;
        }
        let m = b[i + 1];
        if matches!(m, 0xC0..=0xCF) && !matches!(m, 0xC4 | 0xC8 | 0xCC) {
            return b.get(i + 9).copied();
        }
        let len = u16::from_be_bytes([b[i + 2], b[i + 3]]) as usize;
        i += 2 + len;
    }
    None
}

/// 지금 시각 (PDF 날짜 문자열, UTC)
pub fn pdf_date() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    // 날짜 (Howard Hinnant 의 civil_from_days)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("D:{y:04}{m:02}{d:02}{:02}{:02}{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}
