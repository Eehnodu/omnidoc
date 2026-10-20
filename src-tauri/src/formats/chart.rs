//! Office 차트(DrawingML chart, c:chartSpace) → SVG.
//!
//! 파일에 함께 저장된 데이터(캐시)로 막대 · 가로 막대 · 꺾은선 · 영역 · 원 · 도넛 · 분산형을 그린다.
//! 제목 · 범례 · 축 눈금 · 격자선을 넣고, 계열 색은 파일에 적힌 색(없으면 Office 기본 색)을 쓴다.

use roxmltree::{Document, Node};
use std::fmt::Write as _;

const C: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

/// Office 기본 계열 색
const PALETTE: [&str; 10] = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E", "#636363", "#997300"];

struct Series {
    name: String,
    cats: Vec<String>,
    vals: Vec<Option<f64>>,
    xs: Vec<Option<f64>>,
    color: Option<String>,
}

struct Plot {
    kind: String,
    horizontal: bool,
    grouping: String,
    series: Vec<Series>,
    hole: f64,
}

fn cchild<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.has_tag_name((C, name)))
}

fn val_attr<'a>(n: Option<Node<'a, '_>>) -> Option<&'a str> {
    n.and_then(|n| n.attribute("val"))
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// 캐시된 점들 (idx 순서)
fn points(n: Option<Node>) -> Vec<(usize, String)> {
    let Some(n) = n else { return vec![] };
    let mut out: Vec<(usize, String)> = n
        .descendants()
        .filter(|c| c.has_tag_name((C, "pt")))
        .filter_map(|pt| {
            let idx = pt.attribute("idx")?.parse().ok()?;
            let v = cchild(pt, "v")?.text().unwrap_or("").to_string();
            Some((idx, v))
        })
        .collect();
    out.sort_by_key(|(i, _)| *i);
    out
}

fn count(n: Option<Node>) -> usize {
    n.and_then(|n| n.descendants().find(|c| c.has_tag_name((C, "ptCount"))))
        .and_then(|c| c.attribute("val"))
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

fn dense<T: Clone>(pts: Vec<(usize, T)>, n: usize, empty: T) -> Vec<T> {
    let len = n.max(pts.last().map(|(i, _)| i + 1).unwrap_or(0));
    let mut out = vec![empty; len];
    for (i, v) in pts {
        if i < len {
            out[i] = v;
        }
    }
    out
}

fn text_of(n: Option<Node>) -> String {
    let Some(n) = n else { return String::new() };
    if let Some(v) = n.descendants().find(|c| c.has_tag_name((C, "v"))) {
        return v.text().unwrap_or("").to_string();
    }
    n.descendants().filter(|c| c.has_tag_name((A, "t"))).filter_map(|t| t.text()).collect::<Vec<_>>().join("")
}

fn series_color(ser: Node, theme: &dyn Fn(Node) -> Option<String>) -> Option<String> {
    let sppr = cchild(ser, "spPr")?;
    let fill = sppr.children().find(|c| c.has_tag_name((A, "solidFill"))).or_else(|| {
        sppr.children().find(|c| c.has_tag_name((A, "ln"))).and_then(|l| l.children().find(|c| c.has_tag_name((A, "solidFill"))))
    })?;
    theme(fill)
}

fn parse_series(ser: Node, theme: &dyn Fn(Node) -> Option<String>) -> Series {
    let cat = cchild(ser, "cat").or_else(|| cchild(ser, "xVal"));
    let val = cchild(ser, "val").or_else(|| cchild(ser, "yVal"));
    let n = count(val).max(count(cat));
    let cats = dense(points(cat), n, String::new());
    let vals = dense(points(val).into_iter().map(|(i, v)| (i, v.trim().parse::<f64>().ok())).collect(), n, None);
    let xs = dense(points(cchild(ser, "xVal")).into_iter().map(|(i, v)| (i, v.trim().parse::<f64>().ok())).collect(), n, None);
    Series { name: text_of(cchild(ser, "tx")), cats, vals, xs, color: series_color(ser, theme) }
}

/// 보기 좋은 눈금 (최소, 최대, 간격)
fn nice_axis(min: f64, max: f64) -> (f64, f64, f64) {
    let (mut lo, mut hi) = (min.min(0.0), max.max(0.0));
    if (hi - lo).abs() < 1e-9 {
        hi = lo + 1.0;
    }
    let raw = (hi - lo) / 5.0;
    let mag = 10f64.powf(raw.log10().floor());
    let step = [1.0, 2.0, 2.5, 5.0, 10.0].iter().map(|m| m * mag).find(|s| *s >= raw).unwrap_or(raw);
    lo = (lo / step).floor() * step;
    hi = (hi / step).ceil() * step;
    (lo, hi, step)
}

fn fmt_num(v: f64) -> String {
    if (v - v.round()).abs() < 1e-9 {
        format!("{}", v.round() as i64)
    } else {
        let s = format!("{v:.2}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

/// 차트 XML → SVG (w · h는 px)
pub(crate) fn to_svg(xml: &str, w: f64, h: f64, theme: &dyn Fn(Node) -> Option<String>) -> Option<String> {
    let doc = Document::parse(xml).ok()?;
    let chart = doc.descendants().find(|n| n.has_tag_name((C, "chart")))?;
    let plot_area = cchild(chart, "plotArea")?;
    let title = cchild(chart, "title").map(|t| text_of(cchild(t, "tx").or(Some(t)))).filter(|t| !t.is_empty());
    let deleted = val_attr(cchild(chart, "autoTitleDeleted")) == Some("1");

    let mut plots = Vec::new();
    for p in plot_area.children().filter(|c| c.is_element() && c.tag_name().namespace() == Some(C) && c.tag_name().name().ends_with("Chart")) {
        let kind = p.tag_name().name().trim_end_matches("Chart").trim_end_matches("3D").to_string();
        let series: Vec<Series> = p.children().filter(|c| c.has_tag_name((C, "ser"))).map(|s| parse_series(s, theme)).collect();
        plots.push(Plot {
            horizontal: val_attr(cchild(p, "barDir")) == Some("bar"),
            grouping: val_attr(cchild(p, "grouping")).unwrap_or("clustered").to_string(),
            hole: val_attr(cchild(p, "holeSize")).and_then(|v| v.parse::<f64>().ok()).unwrap_or(50.0) / 100.0,
            kind,
            series,
        });
    }
    if plots.is_empty() {
        return None;
    }
    let legend = cchild(chart, "legend").map(|l| val_attr(cchild(l, "legendPos")).unwrap_or("r").to_string());

    let mut out = String::new();
    let font = (h / 22.0).clamp(8.0, 14.0);
    let _ = write!(out, r##"<rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF" stroke="#D9D9D9"/>"##);
    let mut top = 6.0;
    if let (Some(t), false) = (&title, deleted) {
        let _ = write!(out, r##"<text x="{}" y="{}" font-size="{:.1}" text-anchor="middle" fill="#404040" font-weight="bold">{}</text>"##, w / 2.0, top + font * 1.3, font * 1.3, esc(t));
        top += font * 2.2;
    }

    // 범례 항목: 원형이면 항목(분류), 아니면 계열
    let first = &plots[0];
    let pie = matches!(first.kind.as_str(), "pie" | "doughnut" | "ofPie");
    let color_of = |i: usize, s: &Series| s.color.clone().unwrap_or_else(|| PALETTE[i % PALETTE.len()].to_string());
    let entries: Vec<(String, String)> = if pie {
        let s = first.series.first();
        s.map(|s| s.cats.iter().enumerate().map(|(i, c)| (c.clone(), PALETTE[i % PALETTE.len()].to_string())).collect()).unwrap_or_default()
    } else {
        plots.iter().flat_map(|p| p.series.iter()).enumerate().map(|(i, s)| (if s.name.is_empty() { format!("계열 {}", i + 1) } else { s.name.clone() }, color_of(i, s))).collect()
    };
    let (mut left, mut right, mut bottom) = (8.0, w - 8.0, h - 8.0);
    if let Some(pos) = &legend {
        let item_w = entries.iter().map(|(n, _)| n.chars().count() as f64 * font * 0.6 + font * 2.0).fold(0.0, f64::max);
        match pos.as_str() {
            "b" | "t" => {
                let y = if pos == "b" { h - font * 1.2 } else { top + font };
                let total: f64 = entries.iter().map(|(n, _)| n.chars().count() as f64 * font * 0.6 + font * 2.2).sum();
                let mut x = (w - total) / 2.0;
                for (name, color) in &entries {
                    let _ = write!(out, r##"<rect x="{x:.1}" y="{:.1}" width="{:.1}" height="{:.1}" fill="{color}"/><text x="{:.1}" y="{y:.1}" font-size="{font:.1}" fill="#404040">{}</text>"##, y - font * 0.8, font * 0.8, font * 0.8, x + font, esc(name));
                    x += name.chars().count() as f64 * font * 0.6 + font * 2.2;
                }
                if pos == "b" {
                    bottom -= font * 2.0;
                } else {
                    top += font * 2.0;
                }
            }
            _ => {
                let x = w - item_w - 6.0;
                for (k, (name, color)) in entries.iter().enumerate() {
                    let y = top + h * 0.3 + k as f64 * font * 1.5;
                    let _ = write!(out, r##"<rect x="{x:.1}" y="{:.1}" width="{:.1}" height="{:.1}" fill="{color}"/><text x="{:.1}" y="{y:.1}" font-size="{font:.1}" fill="#404040">{}</text>"##, y - font * 0.8, font * 0.8, font * 0.8, x + font, esc(name));
                }
                right = x - 8.0;
            }
        }
    }
    let _ = &mut left;

    if pie {
        let s = first.series.first()?;
        let total: f64 = s.vals.iter().flatten().filter(|v| **v > 0.0).sum();
        if total <= 0.0 {
            return Some(wrap(&out, w, h));
        }
        let (cx, cy) = ((left + right) / 2.0, (top + bottom) / 2.0);
        let r = ((right - left).min(bottom - top) / 2.0 - 4.0).max(4.0);
        let hole = if first.kind == "doughnut" { r * first.hole } else { 0.0 };
        let mut a = -std::f64::consts::FRAC_PI_2;
        for (i, v) in s.vals.iter().enumerate() {
            let v = v.unwrap_or(0.0).max(0.0);
            if v == 0.0 {
                continue;
            }
            let da = v / total * std::f64::consts::TAU;
            let (a0, a1) = (a, a + da);
            let large = if da > std::f64::consts::PI { 1 } else { 0 };
            let (x0, y0, x1, y1) = (cx + r * a0.cos(), cy + r * a0.sin(), cx + r * a1.cos(), cy + r * a1.sin());
            let color = PALETTE[i % PALETTE.len()];
            let d = if hole > 0.0 {
                let (ix0, iy0, ix1, iy1) = (cx + hole * a1.cos(), cy + hole * a1.sin(), cx + hole * a0.cos(), cy + hole * a0.sin());
                format!("M{x0:.1} {y0:.1} A{r:.1} {r:.1} 0 {large} 1 {x1:.1} {y1:.1} L{ix0:.1} {iy0:.1} A{hole:.1} {hole:.1} 0 {large} 0 {ix1:.1} {iy1:.1} Z")
            } else if da >= std::f64::consts::TAU - 1e-6 {
                format!("M{:.1} {cy:.1} a{r:.1} {r:.1} 0 1 0 {:.1} 0 a{r:.1} {r:.1} 0 1 0 {:.1} 0 Z", cx - r, 2.0 * r, -2.0 * r)
            } else {
                format!("M{cx:.1} {cy:.1} L{x0:.1} {y0:.1} A{r:.1} {r:.1} 0 {large} 1 {x1:.1} {y1:.1} Z")
            };
            let _ = write!(out, r##"<path d="{d}" fill="{color}" stroke="#FFFFFF" stroke-width="1"/>"##);
            a = a1;
        }
        return Some(wrap(&out, w, h));
    }

    // 축이 있는 차트: 값 범위
    let stacked = |p: &Plot| p.grouping == "stacked" || p.grouping == "percentStacked";
    let mut vmin = f64::MAX;
    let mut vmax = f64::MIN;
    let ncat = plots.iter().flat_map(|p| p.series.iter()).map(|s| s.vals.len()).max().unwrap_or(0);
    for p in &plots {
        if p.grouping == "percentStacked" {
            vmin = vmin.min(0.0);
            vmax = vmax.max(100.0);
            continue;
        }
        for i in 0..ncat {
            if stacked(p) {
                let pos: f64 = p.series.iter().map(|s| s.vals.get(i).copied().flatten().unwrap_or(0.0).max(0.0)).sum();
                let neg: f64 = p.series.iter().map(|s| s.vals.get(i).copied().flatten().unwrap_or(0.0).min(0.0)).sum();
                vmax = vmax.max(pos);
                vmin = vmin.min(neg);
            } else {
                for s in &p.series {
                    if let Some(v) = s.vals.get(i).copied().flatten() {
                        vmax = vmax.max(v);
                        vmin = vmin.min(v);
                    }
                }
            }
        }
    }
    if vmin > vmax {
        return Some(wrap(&out, w, h));
    }
    let (lo, hi, step) = nice_axis(vmin, vmax);
    let horizontal = first.horizontal;
    let label_w = font * 0.6 * [fmt_num(lo), fmt_num(hi)].iter().map(|s| s.len()).max().unwrap_or(1) as f64 + 6.0;
    let cat_labels: Vec<String> = plots.iter().flat_map(|p| p.series.first()).map(|s| s.cats.clone()).next().unwrap_or_default();
    let cat_w = font * 0.6 * cat_labels.iter().map(|c| c.chars().count()).max().unwrap_or(1) as f64 + 6.0;
    let (px0, px1, py0, py1) = if horizontal {
        (left + cat_w, right, top + 4.0, bottom - font * 1.6)
    } else {
        (left + label_w, right, top + 4.0, bottom - font * 1.8)
    };
    let scale = |v: f64| -> f64 {
        if horizontal {
            px0 + (v - lo) / (hi - lo) * (px1 - px0)
        } else {
            py1 - (v - lo) / (hi - lo) * (py1 - py0)
        }
    };
    // 격자선 · 값 눈금
    let mut v = lo;
    while v <= hi + step * 0.01 {
        let p = scale(v);
        if horizontal {
            let _ = write!(out, r##"<line x1="{p:.1}" y1="{py0:.1}" x2="{p:.1}" y2="{py1:.1}" stroke="#D9D9D9"/><text x="{p:.1}" y="{:.1}" font-size="{font:.1}" text-anchor="middle" fill="#595959">{}</text>"##, py1 + font * 1.2, fmt_num(v));
        } else {
            let _ = write!(out, r##"<line x1="{px0:.1}" y1="{p:.1}" x2="{px1:.1}" y2="{p:.1}" stroke="#D9D9D9"/><text x="{:.1}" y="{:.1}" font-size="{font:.1}" text-anchor="end" fill="#595959">{}</text>"##, px0 - 4.0, p + font * 0.35, fmt_num(v));
        }
        v += step;
    }
    // 분류 이름
    let band = if horizontal { (py1 - py0) / ncat.max(1) as f64 } else { (px1 - px0) / ncat.max(1) as f64 };
    for (i, c) in cat_labels.iter().enumerate() {
        if horizontal {
            // 가로 막대는 첫 분류가 맨 아래 (Word 기본)
            let y = py0 + band * ((ncat - 1 - i) as f64 + 0.5);
            let _ = write!(out, r##"<text x="{:.1}" y="{:.1}" font-size="{font:.1}" text-anchor="end" fill="#595959">{}</text>"##, px0 - 4.0, y + font * 0.35, esc(c));
        } else {
            let x = px0 + band * (i as f64 + 0.5);
            let _ = write!(out, r##"<text x="{x:.1}" y="{:.1}" font-size="{font:.1}" text-anchor="middle" fill="#595959">{}</text>"##, py1 + font * 1.3, esc(c));
        }
    }
    let base = scale(0.0f64.clamp(lo, hi));
    let mut color_index = 0;
    for p in &plots {
        let n = p.series.len().max(1);
        match p.kind.as_str() {
            "bar" => {
                let gap = band * 0.25;
                let slot = if stacked(p) { band - gap * 2.0 } else { (band - gap * 2.0) / n as f64 };
                let mut pos_acc = vec![0.0; ncat];
                let mut neg_acc = vec![0.0; ncat];
                for (k, s) in p.series.iter().enumerate() {
                    let color = color_of(color_index + k, s);
                    for i in 0..ncat {
                        let Some(mut v) = s.vals.get(i).copied().flatten() else { continue };
                        if p.grouping == "percentStacked" {
                            let total: f64 = p.series.iter().map(|x| x.vals.get(i).copied().flatten().unwrap_or(0.0).abs()).sum();
                            v = if total > 0.0 { v / total * 100.0 } else { 0.0 };
                        }
                        let (from, to) = if stacked(p) {
                            let acc = if v >= 0.0 { &mut pos_acc[i] } else { &mut neg_acc[i] };
                            let f = *acc;
                            *acc += v;
                            (f, *acc)
                        } else {
                            (0.0, v)
                        };
                        let offset = gap + if stacked(p) { 0.0 } else { slot * if horizontal { (n - 1 - k) as f64 } else { k as f64 } };
                        let (a, b) = (scale(from), scale(to));
                        if horizontal {
                            let y = py0 + band * (ncat - 1 - i) as f64 + offset;
                            let _ = write!(out, r#"<rect x="{:.1}" y="{y:.1}" width="{:.1}" height="{slot:.1}" fill="{color}"/>"#, a.min(b), (b - a).abs());
                        } else {
                            let x = px0 + band * i as f64 + offset;
                            let _ = write!(out, r#"<rect x="{x:.1}" y="{:.1}" width="{slot:.1}" height="{:.1}" fill="{color}"/>"#, a.min(b), (b - a).abs());
                        }
                    }
                }
            }
            "line" | "area" | "scatter" | "radar" => {
                let mut acc = vec![0.0; ncat];
                for (k, s) in p.series.iter().enumerate() {
                    let color = color_of(color_index + k, s);
                    let xs_num: Vec<f64> = s.xs.iter().flatten().copied().collect();
                    let (xmin, xmax) = xs_num.iter().fold((f64::MAX, f64::MIN), |(a, b), v| (a.min(*v), b.max(*v)));
                    let pts: Vec<(f64, f64)> = (0..ncat)
                        .filter_map(|i| {
                            let mut v = s.vals.get(i).copied().flatten()?;
                            if stacked(p) {
                                acc[i] += v;
                                v = acc[i];
                            }
                            let x = if p.kind == "scatter" && xmax > xmin {
                                px0 + (s.xs.get(i).copied().flatten()? - xmin) / (xmax - xmin) * (px1 - px0)
                            } else {
                                px0 + band * (i as f64 + 0.5)
                            };
                            Some((x, scale(v)))
                        })
                        .collect();
                    if pts.is_empty() {
                        continue;
                    }
                    let d: String = pts.iter().enumerate().map(|(j, (x, y))| format!("{}{x:.1} {y:.1} ", if j == 0 { "M" } else { "L" })).collect();
                    if p.kind == "area" {
                        let (fx, lx) = (pts[0].0, pts[pts.len() - 1].0);
                        let _ = write!(out, r#"<path d="{d}L{lx:.1} {base:.1} L{fx:.1} {base:.1} Z" fill="{color}" fill-opacity="0.85"/>"#);
                    } else {
                        if p.kind != "scatter" {
                            let _ = write!(out, r#"<path d="{d}" fill="none" stroke="{color}" stroke-width="2.25" stroke-linejoin="round"/>"#);
                        }
                        for (x, y) in &pts {
                            let _ = write!(out, r#"<circle cx="{x:.1}" cy="{y:.1}" r="3" fill="{color}"/>"#);
                        }
                    }
                }
            }
            _ => {}
        }
        color_index += p.series.len();
    }
    // 축선
    if horizontal {
        let _ = write!(out, r##"<line x1="{base:.1}" y1="{py0:.1}" x2="{base:.1}" y2="{py1:.1}" stroke="#7F7F7F"/>"##);
    } else {
        let _ = write!(out, r##"<line x1="{px0:.1}" y1="{base:.1}" x2="{px1:.1}" y2="{base:.1}" stroke="#7F7F7F"/>"##);
    }
    Some(wrap(&out, w, h))
}

fn wrap(body: &str, w: f64, h: f64) -> String {
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.1} {h:.1}" width="{w:.0}" height="{h:.0}" font-family="Malgun Gothic, Calibri, sans-serif">{body}</svg>"#)
}

#[cfg(test)]
mod tests {
    #[test]
    fn draws_clustered_columns() {
        let xml = r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
          <c:ser><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>매출</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>1월</c:v></c:pt><c:pt idx="1"><c:v>2월</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>3</c:v></c:pt><c:pt idx="1"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>
          </c:barChart></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>"#;
        let svg = super::to_svg(xml, 400.0, 300.0, &|_| None).unwrap();
        assert_eq!(svg.matches("<rect").count(), 1 + 1 + 2, "{svg}");
        assert!(svg.contains("1월") && svg.contains("매출"));
    }
}
