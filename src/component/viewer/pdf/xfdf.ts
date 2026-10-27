/** 주석 내보내기 · 가져오기 (XFDF, Acrobat 과 같은 형식) */
import { NewAnnot, Rect, Rgb } from "../../../types/pdf";
import { annotBox, bboxOf } from "./model";

const TAG: Record<string, string> = {
  highlight: "highlight",
  underline: "underline",
  strikeout: "strikeout",
  squiggly: "squiggly",
  note: "text",
  freetext: "freetext",
  ink: "ink",
  line: "line",
  square: "square",
  circle: "circle",
  polygon: "polygon",
  polyline: "polyline",
  stamp: "stamp",
  caret: "caret",
  redact: "redact",
};
const KIND = Object.fromEntries(Object.entries(TAG).map(([k, v]) => [v, k])) as Record<string, NewAnnot["kind"]>;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hex = (c?: Rgb) => (c ? `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("").toUpperCase()}` : undefined);
const num = (v: number) => String(Math.round(v * 1000) / 1000);
const pairs = (v: number[]) => {
  const out: string[] = [];
  for (let i = 0; i + 1 < v.length; i += 2) out.push(`${num(v[i])},${num(v[i + 1])}`);
  return out.join(";");
};

/** 주석 목록 → XFDF 문서 */
export function toXfdf(annots: { page: number; a: Omit<NewAnnot, "page">; name: string; date?: string }[], fields: { name: string; value: unknown }[], file: string): string {
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">', "<annots>"];
  for (const { page, a, name, date } of annots) {
    const tag = TAG[a.kind];
    if (!tag) continue;
    const box = annotBox(a) ?? a.rect;
    if (!box) continue;
    const attrs: [string, string | undefined][] = [
      ["page", String(page)],
      ["rect", box.map(num).join(",")],
      ["name", name],
      ["color", hex(a.color)],
      ["interior-color", hex(a.fill)],
      ["title", a.author || undefined],
      ["subject", a.subject || undefined],
      ["date", date],
      ["opacity", a.opacity !== undefined && a.opacity < 1 ? num(a.opacity) : undefined],
      ["width", a.width !== undefined ? num(a.width) : undefined],
      ["icon", a.kind === "note" ? a.icon || "Comment" : undefined],
      ["coords", a.quads?.length ? a.quads.map(num).join(",") : undefined],
      ["start", a.kind === "line" && a.points ? `${num(a.points[0])},${num(a.points[1])}` : undefined],
      ["end", a.kind === "line" && a.points ? `${num(a.points[2])},${num(a.points[3])}` : undefined],
      ["head", a.kind === "line" ? a.lineEnds?.[0] : undefined],
      ["tail", a.kind === "line" ? a.lineEnds?.[1] : undefined],
      ["inreplyto", a.irt || undefined],
      ["state", a.state || undefined],
    ];
    let body = "";
    if (a.contents) body += `<contents>${esc(a.contents)}</contents>`;
    if (a.kind === "freetext") body += `<defaultappearance>/Helv ${num(a.fontSize ?? 12)} Tf</defaultappearance><defaultstyle>font: ${num(a.fontSize ?? 12)}pt; color: ${hex(a.textColor) ?? "#000000"}</defaultstyle>${a.text ? `<contents-richtext><body xmlns="http://www.w3.org/1999/xhtml"><p>${esc(a.text).replace(/\n/g, "</p><p>")}</p></body></contents-richtext>` : ""}`;
    if (a.kind === "ink") body += `<inklist>${(a.paths ?? []).map((p) => `<gesture>${pairs(p)}</gesture>`).join("")}</inklist>`;
    if ((a.kind === "polygon" || a.kind === "polyline") && a.points) body += `<vertices>${pairs(a.points)}</vertices>`;
    if (a.kind === "stamp" && a.text) attrs.push(["omnidoc-text", a.text]);
    out.push(`<${tag} ${attrs.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}="${esc(v!)}"`).join(" ")}>${body}</${tag}>`);
  }
  out.push("</annots>");
  if (fields.length) {
    out.push("<fields>");
    for (const f of fields) {
      const vals = Array.isArray(f.value) ? f.value : [f.value];
      out.push(`<field name="${esc(f.name)}">${vals.map((v) => `<value>${esc(typeof v === "boolean" ? (v ? "Yes" : "Off") : String(v ?? ""))}</value>`).join("")}</field>`);
    }
    out.push("</fields>");
  }
  out.push(`<f href="${esc(file)}"/>`, "</xfdf>");
  return out.join("\n");
}

const color = (s: string | null): Rgb | undefined => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s ?? "");
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : undefined;
};
const nums = (s: string | null) => (s ?? "").split(/[,;\s]+/).filter(Boolean).map(Number).filter((v) => Number.isFinite(v));

/** XFDF → 주석 (쪽 차례와 함께) */
export function fromXfdf(xml: string): { page: number; a: Omit<NewAnnot, "page" | "id"> }[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const annots = doc.getElementsByTagNameNS("*", "annots")[0];
  if (!annots) return [];
  const out: { page: number; a: Omit<NewAnnot, "page" | "id"> }[] = [];
  for (const el of Array.from(annots.children)) {
    const kind = KIND[el.localName];
    if (!kind) continue;
    const g = (k: string) => el.getAttribute(k);
    const rect = nums(g("rect"));
    const r: Rect | undefined = rect.length === 4 ? [rect[0], rect[1], rect[2], rect[3]] : undefined;
    const child = (n: string) => Array.from(el.children).find((c) => c.localName === n);
    const a: Omit<NewAnnot, "page" | "id"> = {
      kind,
      rect: r,
      color: color(g("color")),
      fill: color(g("interior-color")),
      author: g("title") ?? "",
      subject: g("subject") ?? "",
      opacity: g("opacity") ? Number(g("opacity")) : undefined,
      width: g("width") ? Number(g("width")) : undefined,
      contents: child("contents")?.textContent ?? "",
      state: g("state") ?? undefined,
    };
    if (g("coords")) a.quads = nums(g("coords"));
    if (kind === "note") {
      a.icon = g("icon") ?? "Comment";
      if (r) a.rect = [r[0], r[3] - 20, r[0] + 20, r[3]];
    }
    if (kind === "line") {
      a.points = [...nums(g("start")), ...nums(g("end"))];
      a.lineEnds = [g("head") ?? "None", g("tail") ?? "None"];
    }
    if (kind === "ink") a.paths = Array.from(child("inklist")?.children ?? []).map((gst) => nums(gst.textContent));
    if (kind === "polygon" || kind === "polyline") a.points = nums(child("vertices")?.textContent ?? "");
    if (kind === "freetext") {
      const rich = child("contents-richtext");
      a.text = rich ? Array.from(rich.getElementsByTagName("p")).map((p) => p.textContent ?? "").join("\n") || a.contents : a.contents;
      const m = /([\d.]+)pt/.exec(child("defaultstyle")?.textContent ?? "") ?? /([\d.]+)\s+Tf/.exec(child("defaultappearance")?.textContent ?? "");
      a.fontSize = m ? Number(m[1]) : 12;
      const tc = /color:\s*(#[0-9a-f]{6})/i.exec(child("defaultstyle")?.textContent ?? "");
      a.textColor = color(tc?.[1] ?? null) ?? [0, 0, 0];
      a.fill = a.fill ?? a.color;
      a.color = undefined;
      a.width = 0;
    }
    if (kind === "stamp") {
      a.text = g("omnidoc-text") ?? g("subject") ?? "승인";
      a.color = a.color ?? [0.8, 0.1, 0.1];
    }
    if (!a.rect && a.quads) a.rect = bboxOf(a.quads) ?? undefined;
    out.push({ page: Number(g("page") ?? 0), a });
  }
  return out;
}
