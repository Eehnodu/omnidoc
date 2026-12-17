//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 간단한 SVG → EMF.
//!
//! 차트는 읽을 때 화면용 SVG로 그려 두는데 한글은 SVG 그림을 다루지 못한다. 우리가 만든 SVG가 쓰는 요소
//! (사각형 · 선 · 원 · 꺾은선 · 경로 · 글자)만 EMF 기록으로 옮긴다. 모르는 요소가 있으면 바꾸지 않는다.

use roxmltree::{Document, Node};

/// 픽셀 하나를 몇 칸으로 나누나 (EMF 좌표는 정수다)
const UNIT: f64 = 20.0;

type Pt = (f64, f64);

enum Seg {
    Move(Pt),
    Line(Pt),
    Curve(Pt, Pt, Pt),
    Close,
}

pub(super) fn from_svg(svg: &[u8]) -> Option<Vec<u8>> {
    let text = std::str::from_utf8(svg).ok()?;
    let doc = Document::parse(text).ok()?;
    let root = doc.root_element();
    if root.tag_name().name() != "svg" {
        return None;
    }
    let length = |k: &str| root.attribute(k).and_then(|v| v.trim_end_matches("px").parse::<f64>().ok()).filter(|v| *v > 0.0);
    let view: Vec<f64> = root.attribute("viewBox").map(numbers).filter(|v| v.len() == 4).unwrap_or_default();
    let (x0, y0, vw, vh) = match view.as_slice() {
        [a, b, c, d] if *c > 0.0 && *d > 0.0 => (*a, *b, *c, *d),
        _ => (0.0, 0.0, length("width")?, length("height")?),
    };
    let mut w = Writer { body: Vec::new(), count: 1, origin: (x0, y0) };
    w.record(17, &8i32.to_le_bytes()); // 축마다 배율을 따로
    w.ints(10, &[0, 0]);
    w.ints(9, &[(vw * UNIT) as i32, (vh * UNIT) as i32]);
    w.ints(12, &[0, 0]);
    w.ints(11, &[vw.ceil() as i32, vh.ceil() as i32]);
    w.ints(18, &[1]); // 글자 바탕은 투명
    w.children(root)?;
    w.ints(14, &[0, 16, 20]);
    Some(w.finish(length("width").unwrap_or(vw), length("height").unwrap_or(vh), vw, vh))
}

struct Writer {
    body: Vec<u8>,
    count: u32,
    origin: Pt,
}

impl Writer {
    fn record(&mut self, kind: u32, data: &[u8]) {
        self.body.extend_from_slice(&kind.to_le_bytes());
        self.body.extend_from_slice(&(data.len() as u32 + 8).to_le_bytes());
        self.body.extend_from_slice(data);
        self.count += 1;
    }

    fn ints(&mut self, kind: u32, v: &[i32]) {
        let d: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
        self.record(kind, &d);
    }

    fn at(&self, p: Pt) -> [i32; 2] {
        [((p.0 - self.origin.0) * UNIT).round() as i32, ((p.1 - self.origin.1) * UNIT).round() as i32]
    }

    fn children(&mut self, n: Node) -> Option<()> {
        for c in n.children().filter(|c| c.is_element()) {
            if c.has_attribute("transform") || c.has_attribute("clip-path") {
                return None;
            }
            let g = |k: &str| c.attribute(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
            match c.tag_name().name() {
                "g" => self.children(c)?,
                "title" | "desc" | "defs" | "style" => {}
                "rect" => {
                    let (x, y, w, h) = (g("x"), g("y"), g("width"), g("height"));
                    self.path(c, &[Seg::Move((x, y)), Seg::Line((x + w, y)), Seg::Line((x + w, y + h)), Seg::Line((x, y + h)), Seg::Close], true);
                }
                "line" => self.path(c, &[Seg::Move((g("x1"), g("y1"))), Seg::Line((g("x2"), g("y2")))], false),
                "circle" => self.path(c, &ellipse(g("cx"), g("cy"), g("r"), g("r")), true),
                "ellipse" => self.path(c, &ellipse(g("cx"), g("cy"), g("rx"), g("ry")), true),
                tag @ ("polyline" | "polygon") => {
                    let v = numbers(c.attribute("points").unwrap_or(""));
                    let mut segs: Vec<Seg> = v.chunks_exact(2).enumerate().map(|(i, p)| if i == 0 { Seg::Move((p[0], p[1])) } else { Seg::Line((p[0], p[1])) }).collect();
                    if tag == "polygon" {
                        segs.push(Seg::Close);
                    }
                    self.path(c, &segs, tag == "polygon");
                }
                "path" => {
                    let segs = parse_path(c.attribute("d").unwrap_or(""))?;
                    self.path(c, &segs, true);
                }
                "text" => self.text(c),
                _ => return None,
            }
        }
        Some(())
    }

    fn path(&mut self, n: Node, segs: &[Seg], can_fill: bool) {
        let fill = if can_fill { color(n.attribute("fill").unwrap_or("#000000")) } else { None };
        let stroke = color(n.attribute("stroke").unwrap_or("none"));
        if segs.is_empty() || (fill.is_none() && stroke.is_none()) {
            return;
        }
        // 펜(1) · 붓(2)을 만들어 쓰고 지운다. 없는 쪽은 미리 정해진 빈 펜(0x80000008) · 빈 붓(0x80000005)
        match stroke {
            Some(c) => {
                let width = n.attribute("stroke-width").and_then(|v| v.parse::<f64>().ok()).unwrap_or(1.0);
                self.ints(38, &[1, 0, (width * UNIT) as i32, 0, c]);
                self.ints(37, &[1]);
            }
            None => self.ints(37, &[0x8000_0008u32 as i32]),
        }
        match fill {
            Some(c) => {
                self.ints(39, &[2, 0, c, 0]);
                self.ints(37, &[2]);
            }
            None => self.ints(37, &[0x8000_0005u32 as i32]),
        }
        self.ints(59, &[]);
        for s in segs {
            match s {
                Seg::Move(p) => {
                    let v = self.at(*p);
                    self.ints(27, &v);
                }
                Seg::Line(p) => {
                    let v = self.at(*p);
                    self.ints(54, &v);
                }
                Seg::Curve(a, b, c) => {
                    let mut v = vec![0, 0, 0, 0, 3];
                    for p in [a, b, c] {
                        v.extend(self.at(*p));
                    }
                    self.ints(5, &v);
                }
                Seg::Close => self.ints(61, &[]),
            }
        }
        self.ints(60, &[]);
        let kind = match (fill.is_some(), stroke.is_some()) {
            (true, true) => 63,
            (true, false) => 62,
            _ => 64,
        };
        self.ints(kind, &[0, 0, -1, -1]);
        self.ints(37, &[0x8000_0008u32 as i32]);
        self.ints(37, &[0x8000_0005u32 as i32]);
        if stroke.is_some() {
            self.ints(40, &[1]);
        }
        if fill.is_some() {
            self.ints(40, &[2]);
        }
    }

    fn text(&mut self, n: Node) {
        let text: String = n.descendants().filter(|t| t.is_text()).filter_map(|t| t.text()).collect();
        if text.trim().is_empty() {
            return;
        }
        let g = |k: &str| n.attribute(k).and_then(|v| v.parse::<f64>().ok());
        let size = g("font-size").unwrap_or(12.0) * UNIT;
        let bold = n.attribute("font-weight").is_some_and(|w| w == "bold" || w.parse::<i32>().is_ok_and(|v| v >= 600));
        // 글꼴: LOGFONT(92) + 자세한 이름 자리
        let mut f = vec![0u8; 4 + 320];
        f[0..4].copy_from_slice(&1u32.to_le_bytes());
        f[4..8].copy_from_slice(&(-(size.round() as i32)).to_le_bytes());
        f[20..24].copy_from_slice(&(if bold { 700i32 } else { 400 }).to_le_bytes());
        f[27] = 1; // 기본 글자 집합
        for (i, u) in "Malgun Gothic".encode_utf16().enumerate() {
            f[32 + i * 2..34 + i * 2].copy_from_slice(&u.to_le_bytes());
        }
        self.record(82, &f);
        self.ints(37, &[1]);
        let align = match n.attribute("text-anchor") {
            Some("middle") => 6,
            Some("end") => 2,
            _ => 0,
        };
        self.ints(22, &[24 | align]);
        self.ints(24, &[color(n.attribute("fill").unwrap_or("#000000")).unwrap_or(0)]);
        let units: Vec<u16> = text.encode_utf16().collect();
        let dx: Vec<i32> = text.chars().flat_map(|c| std::iter::once((super::layout::em(c) as f64 * size) as i32).chain(std::iter::repeat_n(0, c.len_utf16() - 1))).collect();
        let padded = (units.len() * 2).div_ceil(4) * 4;
        let [x, y] = self.at((g("x").unwrap_or(0.0), g("y").unwrap_or(0.0)));
        let scale = (2540.0 / 96.0 / UNIT) as f32;
        let mut d: Vec<u8> = Vec::new();
        [0i32, 0, -1, -1, 1].iter().for_each(|v| d.extend_from_slice(&v.to_le_bytes()));
        d.extend_from_slice(&scale.to_le_bytes());
        d.extend_from_slice(&scale.to_le_bytes());
        [x, y, units.len() as i32, 76, 0, 0, 0, -1, -1, 76 + padded as i32].iter().for_each(|v| d.extend_from_slice(&v.to_le_bytes()));
        units.iter().for_each(|u| d.extend_from_slice(&u.to_le_bytes()));
        d.resize(68 + padded, 0);
        dx.iter().for_each(|v| d.extend_from_slice(&v.to_le_bytes()));
        self.record(84, &d);
        self.ints(37, &[0x8000_000Du32 as i32]); // 시스템 글꼴
        self.ints(40, &[1]);
    }

    fn finish(self, w: f64, h: f64, vw: f64, vh: f64) -> Vec<u8> {
        let mut out: Vec<u8> = Vec::with_capacity(self.body.len() + 88);
        let mut put = |v: i32| out.extend_from_slice(&v.to_le_bytes());
        put(1);
        put(88);
        // 테두리 상자: 픽셀, 그리고 0.01mm
        [0, 0, vw.ceil() as i32 - 1, vh.ceil() as i32 - 1].into_iter().for_each(&mut put);
        [0, 0, (w * 2540.0 / 96.0) as i32, (h * 2540.0 / 96.0) as i32].into_iter().for_each(&mut put);
        put(0x464D_4520);
        put(0x0001_0000);
        put((self.body.len() + 88) as i32);
        put(self.count as i32);
        put(3); // 개체 자리 수 (0은 쓰지 않는다)
        put(0);
        put(0);
        put(0);
        [1920, 1080, 508, 286].into_iter().for_each(&mut put);
        out.extend_from_slice(&self.body);
        out
    }
}

/// #RRGGBB → 0x00BBGGRR. 없음이면 None
fn color(v: &str) -> Option<i32> {
    let n = i32::from_str_radix(v.strip_prefix('#').filter(|h| h.len() == 6)?, 16).ok()?;
    Some(((n & 0xFF) << 16) | (n & 0xFF00) | ((n >> 16) & 0xFF))
}

fn numbers(s: &str) -> Vec<f64> {
    s.split([',', ' ', '\n', '\t']).filter(|v| !v.is_empty()).filter_map(|v| v.parse().ok()).collect()
}

fn ellipse(cx: f64, cy: f64, rx: f64, ry: f64) -> Vec<Seg> {
    const K: f64 = 0.552_284_749_8;
    vec![
        Seg::Move((cx + rx, cy)),
        Seg::Curve((cx + rx, cy + ry * K), (cx + rx * K, cy + ry), (cx, cy + ry)),
        Seg::Curve((cx - rx * K, cy + ry), (cx - rx, cy + ry * K), (cx - rx, cy)),
        Seg::Curve((cx - rx, cy - ry * K), (cx - rx * K, cy - ry), (cx, cy - ry)),
        Seg::Curve((cx + rx * K, cy - ry), (cx + rx, cy - ry * K), (cx + rx, cy)),
        Seg::Close,
    ]
}

/// 경로: 절대 좌표 M · L · H · V · C · A · Z (우리가 만드는 SVG는 이것만 쓴다)
fn parse_path(d: &str) -> Option<Vec<Seg>> {
    let mut out = Vec::new();
    let mut here = (0.0, 0.0);
    let mut start = here;
    let mut rest = d.trim_start();
    while let Some(cmd) = rest.chars().next() {
        rest = &rest[cmd.len_utf8()..];
        let end = rest.find(|c: char| c.is_ascii_alphabetic() && c != 'e' && c != 'E').unwrap_or(rest.len());
        let v = numbers(&rest[..end]);
        rest = &rest[end..];
        match cmd {
            'M' | 'L' => {
                for (i, p) in v.chunks_exact(2).enumerate() {
                    here = (p[0], p[1]);
                    if cmd == 'M' && i == 0 {
                        start = here;
                        out.push(Seg::Move(here));
                    } else {
                        out.push(Seg::Line(here));
                    }
                }
            }
            'H' => v.iter().for_each(|&x| {
                here.0 = x;
                out.push(Seg::Line(here));
            }),
            'V' => v.iter().for_each(|&y| {
                here.1 = y;
                out.push(Seg::Line(here));
            }),
            'C' => {
                for p in v.chunks_exact(6) {
                    here = (p[4], p[5]);
                    out.push(Seg::Curve((p[0], p[1]), (p[2], p[3]), here));
                }
            }
            'A' => {
                for p in v.chunks_exact(7) {
                    let to = (p[5], p[6]);
                    arc(here, to, p[0], p[1], p[3] != 0.0, p[4] != 0.0, &mut out);
                    here = to;
                }
            }
            'Z' | 'z' => {
                out.push(Seg::Close);
                here = start;
            }
            c if c.is_whitespace() => {}
            _ => return None,
        }
    }
    Some(out)
}

/// 타원 호(기울지 않은 것) → 곡선들
fn arc(from: Pt, to: Pt, rx: f64, ry: f64, large: bool, sweep: bool, out: &mut Vec<Seg>) {
    if rx <= 0.0 || ry <= 0.0 || (from.0 - to.0).abs() + (from.1 - to.1).abs() < 1e-6 {
        out.push(Seg::Line(to));
        return;
    }
    // 반지름 1인 원으로 줄여 중심을 찾는다
    let (ax, ay, bx, by) = (from.0 / rx, from.1 / ry, to.0 / rx, to.1 / ry);
    let (dx, dy) = ((bx - ax) / 2.0, (by - ay) / 2.0);
    let half = (dx * dx + dy * dy).sqrt();
    let r = half.max(1.0);
    let off = (r * r - half * half).max(0.0).sqrt() / half.max(1e-9) * if large == sweep { -1.0 } else { 1.0 };
    let (cx, cy) = ((ax + bx) / 2.0 - dy * off, (ay + by) / 2.0 + dx * off);
    let a0 = (ay - cy).atan2(ax - cx);
    let mut sweep_angle = (by - cy).atan2(bx - cx) - a0;
    let turn = std::f64::consts::TAU;
    if sweep && sweep_angle < 0.0 {
        sweep_angle += turn;
    } else if !sweep && sweep_angle > 0.0 {
        sweep_angle -= turn;
    }
    let n = (sweep_angle.abs() / (turn / 4.0)).ceil().max(1.0) as usize;
    let step = sweep_angle / n as f64;
    let k = 4.0 / 3.0 * (step / 4.0).tan();
    let at = |a: f64, t: f64| ((cx + r * (a.cos() - t * a.sin())) * rx, (cy + r * (a.sin() + t * a.cos())) * ry);
    for i in 0..n {
        let (a, b) = (a0 + step * i as f64, a0 + step * (i + 1) as f64);
        out.push(Seg::Curve(at(a, k), at(b, -k), at(b, 0.0)));
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn convert_chart_svg_to_emf() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" width="200" height="100"><rect x="0" y="0" width="200" height="100" fill="#FFFFFF" stroke="#D9D9D9"/><path d="M100 50 L150 50 A50 50 0 0 1 100 100 Z" fill="#4472C4"/><text x="100" y="20" font-size="10.0" text-anchor="middle" fill="#404040" font-weight="bold">매출 A</text><circle cx="10" cy="10" r="3" fill="#ED7D31"/></svg>"##;
        let emf = super::from_svg(svg.as_bytes()).unwrap();
        assert_eq!(super::super::prepare::sniff(&emf), Some(("image/x-emf", "emf")));
        // 기록 길이의 합이 파일 길이와 맞고, 우리 EMF 해석기로 다시 그려진다
        let (mut p, mut n) = (0, 0);
        while p < emf.len() {
            p += u32::from_le_bytes(emf[p + 4..p + 8].try_into().unwrap()) as usize;
            n += 1;
        }
        assert_eq!((p, n), (emf.len(), u32::from_le_bytes(emf[52..56].try_into().unwrap())));
        let back = crate::formats::metafile::to_svg(&emf).unwrap();
        assert!(back.contains("매출 A") && back.to_uppercase().contains("#4472C4"), "{back}");
        assert!(super::from_svg(b"<svg xmlns='http://www.w3.org/2000/svg' width='5' height='5'><foreignObject/></svg>").is_none());
    }
}
