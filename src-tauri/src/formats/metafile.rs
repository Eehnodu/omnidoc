//! 윈도우 메타파일(EMF · WMF) → SVG.
//!
//! 브라우저는 EMF · WMF를 그리지 못하므로, 그림 기록(선 · 다각형 · 사각형 · 타원 · 베지어 · 경로 · 글자 ·
//! 비트맵)을 읽어 SVG로 옮긴다. 좌표는 창(window) · 뷰포트 · 세계 변환을 적용해 장치 좌표로 바꾼다.
//! EMF+ 기록(GDI 주석)은 보통 같은 내용의 GDI 기록이 함께 있으므로 건너뛴다.

use base64::Engine;
use std::fmt::Write as _;

/// 그림 바이트가 EMF · WMF면 SVG 글로 바꾼다 (아니면 None)
pub(crate) fn to_svg(bytes: &[u8]) -> Option<String> {
    if bytes.len() >= 44 && u32_at(bytes, 0) == 1 && &bytes[40..44] == b" EMF" {
        return emf(bytes);
    }
    if bytes.len() >= 22 && u32_at(bytes, 0) == 0x9AC6_CDD7 {
        return wmf(bytes, true);
    }
    if bytes.len() >= 18 && (u16_at(bytes, 0) == 1 || u16_at(bytes, 0) == 2) && u16_at(bytes, 2) == 9 {
        return wmf(bytes, false);
    }
    None
}

/// SVG data URL (화면 · 모델의 그림 값으로 쓴다)
pub(crate) fn to_svg_url(bytes: &[u8]) -> Option<String> {
    let svg = to_svg(bytes)?;
    Some(format!("data:image/svg+xml;base64,{}", base64::engine::general_purpose::STANDARD.encode(svg)))
}

fn u16_at(d: &[u8], p: usize) -> u16 {
    d.get(p..p + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).unwrap_or(0)
}
fn i16_at(d: &[u8], p: usize) -> i16 {
    u16_at(d, p) as i16
}
fn u32_at(d: &[u8], p: usize) -> u32 {
    d.get(p..p + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}
fn i32_at(d: &[u8], p: usize) -> i32 {
    u32_at(d, p) as i32
}
fn f32_at(d: &[u8], p: usize) -> f32 {
    f32::from_bits(u32_at(d, p))
}

fn colorref(v: u32) -> String {
    format!("#{:02X}{:02X}{:02X}", v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF)
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

// ───────── 그리기 상태 ─────────

#[derive(Clone)]
enum Obj {
    Pen { color: String, width: f64, style: u32 },
    Brush { color: Option<String> },
    Font { height: f64, weight: i32, italic: bool, underline: bool, face: String, escapement: f64, charset: u8 },
    Other,
}

#[derive(Clone)]
struct State {
    win_org: (f64, f64),
    win_ext: (f64, f64),
    vp_org: (f64, f64),
    vp_ext: (f64, f64),
    map_mode: u32,
    world: [f64; 6],
    pen: Obj,
    brush: Obj,
    font: Obj,
    text_color: String,
    text_align: u32,
    bk_mode: u32,
    bk_color: String,
    fill_rule: &'static str,
    pos: (f64, f64),
}

impl State {
    fn new() -> State {
        State {
            win_org: (0.0, 0.0),
            win_ext: (1.0, 1.0),
            vp_org: (0.0, 0.0),
            vp_ext: (1.0, 1.0),
            map_mode: 1,
            world: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            pen: Obj::Pen { color: "#000000".into(), width: 1.0, style: 0 },
            brush: Obj::Brush { color: Some("#FFFFFF".into()) },
            font: Obj::Font { height: 12.0, weight: 400, italic: false, underline: false, face: "Arial".into(), escapement: 0.0, charset: 0 },
            text_color: "#000000".into(),
            text_align: 0,
            bk_mode: 2,
            bk_color: "#FFFFFF".into(),
            fill_rule: "evenodd",
            pos: (0.0, 0.0),
        }
    }

    /// 논리 좌표 → 장치 좌표
    fn pt(&self, x: f64, y: f64) -> (f64, f64) {
        let w = &self.world;
        let (x, y) = (w[0] * x + w[2] * y + w[4], w[1] * x + w[3] * y + w[5]);
        if matches!(self.map_mode, 7 | 8) && self.win_ext.0 != 0.0 && self.win_ext.1 != 0.0 {
            (
                (x - self.win_org.0) * self.vp_ext.0 / self.win_ext.0 + self.vp_org.0,
                (y - self.win_org.1) * self.vp_ext.1 / self.win_ext.1 + self.vp_org.1,
            )
        } else {
            (x - self.win_org.0 + self.vp_org.0, y - self.win_org.1 + self.vp_org.1)
        }
    }

    /// 논리 길이 → 장치 길이 (가로 기준)
    fn len(&self, v: f64) -> f64 {
        let (a, _) = self.pt(0.0, 0.0);
        let (b, _) = self.pt(v, 0.0);
        let (_, c) = self.pt(0.0, 0.0);
        let (_, d) = self.pt(0.0, v);
        ((b - a).abs()).max((d - c).abs())
    }

    fn stroke(&self) -> String {
        match &self.pen {
            Obj::Pen { style, .. } if style & 0xF == 5 => r#" stroke="none""#.into(),
            Obj::Pen { color, width, style } => {
                let w = self.len(*width).max(1.0);
                let dash = match style & 0xF {
                    1 => format!(r#" stroke-dasharray="{} {}""#, w * 4.0, w * 2.0),
                    2 => format!(r#" stroke-dasharray="{w} {}""#, w * 2.0),
                    3 => format!(r#" stroke-dasharray="{} {} {w} {}""#, w * 4.0, w * 2.0, w * 2.0),
                    _ => String::new(),
                };
                format!(r#" stroke="{color}" stroke-width="{w:.2}"{dash} stroke-linejoin="round" stroke-linecap="round""#)
            }
            _ => r#" stroke="none""#.into(),
        }
    }

    fn fill(&self) -> String {
        match &self.brush {
            Obj::Brush { color: Some(c) } => format!(r#" fill="{c}" fill-rule="{}""#, self.fill_rule),
            _ => r#" fill="none""#.into(),
        }
    }
}

struct Canvas {
    out: String,
    state: State,
    saved: Vec<State>,
    objects: Vec<Option<Obj>>,
    path: Option<String>,
    /// 실제로 그린 범위 (장치 좌표): 왼쪽 · 위 · 오른쪽 · 아래
    drawn: Option<(f64, f64, f64, f64)>,
}

impl Canvas {
    fn new() -> Canvas {
        Canvas { out: String::new(), state: State::new(), saved: Vec::new(), objects: Vec::new(), path: None, drawn: None }
    }

    fn mark(&mut self, x: f64, y: f64) {
        self.drawn = Some(match self.drawn {
            Some((l, t, r, b)) => (l.min(x), t.min(y), r.max(x), b.max(y)),
            None => (x, y, x, y),
        });
    }

    /// 머리말에 적힌 범위가 실제로 그린 곳과 거의 겹치지 않으면 그린 범위를 쓴다
    fn frame(&self, declared: Option<(f64, f64, f64, f64)>) -> Option<(f64, f64, f64, f64)> {
        let drawn = self.drawn;
        match (declared, drawn) {
            (Some(d), Some(g)) => {
                let iw = (d.2.min(g.2) - d.0.max(g.0)).max(0.0);
                let ih = (d.3.min(g.3) - d.1.max(g.1)).max(0.0);
                let area = ((g.2 - g.0) * (g.3 - g.1)).max(1.0);
                if iw * ih < area * 0.3 { Some(g) } else { Some(d) }
            }
            (Some(d), None) => Some(d),
            (None, g) => g,
        }
    }

    fn points_d(&mut self, pts: &[(f64, f64)], close: bool) -> String {
        let mut d = String::new();
        for (i, &(x, y)) in pts.iter().enumerate() {
            let (x, y) = self.state.pt(x, y);
            self.mark(x, y);
            let _ = write!(d, "{}{x:.2} {y:.2} ", if i == 0 { "M" } else { "L" });
        }
        if close {
            d.push('Z');
        }
        d
    }

    fn shape(&mut self, d: &str, fill: bool, stroke: bool) {
        if d.is_empty() {
            return;
        }
        if let Some(path) = &mut self.path {
            path.push_str(d);
            return;
        }
        let f = if fill { self.state.fill() } else { r#" fill="none""#.into() };
        let s = if stroke { self.state.stroke() } else { r#" stroke="none""#.into() };
        let _ = write!(self.out, r#"<path d="{d}"{f}{s}/>"#);
    }

    fn poly(&mut self, pts: &[(f64, f64)], close: bool) {
        let d = self.points_d(pts, close);
        self.shape(&d, close, true);
    }

    fn bezier(&mut self, pts: &[(f64, f64)], continue_from_pos: bool) {
        let mut d = String::new();
        let mut all: Vec<(f64, f64)> = Vec::new();
        if continue_from_pos {
            all.push(self.state.pos);
        }
        all.extend_from_slice(pts);
        if all.is_empty() {
            return;
        }
        let (x, y) = self.state.pt(all[0].0, all[0].1);
        let _ = write!(d, "M{x:.2} {y:.2} ");
        for c in all[1..].chunks(3) {
            if c.len() < 3 {
                break;
            }
            let p: Vec<(f64, f64)> = c.iter().map(|&(x, y)| self.state.pt(x, y)).collect();
            for &(x, y) in &p {
                self.mark(x, y);
            }
            let _ = write!(d, "C{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} ", p[0].0, p[0].1, p[1].0, p[1].1, p[2].0, p[2].1);
        }
        if let Some(last) = all.last() {
            self.state.pos = *last;
        }
        self.shape(&d, false, true);
    }

    fn rect(&mut self, l: f64, t: f64, r: f64, b: f64, round: Option<(f64, f64)>) {
        let (x1, y1) = self.state.pt(l, t);
        let (x2, y2) = self.state.pt(r, b);
        let (x, y, w, h) = (x1.min(x2), y1.min(y2), (x2 - x1).abs(), (y2 - y1).abs());
        self.mark(x1, y1);
        self.mark(x2, y2);
        if self.path.is_some() {
            let d = format!("M{x:.2} {y:.2} h{w:.2} v{h:.2} h{:.2} Z", -w);
            self.shape(&d, true, true);
            return;
        }
        let rr = round.map(|(rw, rh)| format!(r#" rx="{:.2}" ry="{:.2}""#, self.state.len(rw) / 2.0, self.state.len(rh) / 2.0)).unwrap_or_default();
        let _ = write!(self.out, r#"<rect x="{x:.2}" y="{y:.2}" width="{w:.2}" height="{h:.2}"{rr}{}{}/>"#, self.state.fill(), self.state.stroke());
    }

    fn ellipse(&mut self, l: f64, t: f64, r: f64, b: f64) {
        let (x1, y1) = self.state.pt(l, t);
        let (x2, y2) = self.state.pt(r, b);
        let (cx, cy, rx, ry) = ((x1 + x2) / 2.0, (y1 + y2) / 2.0, (x2 - x1).abs() / 2.0, (y2 - y1).abs() / 2.0);
        self.mark(x1, y1);
        self.mark(x2, y2);
        if self.path.is_some() {
            let d = format!("M{:.2} {cy:.2} a{rx:.2} {ry:.2} 0 1 0 {:.2} 0 a{rx:.2} {ry:.2} 0 1 0 {:.2} 0 Z", cx - rx, rx * 2.0, -rx * 2.0);
            self.shape(&d, true, true);
            return;
        }
        let _ = write!(self.out, r#"<ellipse cx="{cx:.2}" cy="{cy:.2}" rx="{rx:.2}" ry="{ry:.2}"{}{}/>"#, self.state.fill(), self.state.stroke());
    }

    /// 호 · 현 · 부채꼴: 상자와 시작 · 끝 방향 점 (시계 반대 방향)
    fn arc(&mut self, b: [f64; 4], start: (f64, f64), end: (f64, f64), kind: u8) {
        let (cx, cy) = ((b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0);
        let (rx, ry) = ((b[2] - b[0]).abs() / 2.0, (b[3] - b[1]).abs() / 2.0);
        if rx == 0.0 || ry == 0.0 {
            return;
        }
        let a0 = (start.1 - cy).atan2(start.0 - cx);
        let mut a1 = (end.1 - cy).atan2(end.0 - cx);
        // 화면 좌표(y 아래)에서 시계 반대 방향 = 각도가 줄어드는 쪽
        while a1 >= a0 {
            a1 -= std::f64::consts::TAU;
        }
        let steps = 24;
        let pts: Vec<(f64, f64)> = (0..=steps).map(|i| {
            let a = a0 + (a1 - a0) * i as f64 / steps as f64;
            (cx + rx * a.cos(), cy + ry * a.sin())
        }).collect();
        let mut all = pts.clone();
        match kind {
            2 => all.push((cx, cy)),
            _ => {}
        }
        let close = kind != 0;
        let d = self.points_d(&all, close);
        self.shape(&d, close, true);
    }

    fn text(&mut self, x: f64, y: f64, s: &str, dx_total: Option<f64>) {
        if s.trim().is_empty() {
            return;
        }
        let (px, py) = if self.state.text_align & 1 != 0 { self.state.pt(self.state.pos.0, self.state.pos.1) } else { self.state.pt(x, y) };
        let Obj::Font { height, weight, italic, underline, face, escapement, charset } = self.state.font.clone() else { return };
        let size = self.state.len(height.abs()).max(1.0);
        let anchor = match self.state.text_align & 6 {
            6 => "middle",
            2 => "end",
            _ => "start",
        };
        let baseline = match self.state.text_align & 24 {
            24 => "alphabetic",
            8 => "text-after-edge",
            _ => "text-before-edge",
        };
        let text = if face.eq_ignore_ascii_case("symbol") { symbol_text(s) } else { s.to_string() };
        let _ = charset;
        let rotate = if escapement != 0.0 { format!(r#" transform="rotate({:.1} {px:.2} {py:.2})""#, -escapement / 10.0) } else { String::new() };
        let length = dx_total.filter(|w| *w > 0.0).map(|w| format!(r#" textLength="{:.2}" lengthAdjust="spacingAndGlyphs""#, self.state.len(w))).unwrap_or_default();
        let _ = write!(
            self.out,
            r#"<text x="{px:.2}" y="{py:.2}" font-family="{}, sans-serif" font-size="{size:.2}" font-weight="{weight}"{}{} fill="{}" text-anchor="{anchor}" dominant-baseline="{baseline}" xml:space="preserve"{rotate}{length}>{}</text>"#,
            esc(&face),
            if italic { r#" font-style="italic""# } else { "" },
            if underline { r#" text-decoration="underline""# } else { "" },
            self.state.text_color,
            esc(&text)
        );
    }

    fn image(&mut self, l: f64, t: f64, w: f64, h: f64, bmi: &[u8], bits: &[u8]) {
        let Some(url) = dib_url(bmi, bits) else { return };
        let (x1, y1) = self.state.pt(l, t);
        let (x2, y2) = self.state.pt(l + w, t + h);
        let (x, y, ww, hh) = (x1.min(x2), y1.min(y2), (x2 - x1).abs(), (y2 - y1).abs());
        self.mark(x1, y1);
        self.mark(x2, y2);
        let _ = write!(self.out, r#"<image x="{x:.2}" y="{y:.2}" width="{ww:.2}" height="{hh:.2}" preserveAspectRatio="none" href="{url}"/>"#);
    }

    fn add_object(&mut self, slot: Option<usize>, obj: Obj) {
        let i = match slot {
            Some(i) => i,
            None => self.objects.iter().position(|o| o.is_none()).unwrap_or(self.objects.len()),
        };
        if self.objects.len() <= i {
            self.objects.resize(i + 1, None);
        }
        self.objects[i] = Some(obj);
    }

    fn select(&mut self, index: u32) {
        if index & 0x8000_0000 != 0 {
            // 기본 개체
            match index & 0x7FFF_FFFF {
                0 => self.state.brush = Obj::Brush { color: Some("#FFFFFF".into()) },
                1 => self.state.brush = Obj::Brush { color: Some("#C0C0C0".into()) },
                2 => self.state.brush = Obj::Brush { color: Some("#808080".into()) },
                3 => self.state.brush = Obj::Brush { color: Some("#404040".into()) },
                4 => self.state.brush = Obj::Brush { color: Some("#000000".into()) },
                5 => self.state.brush = Obj::Brush { color: None },
                6 => self.state.pen = Obj::Pen { color: "#FFFFFF".into(), width: 1.0, style: 0 },
                7 => self.state.pen = Obj::Pen { color: "#000000".into(), width: 1.0, style: 0 },
                8 => self.state.pen = Obj::Pen { color: "#000000".into(), width: 1.0, style: 5 },
                _ => {}
            }
            return;
        }
        match self.objects.get(index as usize).cloned().flatten() {
            Some(o @ Obj::Pen { .. }) => self.state.pen = o,
            Some(o @ Obj::Brush { .. }) => self.state.brush = o,
            Some(o @ Obj::Font { .. }) => self.state.font = o,
            _ => {}
        }
    }

    fn svg(&self, x: f64, y: f64, w: f64, h: f64) -> String {
        let w = w.max(1.0);
        let h = h.max(1.0);
        format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x:.2} {y:.2} {w:.2} {h:.2}" width="{w:.0}" height="{h:.0}" preserveAspectRatio="none">{}</svg>"#,
            self.out
        )
    }
}

/// Symbol 글꼴 글자(수식 편집기 WMF 등)를 유니코드로
fn symbol_text(s: &str) -> String {
    s.chars()
        .map(|c| {
            let code = c as u32 & 0xFF;
            match code {
                0x61..=0x7A => {
                    const LOWER: &str = "αβχδεφγηιϕκλμνοπθρστυϖωξψζ";
                    LOWER.chars().nth((code - 0x61) as usize).unwrap_or(c)
                }
                0x41..=0x5A => {
                    const UPPER: &str = "ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ";
                    UPPER.chars().nth((code - 0x41) as usize).unwrap_or(c)
                }
                0x2D => '−',
                0xB4 => '×',
                0xB8 => '÷',
                0xB1 => '±',
                0xA3 => '≤',
                0xB3 => '≥',
                0xB9 => '≠',
                0xBB => '≈',
                0xA5 => '∞',
                0xB6 => '∂',
                0xD1 => '∇',
                0xE5 => '∑',
                0xF2 => '∫',
                0xD6 => '√',
                0xAE => '→',
                0xAC => '←',
                0xDE => '⇒',
                0xCE => '∈',
                0xC7 => '∩',
                0xC8 => '∪',
                0xD7 => '·',
                0xB7 => '•',
                0xE6..=0xEF | 0xF3..=0xFE => ' ',
                _ => c,
            }
        })
        .collect()
}

/// DIB(BITMAPINFO + 화소) → BMP data URL
fn dib_url(bmi: &[u8], bits: &[u8]) -> Option<String> {
    if bmi.len() < 12 || bits.is_empty() {
        return None;
    }
    let mut file = Vec::with_capacity(14 + bmi.len() + bits.len());
    file.extend_from_slice(b"BM");
    file.extend_from_slice(&((14 + bmi.len() + bits.len()) as u32).to_le_bytes());
    file.extend_from_slice(&0u32.to_le_bytes());
    file.extend_from_slice(&((14 + bmi.len()) as u32).to_le_bytes());
    file.extend_from_slice(bmi);
    file.extend_from_slice(bits);
    Some(format!("data:image/bmp;base64,{}", base64::engine::general_purpose::STANDARD.encode(file)))
}

/// 화소 배열 크기를 BITMAPINFOHEADER로 계산 (WMF는 BMI와 화소가 붙어 있다)
fn split_dib(dib: &[u8]) -> Option<(&[u8], &[u8])> {
    let header = u32_at(dib, 0) as usize;
    if header < 12 || dib.len() < header {
        return None;
    }
    let (bit_count, colors_used, compression) = if header == 12 {
        (u16_at(dib, 10) as u32, 0, 0)
    } else {
        (u16_at(dib, 14) as u32, u32_at(dib, 32), u32_at(dib, 16))
    };
    let palette = if bit_count <= 8 {
        let n = if colors_used > 0 { colors_used } else { 1 << bit_count };
        n as usize * if header == 12 { 3 } else { 4 }
    } else if compression == 3 && header == 40 {
        12
    } else {
        0
    };
    let off = (header + palette).min(dib.len());
    Some((&dib[..off], &dib[off..]))
}

// ───────── EMF ─────────

fn emf(d: &[u8]) -> Option<String> {
    let bounds = (i32_at(d, 8) as f64, i32_at(d, 12) as f64, i32_at(d, 16) as f64, i32_at(d, 20) as f64);
    let mut c = Canvas::new();
    let mut at = 0usize;
    let mut guard = 0;
    while at + 8 <= d.len() && guard < 2_000_000 {
        guard += 1;
        let kind = u32_at(d, at);
        let size = u32_at(d, at + 4) as usize;
        if size < 8 || at + size > d.len() {
            break;
        }
        let r = &d[at..at + size];
        let pts16 = |off: usize, n: usize| -> Vec<(f64, f64)> { (0..n).map(|i| (i16_at(r, off + i * 4) as f64, i16_at(r, off + i * 4 + 2) as f64)).collect() };
        let pts32 = |off: usize, n: usize| -> Vec<(f64, f64)> { (0..n).map(|i| (i32_at(r, off + i * 8) as f64, i32_at(r, off + i * 8 + 4) as f64)).collect() };
        match kind {
            14 => break, // EOF
            2 | 85 => {
                let n = u32_at(r, 24) as usize;
                let p = if kind == 85 { pts16(28, n) } else { pts32(28, n) };
                c.bezier(&p, false);
            }
            5 | 88 => {
                let n = u32_at(r, 24) as usize;
                let p = if kind == 88 { pts16(28, n) } else { pts32(28, n) };
                c.bezier(&p, true);
            }
            3 | 86 | 4 | 87 => {
                let n = u32_at(r, 24) as usize;
                let p = if kind >= 85 { pts16(28, n) } else { pts32(28, n) };
                c.poly(&p, kind == 3 || kind == 86);
            }
            6 | 89 => {
                let n = u32_at(r, 24) as usize;
                let mut p = vec![c.state.pos];
                p.extend(if kind == 89 { pts16(28, n) } else { pts32(28, n) });
                if let Some(last) = p.last() {
                    c.state.pos = *last;
                }
                c.poly(&p, false);
            }
            7 | 90 | 8 | 91 => {
                let polys = u32_at(r, 24) as usize;
                let mut off = 32 + polys * 4;
                let mut d_all = String::new();
                for k in 0..polys.min(100_000) {
                    let n = u32_at(r, 32 + k * 4) as usize;
                    let p = if kind >= 90 { pts16(off, n) } else { pts32(off, n) };
                    off += n * if kind >= 90 { 4 } else { 8 };
                    d_all.push_str(&c.points_d(&p, kind == 8 || kind == 91));
                }
                c.shape(&d_all, kind == 8 || kind == 91, true);
            }
            9 => c.state.win_ext = (i32_at(r, 8) as f64, i32_at(r, 12) as f64),
            10 => c.state.win_org = (i32_at(r, 8) as f64, i32_at(r, 12) as f64),
            11 => c.state.vp_ext = (i32_at(r, 8) as f64, i32_at(r, 12) as f64),
            12 => c.state.vp_org = (i32_at(r, 8) as f64, i32_at(r, 12) as f64),
            17 => c.state.map_mode = u32_at(r, 8),
            18 => c.state.bk_mode = u32_at(r, 8),
            19 => c.state.fill_rule = if u32_at(r, 8) == 2 { "nonzero" } else { "evenodd" },
            22 => c.state.text_align = u32_at(r, 8),
            24 => c.state.text_color = colorref(u32_at(r, 8)),
            25 => c.state.bk_color = colorref(u32_at(r, 8)),
            27 => c.state.pos = (i32_at(r, 8) as f64, i32_at(r, 12) as f64),
            54 => {
                let to = (i32_at(r, 8) as f64, i32_at(r, 12) as f64);
                let from = c.state.pos;
                c.poly(&[from, to], false);
                c.state.pos = to;
            }
            33 => c.saved.push(c.state.clone()),
            34 => {
                let n = i32_at(r, 8);
                let k = if n < 0 { (-n) as usize } else { 1 };
                for _ in 0..k.saturating_sub(1) {
                    c.saved.pop();
                }
                if let Some(s) = c.saved.pop() {
                    c.state = s;
                }
            }
            35 => c.state.world = xform(r, 8),
            36 => {
                let x = xform(r, 8);
                c.state.world = match u32_at(r, 32) {
                    1 => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    2 => mul(&x, &c.state.world),
                    3 => mul(&c.state.world, &x),
                    _ => x,
                };
            }
            37 => c.select(u32_at(r, 8)),
            38 => {
                let style = u32_at(r, 12);
                let width = i32_at(r, 16) as f64;
                c.add_object(Some(u32_at(r, 8) as usize), Obj::Pen { color: colorref(u32_at(r, 24)), width: width.max(1.0), style });
            }
            95 => {
                let style = u32_at(r, 28);
                let width = u32_at(r, 32) as f64;
                c.add_object(Some(u32_at(r, 8) as usize), Obj::Pen { color: colorref(u32_at(r, 40)), width: width.max(1.0), style });
            }
            39 => {
                let style = u32_at(r, 12);
                let color = (style != 1).then(|| colorref(u32_at(r, 16)));
                c.add_object(Some(u32_at(r, 8) as usize), Obj::Brush { color });
            }
            40 => {
                let i = u32_at(r, 8) as usize;
                if let Some(o) = c.objects.get_mut(i) {
                    *o = None;
                }
            }
            82 => {
                let face: String = String::from_utf16_lossy(&(0..32).map(|i| u16_at(r, 40 + i * 2)).take_while(|&u| u != 0).collect::<Vec<u16>>());
                c.add_object(
                    Some(u32_at(r, 8) as usize),
                    Obj::Font {
                        height: i32_at(r, 12) as f64,
                        weight: i32_at(r, 28),
                        italic: r.get(32).copied().unwrap_or(0) != 0,
                        underline: r.get(33).copied().unwrap_or(0) != 0,
                        face: if face.is_empty() { "Arial".into() } else { face },
                        escapement: i32_at(r, 20) as f64,
                        charset: r.get(35).copied().unwrap_or(0),
                    },
                );
            }
            83 | 84 => {
                let (x, y) = (i32_at(r, 36) as f64, i32_at(r, 40) as f64);
                let n = u32_at(r, 44) as usize;
                let off = u32_at(r, 48) as usize;
                let text = if kind == 84 {
                    String::from_utf16_lossy(&(0..n).map(|i| u16_at(r, off + i * 2)).collect::<Vec<u16>>())
                } else {
                    r.get(off..off + n).map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_default()
                };
                let dx = u32_at(r, 72) as usize;
                let total = (dx > 0 && dx + n * 4 <= r.len()).then(|| (0..n).map(|i| i32_at(r, dx + i * 4) as f64).sum::<f64>());
                c.text(x, y, &text, total);
            }
            42 => c.ellipse(i32_at(r, 8) as f64, i32_at(r, 12) as f64, i32_at(r, 16) as f64, i32_at(r, 20) as f64),
            43 => c.rect(i32_at(r, 8) as f64, i32_at(r, 12) as f64, i32_at(r, 16) as f64, i32_at(r, 20) as f64, None),
            44 => c.rect(
                i32_at(r, 8) as f64,
                i32_at(r, 12) as f64,
                i32_at(r, 16) as f64,
                i32_at(r, 20) as f64,
                Some((i32_at(r, 24) as f64, i32_at(r, 28) as f64)),
            ),
            45..=47 => {
                let b = [i32_at(r, 8) as f64, i32_at(r, 12) as f64, i32_at(r, 16) as f64, i32_at(r, 20) as f64];
                let s = (i32_at(r, 24) as f64, i32_at(r, 28) as f64);
                let e = (i32_at(r, 32) as f64, i32_at(r, 36) as f64);
                c.arc(b, s, e, (kind - 45) as u8);
            }
            59 => c.path = Some(String::new()),
            60 => {}
            61 => {
                if let Some(p) = &mut c.path {
                    p.push('Z');
                }
            }
            62..=64 => {
                if let Some(p) = c.path.take() {
                    let fill = kind != 64;
                    let stroke = kind != 62;
                    c.shape(&p, fill, stroke);
                }
            }
            81 => {
                // STRETCHDIBITS
                let (xd, yd) = (i32_at(r, 24) as f64, i32_at(r, 28) as f64);
                let (ob, cb, ox, cx) = (u32_at(r, 48) as usize, u32_at(r, 52) as usize, u32_at(r, 56) as usize, u32_at(r, 60) as usize);
                let (wd, hd) = (i32_at(r, 72) as f64, i32_at(r, 76) as f64);
                if let (Some(bmi), Some(bits)) = (r.get(ob..ob + cb), r.get(ox..ox + cx)) {
                    c.image(xd, yd, wd, hd, bmi, bits);
                }
            }
            76 | 77 => {
                let (xd, yd, wd, hd) = (i32_at(r, 24) as f64, i32_at(r, 28) as f64, i32_at(r, 32) as f64, i32_at(r, 36) as f64);
                let (ob, cb, ox, cx) = (u32_at(r, 84) as usize, u32_at(r, 88) as usize, u32_at(r, 92) as usize, u32_at(r, 96) as usize);
                if cb > 0 {
                    if let (Some(bmi), Some(bits)) = (r.get(ob..ob + cb), r.get(ox..ox + cx)) {
                        c.image(xd, yd, wd, hd, bmi, bits);
                    }
                } else {
                    // 무늬 채우기 (PATCOPY)
                    let saved = c.state.pen.clone();
                    c.state.pen = Obj::Pen { color: String::new(), width: 0.0, style: 5 };
                    c.rect(xd, yd, xd + wd, yd + hd, None);
                    c.state.pen = saved;
                }
            }
            _ => {}
        }
        at += size;
    }
    let declared = (bounds.2 > bounds.0 && bounds.3 > bounds.1).then_some((bounds.0, bounds.1, bounds.2 + 1.0, bounds.3 + 1.0));
    let (l, t, r, b) = c.frame(declared)?;
    if r <= l || b <= t {
        return None;
    }
    Some(c.svg(l, t, r - l, b - t))
}

fn xform(r: &[u8], off: usize) -> [f64; 6] {
    [0, 4, 8, 12, 16, 20].map(|k| f32_at(r, off + k) as f64)
}

/// 아핀 변환 곱 (a 다음 b)
fn mul(a: &[f64; 6], b: &[f64; 6]) -> [f64; 6] {
    [
        a[0] * b[0] + a[1] * b[2],
        a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2],
        a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4],
        a[4] * b[1] + a[5] * b[3] + b[5],
    ]
}

// ───────── WMF ─────────

fn wmf(d: &[u8], placeable: bool) -> Option<String> {
    let start = if placeable { 22 } else { 0 };
    let mut bbox = if placeable {
        Some((i16_at(d, 6) as f64, i16_at(d, 8) as f64, i16_at(d, 10) as f64, i16_at(d, 12) as f64))
    } else {
        None
    };
    let header_words = u16_at(d, start + 2) as usize;
    let mut at = start + header_words * 2;
    let mut c = Canvas::new();
    // WMF는 창 좌표가 곧 그림 좌표 (뷰포트 없이 그린다)
    c.state.map_mode = 1;
    let mut guard = 0;
    while at + 6 <= d.len() && guard < 2_000_000 {
        guard += 1;
        let size = u32_at(d, at) as usize * 2;
        let func = u16_at(d, at + 4);
        if size < 6 || at + size > d.len() {
            break;
        }
        let r = &d[at + 6..at + size];
        let p = |i: usize| i16_at(r, i * 2) as f64;
        let pts = |off: usize, n: usize| -> Vec<(f64, f64)> { (0..n).map(|k| (i16_at(r, off + k * 4) as f64, i16_at(r, off + k * 4 + 2) as f64)).collect() };
        match func {
            0x0000 => break,
            0x020B => c.state.win_org = (p(1), p(0)),
            0x020C => {
                c.state.win_ext = (p(1), p(0));
                // 창 범위가 그림 좌표 범위다 (배치용 머리말 범위보다 믿을 만하다)
                let (ox, oy) = c.state.win_org;
                bbox = Some((ox, oy, ox + p(1), oy + p(0)));
            }
            0x0214 => c.state.pos = (p(1), p(0)),
            0x0213 => {
                let to = (p(1), p(0));
                let from = c.state.pos;
                c.poly(&[from, to], false);
                c.state.pos = to;
            }
            0x0325 | 0x0324 => {
                let n = u16_at(r, 0) as usize;
                c.poly(&pts(2, n), func == 0x0324);
            }
            0x0538 => {
                let polys = u16_at(r, 0) as usize;
                let mut off = 2 + polys * 2;
                let mut d_all = String::new();
                for k in 0..polys {
                    let n = u16_at(r, 2 + k * 2) as usize;
                    d_all.push_str(&c.points_d(&pts(off, n), true));
                    off += n * 4;
                }
                c.shape(&d_all, true, true);
            }
            0x041B => c.rect(p(3), p(2), p(1), p(0), None),
            0x061C => c.rect(p(5), p(4), p(3), p(2), Some((p(1), p(0)))),
            0x0418 => c.ellipse(p(3), p(2), p(1), p(0)),
            0x0817 | 0x0830 | 0x081A => {
                // ARC · CHORD · PIE: 끝 점 y, x, 시작 점 y, x, 상자 아래, 오른쪽, 위, 왼쪽
                let b = [p(7), p(6), p(5), p(4)];
                let kind = match func {
                    0x0817 => 0,
                    0x0830 => 1,
                    _ => 2,
                };
                c.arc(b, (p(3), p(2)), (p(1), p(0)), kind);
            }
            0x02FA => {
                let style = u16_at(r, 0) as u32;
                let width = i16_at(r, 2) as f64;
                c.add_object(None, Obj::Pen { color: colorref(u32_at(r, 6)), width: width.max(1.0), style });
            }
            0x02FC => {
                let style = u16_at(r, 0);
                let color = (style != 1).then(|| colorref(u32_at(r, 2)));
                c.add_object(None, Obj::Brush { color });
            }
            0x02FB => {
                let face_bytes: Vec<u8> = r.get(18..50).unwrap_or(&[]).iter().copied().take_while(|&b| b != 0).collect();
                let charset = r.get(14).copied().unwrap_or(0);
                c.add_object(
                    None,
                    Obj::Font {
                        height: i16_at(r, 0) as f64,
                        weight: i16_at(r, 8) as i32,
                        italic: r.get(10).copied().unwrap_or(0) != 0,
                        underline: r.get(11).copied().unwrap_or(0) != 0,
                        face: decode_ansi(&face_bytes, charset),
                        escapement: i16_at(r, 4) as f64,
                        charset,
                    },
                );
            }
            0x00F7 | 0x01F9 | 0x06FF | 0x0142 | 0x01FA => c.add_object(None, Obj::Other),
            0x012D => c.select(u16_at(r, 0) as u32),
            0x01F0 => {
                let i = u16_at(r, 0) as usize;
                if let Some(o) = c.objects.get_mut(i) {
                    *o = None;
                }
            }
            0x0209 => c.state.text_color = colorref(u32_at(r, 0)),
            0x0201 => c.state.bk_color = colorref(u32_at(r, 0)),
            0x0102 => c.state.bk_mode = u16_at(r, 0) as u32,
            0x012E => c.state.text_align = u16_at(r, 0) as u32,
            0x0106 => c.state.fill_rule = if u16_at(r, 0) == 2 { "nonzero" } else { "evenodd" },
            0x001E => c.saved.push(c.state.clone()),
            0x0127 => {
                if let Some(s) = c.saved.pop() {
                    c.state = s;
                }
            }
            0x0521 => {
                let n = u16_at(r, 0) as usize;
                let bytes = r.get(2..2 + n).unwrap_or(&[]);
                let off = 2 + n + (n & 1);
                let (y, x) = (i16_at(r, off) as f64, i16_at(r, off + 2) as f64);
                let charset = match &c.state.font {
                    Obj::Font { charset, .. } => *charset,
                    _ => 0,
                };
                let text = decode_ansi(bytes, charset);
                c.text(x, y, &text, None);
            }
            0x0A32 => {
                let (y, x) = (p(0), p(1));
                let n = u16_at(r, 4) as usize;
                let opts = u16_at(r, 6);
                let off = 8 + if opts & 0x6 != 0 { 8 } else { 0 };
                let bytes = r.get(off..off + n).unwrap_or(&[]);
                let charset = match &c.state.font {
                    Obj::Font { charset, .. } => *charset,
                    _ => 0,
                };
                let text = decode_ansi(bytes, charset);
                let dx_at = off + n + (n & 1);
                let total = (dx_at + n * 2 <= r.len()).then(|| (0..n).map(|k| i16_at(r, dx_at + k * 2) as f64).sum::<f64>());
                c.text(x, y, &text, total);
            }
            0x0F43 => {
                // STRETCHDIB: rop(4) usage(2) srcH srcW ySrc xSrc destH destW yDest xDest DIB
                let (hd, wd, yd, xd) = (i16_at(r, 14) as f64, i16_at(r, 16) as f64, i16_at(r, 18) as f64, i16_at(r, 20) as f64);
                if let Some((bmi, bits)) = r.get(22..).and_then(split_dib) {
                    c.image(xd, yd, wd, hd, bmi, bits);
                }
            }
            0x0B41 => {
                // DIBSTRETCHBLT: rop(4) srcH srcW ySrc xSrc destH destW yDest xDest DIB
                let (hd, wd, yd, xd) = (i16_at(r, 12) as f64, i16_at(r, 14) as f64, i16_at(r, 16) as f64, i16_at(r, 18) as f64);
                if let Some((bmi, bits)) = r.get(20..).and_then(split_dib) {
                    c.image(xd, yd, wd, hd, bmi, bits);
                }
            }
            0x0940 => {
                // DIBBITBLT: rop(4) ySrc xSrc h w yDest xDest DIB
                let (hd, wd, yd, xd) = (i16_at(r, 8) as f64, i16_at(r, 10) as f64, i16_at(r, 12) as f64, i16_at(r, 14) as f64);
                if let Some((bmi, bits)) = r.get(16..).and_then(split_dib) {
                    c.image(xd, yd, wd, hd, bmi, bits);
                }
            }
            _ => {}
        }
        at += size;
    }
    let declared = bbox.map(|(l, t, r, b)| (l.min(r), t.min(b), l.max(r), t.max(b)));
    let (l, t, r, b) = c.frame(declared)?;
    let (x, y, w, h) = (l, t, r - l, b - t);
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    Some(c.svg(x, y, w, h))
}

/// WMF 글자(ANSI): 문자 집합에 맞는 코드 페이지로
fn decode_ansi(bytes: &[u8], charset: u8) -> String {
    let enc = match charset {
        129 => encoding_rs::EUC_KR,
        128 => encoding_rs::SHIFT_JIS,
        134 => encoding_rs::GBK,
        136 => encoding_rs::BIG5,
        204 => encoding_rs::WINDOWS_1251,
        161 => encoding_rs::WINDOWS_1253,
        _ => encoding_rs::WINDOWS_1252,
    };
    enc.decode(bytes).0.into_owned()
}

#[cfg(test)]
mod tests {
    #[test]
    fn converts_wmf_rectangle() {
        // 표준 WMF: 머리말 9워드, 창 원점 · 크기, 사각형, 끝
        let mut d: Vec<u8> = vec![];
        let w = |d: &mut Vec<u8>, v: u16| d.extend_from_slice(&v.to_le_bytes());
        // 머리말: type 1, headerSize 9, version 0x300, size(2워드), objects, maxRecord(2워드), params
        for v in [1u16, 9, 0x300, 0, 0, 1, 0, 0, 0] {
            w(&mut d, v);
        }
        // SETWINDOWORG(0,0) · SETWINDOWEXT(100,50)
        for rec in [[5u16, 0, 0x020B, 0, 0], [5, 0, 0x020C, 50, 100]] {
            for v in rec {
                w(&mut d, v);
            }
        }
        // RECTANGLE(10,10)-(90,40): bottom, right, top, left
        for v in [7u16, 0, 0x041B, 40, 90, 10, 10] {
            w(&mut d, v);
        }
        for v in [3u16, 0, 0] {
            w(&mut d, v);
        }
        let svg = super::to_svg(&d).expect("svg");
        assert!(svg.contains(r#"viewBox="0.00 0.00 100.00 50.00""#), "{svg}");
        assert!(svg.contains(r#"<rect x="10.00" y="10.00" width="80.00" height="30.00""#), "{svg}");
    }
}
