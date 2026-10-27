//! 새 주석 사전과 모양 스트림 (형광펜 · 밑줄 · 취소선 · 물결선 · 메모 · 글상자 · 펜 · 선 · 사각형 · 타원 · 다각형 · 도장 · 링크 · 가리기 표시 · 삽입 표시)

use super::draw::{n, pdf_date, Draw};
use super::font::FontBook;
use super::object::{nums, Dict, Obj};
use super::write::Store;
use super::{NewAnnot, Rect, Rgb};

const BLACK: Rgb = [0.0, 0.0, 0.0];

fn bbox_of(pts: impl Iterator<Item = (f64, f64)>, pad: f64) -> Option<Rect> {
    let mut r: Option<Rect> = None;
    for (x, y) in pts {
        r = Some(match r {
            None => [x, y, x, y],
            Some(r) => [r[0].min(x), r[1].min(y), r[2].max(x), r[3].max(y)],
        });
    }
    r.map(|r| [r[0] - pad, r[1] - pad, r[2] + pad, r[3] + pad])
}

fn pairs(v: &[f64]) -> impl Iterator<Item = (f64, f64)> + '_ {
    v.chunks(2).filter(|c| c.len() == 2).map(|c| (c[0], c[1]))
}

fn norm(r: Rect) -> Rect {
    [r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3])]
}

/// 쪽 참조 목록 (링크 대상)
pub struct Ctx<'a> {
    pub page: Obj,
    pub pages: &'a [Obj],
    /// 화면 id → 이미 만든 주석 참조 (답글)
    pub ids: &'a std::collections::HashMap<String, Obj>,
}

/// 주석 사전을 만든다. 모양 스트림은 store 에 넣는다.
pub fn build(store: &mut Store, book: &mut FontBook, a: &NewAnnot, ctx: &Ctx) -> Option<Dict> {
    let color = a.color.unwrap_or(match a.kind.as_str() {
        "highlight" => [1.0, 0.9, 0.0],
        "note" => [1.0, 0.85, 0.2],
        "redact" => [0.8, 0.0, 0.0],
        _ => [0.9, 0.1, 0.1],
    });
    let opacity = a.opacity.unwrap_or(1.0).clamp(0.0, 1.0);
    let width = if a.width > 0.0 { a.width } else { 1.0 };
    let now = pdf_date();
    let mut d = Dict::new().with("Type", Obj::name("Annot"));
    let subtype;
    let rect: Rect;
    let mut draw = Draw::new();
    let mut matrix = None;
    let mut ap_bbox: Option<Rect> = None;
    match a.kind.as_str() {
        "highlight" | "underline" | "strikeout" | "squiggly" => {
            subtype = match a.kind.as_str() {
                "highlight" => "Highlight",
                "underline" => "Underline",
                "strikeout" => "StrikeOut",
                _ => "Squiggly",
            };
            if a.quads.len() < 8 {
                return None;
            }
            rect = bbox_of(pairs(&a.quads), 1.0)?;
            d.set("QuadPoints", nums(&a.quads));
            draw.alpha(opacity, opacity, subtype == "Highlight");
            for q in a.quads.chunks(8).filter(|q| q.len() == 8) {
                // 왼위 · 오위 · 왼아래 · 오아래
                let (ul, ur, ll, lr) = ((q[0], q[1]), (q[2], q[3]), (q[4], q[5]), (q[6], q[7]));
                let h = ((ul.0 - ll.0).powi(2) + (ul.1 - ll.1).powi(2)).sqrt().max(1.0);
                match subtype {
                    "Highlight" => {
                        draw.fill_color(color);
                        draw.poly_path(&[ll.0, ll.1, lr.0, lr.1, ur.0, ur.1, ul.0, ul.1], true);
                        draw.raw("f");
                    }
                    "Underline" | "StrikeOut" => {
                        let t = if subtype == "Underline" { 0.08 } else { 0.45 };
                        let (x1, y1) = (ll.0 + (ul.0 - ll.0) * t, ll.1 + (ul.1 - ll.1) * t);
                        let (x2, y2) = (lr.0 + (ur.0 - lr.0) * t, lr.1 + (ur.1 - lr.1) * t);
                        draw.stroke_color(color);
                        draw.line_width((h / 14.0).max(0.6));
                        draw.raw(&format!("{} {} m {} {} l S", n(x1), n(y1), n(x2), n(y2)));
                    }
                    _ => {
                        // 물결: 아래 가장자리를 따라 지그재그
                        let len = ((lr.0 - ll.0).powi(2) + (lr.1 - ll.1).powi(2)).sqrt();
                        let (ux, uy) = if len > 0.0 { ((lr.0 - ll.0) / len, (lr.1 - ll.1) / len) } else { (1.0, 0.0) };
                        let (nx, ny) = (-uy, ux);
                        let step = (h / 6.0).max(1.5);
                        let amp = step * 0.6;
                        let mut pts = Vec::new();
                        let mut s = 0.0;
                        let mut up = true;
                        while s <= len {
                            let off = if up { amp } else { 0.0 } + h * 0.03;
                            pts.extend_from_slice(&[ll.0 + ux * s + nx * off, ll.1 + uy * s + ny * off]);
                            s += step;
                            up = !up;
                        }
                        draw.stroke_color(color);
                        draw.line_width((h / 18.0).max(0.5));
                        draw.poly_path(&pts, false);
                        draw.raw("S");
                    }
                }
            }
        }
        "note" => {
            subtype = "Text";
            let r = a.rect?;
            rect = [r[0], r[1], r[0] + 20.0, r[1] + 20.0];
            d.set("Name", Obj::name(if a.icon.is_empty() { "Comment" } else { &a.icon }));
            d.set("Open", false);
            // 말풍선 아이콘
            let (x, y) = (rect[0], rect[1]);
            draw.alpha(opacity, opacity, false);
            draw.fill_color(color);
            draw.stroke_color([color[0] * 0.6, color[1] * 0.6, color[2] * 0.6]);
            draw.line_width(1.0);
            draw.raw(&format!(
                "{} {} m {} {} l {} {} l {} {} l {} {} l {} {} l {} {} l h B",
                n(x + 1.0),
                n(y + 19.0),
                n(x + 19.0),
                n(y + 19.0),
                n(x + 19.0),
                n(y + 6.0),
                n(x + 9.0),
                n(y + 6.0),
                n(x + 4.0),
                n(y + 1.0),
                n(x + 5.0),
                n(y + 6.0),
                n(x + 1.0),
                n(y + 6.0)
            ));
            draw.stroke_color([0.3, 0.3, 0.3]);
            draw.line_width(0.8);
            for k in 0..3 {
                let yy = y + 15.0 - k as f64 * 3.0;
                draw.raw(&format!("{} {} m {} {} l S", n(x + 4.0), n(yy), n(x + 16.0), n(yy)));
            }
            if !a.state.is_empty() {
                d.set("State", Obj::name(&a.state));
                d.set("StateModel", Obj::str("Review"));
            }
        }
        "freetext" => {
            subtype = "FreeText";
            let r = norm(a.rect?);
            rect = r;
            let size = if a.font_size > 0.0 { a.font_size } else { 12.0 };
            let tc = a.text_color.unwrap_or(BLACK);
            let family = if a.font.is_empty() { "맑은 고딕" } else { &a.font };
            let rot = a.rotation.rem_euclid(360);
            // 화면에서 바로 선 상자: 회전한 쪽이면 가로세로를 바꿔 그리고 행렬로 돌린다
            let (w, h) = if rot == 90 || rot == 270 { (r[3] - r[1], r[2] - r[0]) } else { (r[2] - r[0], r[3] - r[1]) };
            let local: Rect = [0.0, 0.0, w, h];
            matrix = Some(match rot {
                90 => [0.0, 1.0, -1.0, 0.0, r[2], r[1]],
                180 => [-1.0, 0.0, 0.0, -1.0, r[2], r[3]],
                270 => [0.0, -1.0, 1.0, 0.0, r[0], r[3]],
                _ => [1.0, 0.0, 0.0, 1.0, r[0], r[1]],
            });
            ap_bbox = Some(local);
            draw.alpha(opacity, opacity, false);
            if let Some(f) = a.fill {
                draw.fill_color(f);
                draw.rect_path(local);
                draw.raw("f");
            }
            let bw = if a.color.is_some() { a.width.max(0.0) } else { 0.0 };
            if bw > 0.0 {
                draw.stroke_color(color);
                draw.line_width(bw);
                draw.dash(&a.dash);
                draw.rect_path([bw / 2.0, bw / 2.0, w - bw / 2.0, h - bw / 2.0]);
                draw.raw("S");
                draw.raw("[] 0 d");
            }
            let pad = 2.0 + bw;
            let lh = size * 1.2;
            let mut y = h - pad - size * 0.88;
            draw.raw(&format!("{} {} {} {} re W n", n(0.0), n(0.0), n(w), n(h)));
            for line in a.text.split('\n') {
                let x = match a.align {
                    1 => w / 2.0,
                    2 => w - pad,
                    _ => pad,
                };
                draw.text_line(store, book, family, a.bold, false, size, x, y, a.align, line, tc);
                y -= lh;
            }
            let hex = |c: Rgb| format!("#{:02x}{:02x}{:02x}", (c[0] * 255.0) as u8, (c[1] * 255.0) as u8, (c[2] * 255.0) as u8);
            d.set("DA", Obj::str(&format!("/Helv {} Tf {} {} {} rg", n(size), n(tc[0]), n(tc[1]), n(tc[2]))));
            d.set("DS", Obj::text(&format!("font: {}pt '{}'; text-align:{}; color:{}", n(size), family, ["left", "center", "right"][a.align.min(2) as usize], hex(tc))));
            d.set("Q", a.align as i64);
            let body: String = a.contents_or_text().split('\n').map(|l| format!("<p>{}</p>", xml_escape(l))).collect();
            d.set("RC", Obj::text(&format!("<?xml version=\"1.0\"?><body xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:xfa=\"http://www.xfa.org/schema/xfa-data/1.0/\" xfa:APIVersion=\"Acrobat:11.0.0\" xfa:spec=\"2.0.2\" style=\"font-size:{}pt;text-align:{};color:{};font-family:'{}'\">{}</body>", n(size), ["left", "center", "right"][a.align.min(2) as usize], hex(tc), family, body)));
            if let Some(f) = a.fill {
                d.set("C", nums(&f));
            }
            d.set("BS", Dict::new().with("W", bw));
            if rot != 0 {
                d.set("Rotate", rot);
            }
            if a.contents.is_empty() {
                d.set("Contents", Obj::text(&a.text));
            }
        }
        "ink" => {
            subtype = "Ink";
            rect = bbox_of(a.paths.iter().flat_map(|p| pairs(p)), width / 2.0 + 1.0)?;
            d.set("InkList", Obj::Array(a.paths.iter().map(|p| nums(p)).collect()));
            d.set("BS", Dict::new().with("W", width));
            draw.alpha(opacity, opacity, false);
            draw.stroke_color(color);
            draw.line_width(width);
            draw.raw("1 J 1 j");
            for p in &a.paths {
                draw.smooth_path(p);
                draw.raw("S");
            }
        }
        "line" => {
            subtype = "Line";
            if a.points.len() < 4 {
                return None;
            }
            let p = &a.points[..4];
            let ends = a.line_ends.clone().unwrap_or_else(|| ["None".into(), "None".into()]);
            let head = (width * 4.0).max(6.0);
            rect = bbox_of(pairs(p), head + width)?;
            d.set("L", nums(p));
            d.set("LE", vec![Obj::name(&ends[0]), Obj::name(&ends[1])]);
            d.set("BS", Dict::new().with("W", width));
            if let Some(f) = a.fill {
                d.set("IC", nums(&f));
            }
            draw.alpha(opacity, opacity, false);
            draw.stroke_color(color);
            draw.fill_color(a.fill.unwrap_or(color));
            draw.line_width(width);
            draw.dash(&a.dash);
            draw.raw(&format!("{} {} m {} {} l S", n(p[0]), n(p[1]), n(p[2]), n(p[3])));
            draw.raw("[] 0 d");
            line_end(&mut draw, &ends[0], (p[2], p[3]), (p[0], p[1]), head);
            line_end(&mut draw, &ends[1], (p[0], p[1]), (p[2], p[3]), head);
            if !a.text.is_empty() {
                // 길이 재기 글자: 선 가운데 위
                let size = if a.font_size > 0.0 { a.font_size } else { 9.0 };
                let (mx, my) = ((p[0] + p[2]) / 2.0, (p[1] + p[3]) / 2.0);
                let ang = (p[3] - p[1]).atan2(p[2] - p[0]);
                let ang = if ang.abs() > std::f64::consts::FRAC_PI_2 { ang + std::f64::consts::PI } else { ang };
                draw.raw("q");
                draw.raw(&format!("{} {} {} {} {} {} cm", n(ang.cos()), n(ang.sin()), n(-ang.sin()), n(ang.cos()), n(mx), n(my)));
                draw.text_line(store, book, "맑은 고딕", false, false, size, 0.0, width + 1.5, 1, &a.text, color);
                draw.raw("Q");
                d.set("Cap", true);
                d.set("CP", Obj::name("Top"));
            }
        }
        "square" | "circle" | "redact" => {
            subtype = match a.kind.as_str() {
                "square" => "Square",
                "circle" => "Circle",
                _ => "Redact",
            };
            let r = norm(a.rect.or_else(|| bbox_of(pairs(&a.quads), 0.0))?);
            rect = r;
            let inset = width / 2.0;
            let inner = [r[0] + inset, r[1] + inset, r[2] - inset, r[3] - inset];
            if subtype == "Redact" {
                if !a.quads.is_empty() {
                    d.set("QuadPoints", nums(&a.quads));
                }
                d.set("IC", nums(&a.fill.unwrap_or(BLACK)));
                if !a.overlay.is_empty() {
                    d.set("OverlayText", Obj::text(&a.overlay));
                }
                // 표시 상태: 빨간 테두리
                draw.stroke_color(color);
                draw.line_width(1.0);
                draw.rect_path(inner);
                draw.raw("S");
            } else {
                d.set("BS", Dict::new().with("W", width).with("S", Obj::name(if a.dash.is_some() { "D" } else { "S" })));
                if let Some(f) = a.fill {
                    d.set("IC", nums(&f));
                }
                draw.alpha(opacity, opacity, false);
                draw.stroke_color(color);
                draw.line_width(width);
                draw.dash(&a.dash);
                if let Some(f) = a.fill {
                    draw.fill_color(f);
                }
                if subtype == "Square" {
                    draw.rect_path(inner);
                } else {
                    draw.ellipse_path(inner);
                }
                draw.raw(if a.fill.is_some() { "B" } else { "S" });
            }
        }
        "polygon" | "polyline" => {
            subtype = if a.kind == "polygon" { "Polygon" } else { "PolyLine" };
            rect = bbox_of(pairs(&a.points), width + 1.0)?;
            d.set("Vertices", nums(&a.points));
            d.set("BS", Dict::new().with("W", width));
            if let Some(f) = a.fill {
                d.set("IC", nums(&f));
            }
            draw.alpha(opacity, opacity, false);
            draw.stroke_color(color);
            draw.line_width(width);
            draw.dash(&a.dash);
            draw.raw("1 j");
            if let Some(f) = a.fill.filter(|_| subtype == "Polygon") {
                draw.fill_color(f);
                draw.poly_path(&a.points, true);
                draw.raw("B");
            } else {
                draw.poly_path(&a.points, subtype == "Polygon");
                draw.raw("S");
            }
            if !a.text.is_empty() && a.points.len() >= 4 {
                // 넓이 재기 글자: 가운데
                let count = (a.points.len() / 2) as f64;
                let cx = a.points.iter().step_by(2).sum::<f64>() / count;
                let cy = a.points.iter().skip(1).step_by(2).sum::<f64>() / count;
                let size = if a.font_size > 0.0 { a.font_size } else { 9.0 };
                draw.text_line(store, book, "맑은 고딕", false, false, size, cx, cy - size * 0.35, 1, &a.text, color);
            }
        }
        "stamp" => {
            subtype = "Stamp";
            let r = norm(a.rect?);
            rect = r;
            draw.alpha(opacity, opacity, false);
            if let Some(img) = &a.image {
                draw.image(store, img, r)?;
                d.set("Name", Obj::name(if a.icon.is_empty() { "Image" } else { &a.icon }));
            } else {
                // 글자 도장: 둥근 테두리 + 글자
                let (w, h) = (r[2] - r[0], r[3] - r[1]);
                let lw = (h / 14.0).max(1.5);
                draw.stroke_color(color);
                draw.line_width(lw);
                let rr = (h * 0.18).min(w / 4.0);
                let (x0, y0, x1, y1) = (r[0] + lw, r[1] + lw, r[2] - lw, r[3] - lw);
                draw.raw(&format!(
                    "{} {} m {} {} l {} {} {} {} {} {} c {} {} l {} {} {} {} {} {} c {} {} l {} {} {} {} {} {} c {} {} l {} {} {} {} {} {} c h S",
                    n(x0 + rr), n(y0), n(x1 - rr), n(y0), n(x1), n(y0), n(x1), n(y0), n(x1), n(y0 + rr), n(x1), n(y1 - rr), n(x1), n(y1), n(x1), n(y1), n(x1 - rr), n(y1),
                    n(x0 + rr), n(y1), n(x0), n(y1), n(x0), n(y1), n(x0), n(y1 - rr), n(x0), n(y0 + rr), n(x0), n(y0), n(x0), n(y0), n(x0 + rr), n(y0)
                ));
                let family = if a.font.is_empty() { "맑은 고딕" } else { &a.font };
                let lines: Vec<&str> = a.text.split('\n').collect();
                let mut size = if a.font_size > 0.0 { a.font_size } else { (h - lw * 4.0) / (lines.len() as f64 * 1.15) };
                // 너비에 맞게 줄인다
                let widest = lines.iter().map(|l| book.measure(store, family, true, l, size)).fold(0.0, f64::max);
                if widest > w - lw * 6.0 && widest > 0.0 {
                    size *= (w - lw * 6.0) / widest;
                }
                let total = lines.len() as f64 * size * 1.15;
                let mut y = r[1] + (h + total) / 2.0 - size * 0.95;
                for l in &lines {
                    draw.text_line(store, book, family, true, false, size, (r[0] + r[2]) / 2.0, y, 1, l, color);
                    y -= size * 1.15;
                }
                d.set("Name", Obj::name(if a.icon.is_empty() { "Draft" } else { &a.icon }));
            }
        }
        "caret" => {
            subtype = "Caret";
            let r = norm(a.rect?);
            rect = r;
            draw.alpha(opacity, opacity, false);
            draw.fill_color(color);
            let (cx, w, h) = ((r[0] + r[2]) / 2.0, r[2] - r[0], r[3] - r[1]);
            draw.raw(&format!("{} {} m {} {} {} {} {} {} c {} {} {} {} {} {} c h f", n(r[0]), n(r[1]), n(cx - w * 0.1), n(r[1] + h * 0.3), n(cx), n(r[1] + h * 0.6), n(cx), n(r[3]), n(cx), n(r[1] + h * 0.6), n(cx + w * 0.1), n(r[1] + h * 0.3), n(r[2]), n(r[1])));
            d.set("Sy", Obj::name("None"));
        }
        "link" => {
            subtype = "Link";
            rect = norm(a.rect?);
            d.set("Border", vec![Obj::Int(0), Obj::Int(0), Obj::Int(0)]);
            d.set("H", Obj::name("I"));
            if !a.uri.is_empty() {
                d.set("A", Dict::new().with("S", Obj::name("URI")).with("URI", Obj::str(&a.uri)));
            } else if let Some(p) = a.dest_page.and_then(|i| ctx.pages.get(i)) {
                d.set("Dest", vec![p.clone(), Obj::name("XYZ"), Obj::Null, Obj::Null, Obj::Null]);
            }
            if a.color.is_some() {
                d.set("Border", vec![Obj::Int(0), Obj::Int(0), Obj::from(width)]);
                d.set("C", nums(&color));
            }
        }
        _ => return None,
    }
    d.set("Subtype", Obj::name(subtype));
    d.set("Rect", nums(&rect));
    d.set("P", ctx.page.clone());
    d.set("M", Obj::str(&now));
    d.set("F", if a.print == Some(false) { 0 } else { 4 });
    if subtype != "Link" {
        d.set("NM", Obj::str(&format!("omnidoc-{}", if a.id.is_empty() { now.clone() } else { a.id.clone() })));
        d.set("CreationDate", Obj::str(&now));
        if subtype != "FreeText" {
            d.set("C", nums(&color));
        }
        if opacity < 1.0 {
            d.set("CA", opacity);
        }
        if !a.contents.is_empty() {
            d.set("Contents", Obj::text(&a.contents));
        }
        if !a.author.is_empty() {
            d.set("T", Obj::text(&a.author));
        }
        if !a.subject.is_empty() {
            d.set("Subj", Obj::text(&a.subject));
        }
        if !a.irt.is_empty() {
            if let Some(r) = ctx.ids.get(&a.irt) {
                d.set("IRT", r.clone());
                d.set("RT", Obj::name("R"));
            }
        }
        if !draw.ops.is_empty() {
            let bbox = ap_bbox.unwrap_or(rect);
            let ap = store.add(draw.form(bbox, matrix));
            d.set("AP", Dict::new().with("N", ap));
        }
    }
    Some(d)
}

impl NewAnnot {
    fn contents_or_text(&self) -> &str {
        if self.text.is_empty() {
            &self.contents
        } else {
            &self.text
        }
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// 선 끝 모양 (from → at 방향)
fn line_end(d: &mut Draw, kind: &str, from: (f64, f64), at: (f64, f64), size: f64) {
    let (dx, dy) = (at.0 - from.0, at.1 - from.1);
    let len = (dx * dx + dy * dy).sqrt();
    if len == 0.0 {
        return;
    }
    let (ux, uy) = (dx / len, dy / len);
    let (nx, ny) = (-uy, ux);
    let back = (at.0 - ux * size, at.1 - uy * size);
    let half = size * 0.45;
    match kind {
        "OpenArrow" | "ClosedArrow" => {
            let p1 = (back.0 + nx * half, back.1 + ny * half);
            let p2 = (back.0 - nx * half, back.1 - ny * half);
            d.raw(&format!("{} {} m {} {} l {} {} l", n(p1.0), n(p1.1), n(at.0), n(at.1), n(p2.0), n(p2.1)));
            d.raw(if kind == "ClosedArrow" { "h B" } else { "S" });
        }
        "Circle" => {
            let r = size * 0.35;
            d.ellipse_path([at.0 - r, at.1 - r, at.0 + r, at.1 + r]);
            d.raw("B");
        }
        "Square" => {
            let r = size * 0.35;
            d.rect_path([at.0 - r, at.1 - r, at.0 + r, at.1 + r]);
            d.raw("B");
        }
        "Diamond" => {
            let r = size * 0.45;
            d.raw(&format!("{} {} m {} {} l {} {} l {} {} l h B", n(at.0 + ux * r), n(at.1 + uy * r), n(at.0 + nx * r), n(at.1 + ny * r), n(at.0 - ux * r), n(at.1 - uy * r), n(at.0 - nx * r), n(at.1 - ny * r)));
        }
        "Butt" => {
            let r = size * 0.45;
            d.raw(&format!("{} {} m {} {} l S", n(at.0 + nx * r), n(at.1 + ny * r), n(at.0 - nx * r), n(at.1 - ny * r)));
        }
        _ => {}
    }
}
