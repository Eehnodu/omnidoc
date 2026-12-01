/** 슬라이드 XML 고치기. 모두 pkg 의 DOM 을 바로 바꾸고 touch 한다. 좌표 인자는 px. */
import { CT, mimeOf, Pkg, REL, Rel, relsOf } from "./pkg";
import { Effect, EMU, phOf, readTiming, transitionNode } from "./model";
import { clone, el, ensure, find, findAll, isNode, kid, kids, parseXml, path, removeKids, textOf, XDoc, XNode } from "./xml";

const emu = (v: number) => String(Math.round(v * EMU));

export const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
export const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
export const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export function spTree(pkg: Pkg, slidePath: string): XNode {
  return path(pkg.xml(slidePath)!.root, "p:cSld/p:spTree")!;
}

/** cNvPr id 로 도형 노드 (그룹 안까지) */
export function findShape(tree: XNode, id: string): { node: XNode; parent: XNode } | null {
  for (const c of kids(tree)) {
    const nv = kids(c).find((k) => /^p:nv/.test(k.name));
    if (kid(nv, "p:cNvPr")?.attrs.id === id) return { node: c, parent: tree };
    if (c.name === "p:grpSp") {
      const r = findShape(c, id);
      if (r) return r;
    }
    if (c.name === "mc:AlternateContent") {
      for (const alt of kids(c)) for (const inner of kids(alt)) {
        const nv2 = kids(inner).find((k) => /^p:nv/.test(k.name));
        if (kid(nv2, "p:cNvPr")?.attrs.id === id) return { node: c, parent: tree };
      }
    }
  }
  return null;
}

/** 슬라이드마다 제 것이어야 하는 파트 (차트 · SmartArt · OLE 등) — 복제 · 붙여넣기 때 복사한다 */
const OWN_PART = /\/(chart|diagramData|diagramLayout|diagramQuickStyle|diagramColors|diagramDrawing|oleObject|package|chartUserShapes)$/;

/** 파트와 그 관계 파트 (차트 → 내장 통합 문서 · 스타일 등) 를 새 이름으로 복사. 그림 · 미디어는 같이 쓴다 */
export function copyPartDeep(pkg: Pkg, part: string): string {
  const bytes = pkg.bytes(part);
  if (!bytes) return part;
  const m = /^(.*\/)?([^/]*?)(\d*)\.(\w+)$/.exec(part);
  const dir = m?.[1] ?? "";
  const stem = m?.[2] || "part";
  const ext = m?.[4] ?? "xml";
  const name = pkg.freeName(dir, stem, ext);
  pkg.setBytes(name, bytes);
  const ct = pkg.contentType(part);
  if (ct && ct !== pkg.contentType(name)) pkg.addOverride(name, ct);
  // 관계 파트는 같은 폴더라 그대로 복사하고 (id 유지), 제 것이어야 할 대상만 새 사본으로
  const relBytes = pkg.bytes(relsOf(part));
  if (relBytes) {
    pkg.setBytes(relsOf(name), relBytes);
    for (const r of pkg.rels(name)) {
      if (r.external || /\/(image|media|video|audio|hyperlink)$/.test(r.type)) continue;
      pkg.setRelTarget(name, r.id, copyPartDeep(pkg, r.target));
    }
  }
  return name;
}

export function nextId(tree: XNode): number {
  let max = 1;
  for (const c of findAll(tree, "p:cNvPr")) max = Math.max(max, Number(c.attrs.id) || 0);
  return max + 1;
}

const SPPR_ORDER = ["a:xfrm", "a:custGeom", "a:prstGeom", "a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill", "a:ln", "a:effectLst", "a:effectDag", "a:scene3d", "a:sp3d", "a:extLst"];
const FILLS = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"];
const after = (name: string) => SPPR_ORDER.slice(SPPR_ORDER.indexOf(name) + 1);

function spPrOf(node: XNode): XNode {
  if (node.name === "p:grpSp") return ensure(node, "p:grpSpPr", ["p:sp", "p:pic", "p:grpSp", "p:graphicFrame", "p:cxnSp"]);
  return ensure(node, "p:spPr", ["p:style", "p:txBody", "p:extLst"]);
}

// ───── 위치 · 크기 ─────

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
}

export function setBox(node: XNode, b: Box) {
  if (node.name === "mc:AlternateContent") {
    // 화면은 Fallback, PowerPoint 는 Choice 를 읽는다 — 둘 다 고친다
    for (const alt of kids(node)) for (const inner of kids(alt)) if (/^p:(sp|pic|graphicFrame|grpSp|cxnSp)$/.test(inner.name)) setBox(inner, b);
    return;
  }
  const target = node;
  let xfrm: XNode;
  if (target.name === "p:graphicFrame") xfrm = ensure(target, "p:xfrm", ["a:graphic"]);
  else {
    const spPr = spPrOf(target);
    xfrm = ensure(spPr, "a:xfrm", after("a:xfrm"));
  }
  if (target.name === "p:grpSp" && !kid(xfrm, "a:chOff")) {
    const off = kid(xfrm, "a:off");
    const ext = kid(xfrm, "a:ext");
    xfrm.children.push(el("a:chOff", { x: off?.attrs.x ?? emu(b.x), y: off?.attrs.y ?? emu(b.y) }), el("a:chExt", { cx: ext?.attrs.cx ?? emu(b.w), cy: ext?.attrs.cy ?? emu(b.h) }));
  }
  const off = ensure(xfrm, "a:off", ["a:ext", "a:chOff", "a:chExt"]);
  off.attrs = { x: emu(b.x), y: emu(b.y) };
  const ext = ensure(xfrm, "a:ext", ["a:chOff", "a:chExt"]);
  ext.attrs = { cx: emu(Math.max(0, b.w)), cy: emu(Math.max(0, b.h)) };
  if (b.rot !== undefined) {
    const r = Math.round((((b.rot % 360) + 360) % 360) * 60000);
    if (r) xfrm.attrs.rot = String(r);
    else delete xfrm.attrs.rot;
  }
  if (b.flipH !== undefined) b.flipH ? (xfrm.attrs.flipH = "1") : delete xfrm.attrs.flipH;
  if (b.flipV !== undefined) b.flipV ? (xfrm.attrs.flipV = "1") : delete xfrm.attrs.flipV;
}

// ───── 채우기 · 선 ─────

export type FillSpec = { type: "none" } | { type: "solid"; color: string; alpha?: number } | { type: "grad"; from: string; to: string; angle: number } | { type: "pic"; rId: string };

const hex = (c: string) => c.replace("#", "").slice(0, 6).toUpperCase();

export function fillXml(f: FillSpec): XNode {
  switch (f.type) {
    case "none":
      return el("a:noFill");
    case "solid":
      return el("a:solidFill", {}, [el("a:srgbClr", { val: hex(f.color) }, f.alpha !== undefined && f.alpha < 1 ? [el("a:alpha", { val: Math.round(f.alpha * 100000) })] : [])]);
    case "grad":
      return el("a:gradFill", { rotWithShape: "1" }, [el("a:gsLst", {}, [el("a:gs", { pos: 0 }, [el("a:srgbClr", { val: hex(f.from) })]), el("a:gs", { pos: 100000 }, [el("a:srgbClr", { val: hex(f.to) })])]), el("a:lin", { ang: Math.round(f.angle * 60000), scaled: "0" })]);
    case "pic":
      return el("a:blipFill", { dpi: "0", rotWithShape: "1" }, [el("a:blip", { "r:embed": f.rId }), el("a:srcRect"), el("a:stretch", {}, [el("a:fillRect")])]);
  }
}

export function setFill(node: XNode, f: FillSpec) {
  const spPr = spPrOf(node);
  spPr.children = spPr.children.filter((c) => !(isNode(c) && FILLS.includes(c.name)));
  const at = spPr.children.findIndex((c) => isNode(c) && after("a:grpFill").includes(c.name));
  if (at < 0) spPr.children.push(fillXml(f));
  else spPr.children.splice(at, 0, fillXml(f));
}

export interface LineSpec {
  color?: string | null;
  width?: number;
  dash?: string;
  head?: string;
  tail?: string;
}

export function setLine(node: XNode, l: LineSpec) {
  const spPr = spPrOf(node);
  const ln = ensure(spPr, "a:ln", after("a:ln"));
  if (l.width !== undefined) ln.attrs.w = String(Math.round(l.width * EMU));
  if (l.color !== undefined) {
    ln.children = ln.children.filter((c) => !(isNode(c) && FILLS.includes(c.name)));
    ln.children.unshift(l.color === null ? el("a:noFill") : el("a:solidFill", {}, [el("a:srgbClr", { val: hex(l.color) })]));
  }
  if (l.dash !== undefined) {
    removeKids(ln, "a:prstDash");
    if (l.dash !== "solid") {
      const at = ln.children.findIndex((c) => isNode(c) && ["a:round", "a:bevel", "a:miter", "a:headEnd", "a:tailEnd", "a:extLst"].includes(c.name));
      const d = el("a:prstDash", { val: l.dash });
      if (at < 0) ln.children.push(d);
      else ln.children.splice(at, 0, d);
    }
  }
  for (const [k, v] of [["a:headEnd", l.head], ["a:tailEnd", l.tail]] as const) {
    if (v === undefined) continue;
    removeKids(ln, k);
    if (v !== "none") {
      const at = ln.children.findIndex((c) => isNode(c) && (k === "a:headEnd" ? ["a:tailEnd", "a:extLst"] : ["a:extLst"]).includes(c.name));
      const e = el(k, { type: v, w: "med", len: "med" });
      if (at < 0) ln.children.push(e);
      else ln.children.splice(at, 0, e);
    }
  }
}

export function setShadow(node: XNode, on: boolean) {
  const spPr = spPrOf(node);
  removeKids(spPr, "a:effectLst");
  if (!on) return;
  const e = el("a:effectLst", {}, [el("a:outerShdw", { blurRad: "50800", dist: "38100", dir: "2700000", algn: "tl", rotWithShape: "0" }, [el("a:prstClr", { val: "black" }, [el("a:alpha", { val: "40000" })])])]);
  const at = spPr.children.findIndex((c) => isNode(c) && after("a:effectLst").includes(c.name));
  if (at < 0) spPr.children.push(e);
  else spPr.children.splice(at, 0, e);
}

export function setGeometry(node: XNode, prst: string) {
  const spPr = spPrOf(node);
  removeKids(spPr, "a:prstGeom");
  removeKids(spPr, "a:custGeom");
  const g = el("a:prstGeom", { prst }, [el("a:avLst")]);
  const at = spPr.children.findIndex((c) => isNode(c) && after("a:prstGeom").includes(c.name));
  if (at < 0) spPr.children.push(g);
  else spPr.children.splice(at, 0, g);
}

// ───── 글 ─────

export interface EditRun {
  text: string;
  /** 원래 a:rPr (복사해서 쓴다) */
  base?: XNode;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  /** pt */
  sz?: number;
  color?: string;
  highlight?: string | null;
  font?: string;
  br?: boolean;
  field?: XNode;
}

export interface EditPara {
  runs: EditRun[];
  base?: XNode;
  align?: string;
  level?: number;
  /** none · char · num (없으면 상속) */
  bullet?: string;
  /** 줄 간격 배수 */
  lineSpacing?: number;
  endRPr?: XNode;
}

function rPrFor(r: EditRun, name = "a:rPr"): XNode {
  const n = r.base ? { ...clone(r.base), name } : el(name, { lang: "ko-KR", altLang: "en-US" });
  if (!n.attrs.lang) n.attrs.lang = "ko-KR";
  const flag = (k: string, v?: boolean) => {
    if (v === undefined) return;
    n.attrs[k] = v ? "1" : "0";
  };
  flag("b", r.b);
  flag("i", r.i);
  if (r.u !== undefined) n.attrs.u = r.u ? "sng" : "none";
  if (r.strike !== undefined) n.attrs.strike = r.strike ? "sngStrike" : "noStrike";
  if (r.sz !== undefined) n.attrs.sz = String(Math.round(r.sz * 100));
  if (r.color !== undefined) {
    n.children = n.children.filter((c) => !(isNode(c) && (c.name === "a:solidFill" || c.name === "a:gradFill" || c.name === "a:noFill")));
    // 채우기는 a:ln 다음, 효과 · 강조 · 글꼴 앞
    const at = n.children.findIndex((c) => isNode(c) && !["a:ln"].includes(c.name));
    const fill = el("a:solidFill", {}, [el("a:srgbClr", { val: hex(r.color) })]);
    if (at < 0) n.children.push(fill);
    else n.children.splice(at, 0, fill);
  }
  if (r.highlight !== undefined) {
    removeKids(n, "a:highlight");
    if (r.highlight) {
      const at = n.children.findIndex((c) => isNode(c) && ["a:uLnTx", "a:uLn", "a:uFillTx", "a:uFill", "a:latin", "a:ea", "a:cs", "a:sym", "a:hlinkClick", "a:hlinkMouseOver", "a:rtl", "a:extLst"].includes(c.name));
      const h = el("a:highlight", {}, [el("a:srgbClr", { val: hex(r.highlight) })]);
      if (at < 0) n.children.push(h);
      else n.children.splice(at, 0, h);
    }
  }
  if (r.font !== undefined) {
    for (const k of ["a:latin", "a:ea", "a:cs"]) removeKids(n, k);
    const at = n.children.findIndex((c) => isNode(c) && ["a:sym", "a:hlinkClick", "a:hlinkMouseOver", "a:rtl", "a:extLst"].includes(c.name));
    const fonts = [el("a:latin", { typeface: r.font }), el("a:ea", { typeface: r.font })];
    if (at < 0) n.children.push(...fonts);
    else n.children.splice(at, 0, ...fonts);
  }
  return n;
}

export function paraXml(p: EditPara): XNode {
  const pPr = p.base ? clone(p.base) : el("a:pPr");
  if (p.align !== undefined) pPr.attrs.algn = p.align;
  if (p.level !== undefined) p.level ? (pPr.attrs.lvl = String(p.level)) : delete pPr.attrs.lvl;
  if (p.lineSpacing !== undefined) {
    removeKids(pPr, "a:lnSpc");
    pPr.children.unshift(el("a:lnSpc", {}, [el("a:spcPct", { val: Math.round(p.lineSpacing * 100000) })]));
  }
  if (p.bullet !== undefined) {
    for (const k of ["a:buNone", "a:buChar", "a:buAutoNum", "a:buBlip", "a:buFont"]) removeKids(pPr, k);
    const at = pPr.children.findIndex((c) => isNode(c) && ["a:tabLst", "a:defRPr", "a:extLst"].includes(c.name));
    const b = p.bullet === "none" ? el("a:buNone") : p.bullet === "num" ? el("a:buAutoNum", { type: "arabicPeriod" }) : el("a:buChar", { char: p.bullet === "char" ? "•" : p.bullet });
    const nodes = p.bullet === "none" ? [b] : [el("a:buFont", { typeface: "Arial" }), b];
    if (p.bullet !== "none") {
      if (!pPr.attrs.marL) pPr.attrs.marL = String(342900 + 342900 * (p.level ?? 0));
      if (!pPr.attrs.indent) pPr.attrs.indent = "-342900";
    }
    if (at < 0) pPr.children.push(...nodes);
    else pPr.children.splice(at, 0, ...nodes);
  }
  const children: XNode[] = [];
  if (Object.keys(pPr.attrs).length || pPr.children.length) children.push(pPr);
  for (const r of p.runs) {
    if (r.br) children.push(el("a:br", {}, [rPrFor(r)]));
    else if (r.field) {
      const f = clone(r.field);
      const t = kid(f, "a:t");
      if (t) t.children = [r.text];
      // 서식 (굵게 · 색 · 크기) 도 필드에
      const rPr = rPrFor({ ...r, base: r.base ?? kid(r.field, "a:rPr") });
      f.children = f.children.filter((c) => !(isNode(c) && c.name === "a:rPr"));
      f.children.unshift(rPr);
      children.push(f);
    } else if (r.text) children.push(el("a:r", {}, [rPrFor(r), el("a:t", {}, [r.text])]));
  }
  const last = p.runs[p.runs.length - 1];
  const end = p.endRPr ? clone(p.endRPr) : last ? { ...rPrFor({ ...last, text: "" }, "a:endParaRPr") } : el("a:endParaRPr", { lang: "ko-KR", altLang: "en-US" });
  end.name = "a:endParaRPr";
  if (end.attrs.dirty) delete end.attrs.dirty;
  children.push(end);
  return el("a:p", {}, children);
}

/** 도형 글 바꾸기 (a:bodyPr · a:lstStyle 는 그대로) */
export function setText(node: XNode, paras: EditPara[]) {
  const tag = node.name === "p:graphicFrame" ? "a:txBody" : "p:txBody";
  let tx = kid(node, tag);
  if (!tx) {
    tx = el(tag, {}, [el("a:bodyPr", { rtlCol: "0", anchor: "ctr" }), el("a:lstStyle")]);
    const at = node.children.findIndex((c) => isNode(c) && c.name === "p:extLst");
    if (at < 0) node.children.push(tx);
    else node.children.splice(at, 0, tx);
  }
  tx.children = tx.children.filter((c) => !(isNode(c) && c.name === "a:p"));
  if (!kid(tx, "a:bodyPr")) tx.children.unshift(el("a:bodyPr"));
  tx.children.push(...(paras.length ? paras : [{ runs: [] }]).map(paraXml));
}

/** 지금 글을 고칠 수 있는 꼴로 */
export function readEditParas(node: XNode | undefined): EditPara[] {
  const tx = kid(node, "p:txBody") ?? kid(node, "a:txBody");
  return kids(tx, "a:p").map((p) => {
    const pPr = kid(p, "a:pPr");
    const runs: EditRun[] = [];
    for (const c of kids(p)) {
      if (c.name === "a:r") runs.push({ text: textOf(kid(c, "a:t")), base: kid(c, "a:rPr") });
      else if (c.name === "a:br") runs.push({ text: "\n", br: true, base: kid(c, "a:rPr") });
      else if (c.name === "a:fld") runs.push({ text: textOf(kid(c, "a:t")), field: c, base: kid(c, "a:rPr") });
    }
    return { runs, base: pPr, level: Number(pPr?.attrs.lvl ?? 0), endRPr: kid(p, "a:endParaRPr") };
  });
}

/** 글 상자 자동 맞춤 끄기 · 켜기 등 bodyPr 속성 */
export function setBodyPr(node: XNode, attrs: Record<string, string | null>) {
  const tx = kid(node, "p:txBody");
  if (!tx) return;
  const bp = ensure(tx, "a:bodyPr", ["a:lstStyle", "a:p"]);
  for (const [k, v] of Object.entries(attrs)) v === null ? delete bp.attrs[k] : (bp.attrs[k] = v);
}

// ───── 새 도형 ─────

function nvSp(id: number, name: string, extra: Record<string, string> = {}, ph?: XNode): XNode {
  return el("p:nvSpPr", {}, [el("p:cNvPr", { id, name }), el("p:cNvSpPr", extra), el("p:nvPr", {}, ph ? [ph] : [])]);
}

const STYLE = () =>
  el("p:style", {}, [
    el("a:lnRef", { idx: 2 }, [el("a:schemeClr", { val: "accent1" }, [el("a:shade", { val: 15000 })])]),
    el("a:fillRef", { idx: 1 }, [el("a:schemeClr", { val: "accent1" })]),
    el("a:effectRef", { idx: 0 }, [el("a:schemeClr", { val: "accent1" })]),
    el("a:fontRef", { idx: "minor" }, [el("a:schemeClr", { val: "lt1" })]),
  ]);

const LINE_STYLE = () =>
  el("p:style", {}, [el("a:lnRef", { idx: 1 }, [el("a:schemeClr", { val: "accent1" })]), el("a:fillRef", { idx: 0 }, [el("a:schemeClr", { val: "accent1" })]), el("a:effectRef", { idx: 0 }, [el("a:schemeClr", { val: "accent1" })]), el("a:fontRef", { idx: "minor" }, [el("a:schemeClr", { val: "tx1" })])]);

const xfrm = (b: Box) => el("a:xfrm", { rot: b.rot ? Math.round(b.rot * 60000) : undefined, flipH: b.flipH ? "1" : undefined, flipV: b.flipV ? "1" : undefined }, [el("a:off", { x: emu(b.x), y: emu(b.y) }), el("a:ext", { cx: emu(b.w), cy: emu(b.h) })]);

function textPara(text: string, size?: number, align?: string): XNode {
  return paraXml({ runs: text ? [{ text, sz: size }] : [], align });
}

export function addShape(pkg: Pkg, slide: string, prst: string, b: Box, text = ""): string {
  const tree = spTree(pkg, slide);
  const id = nextId(tree);
  const isLine = /^(line|straightConnector1|bentConnector\d|curvedConnector\d)$/.test(prst);
  const node = isLine
    ? el("p:cxnSp", {}, [el("p:nvCxnSpPr", {}, [el("p:cNvPr", { id, name: `연결선 ${id}` }), el("p:cNvCxnSpPr"), el("p:nvPr")]), el("p:spPr", {}, [xfrm(b), el("a:prstGeom", { prst }, [el("a:avLst")]), ...(prst === "straightConnector1" ? [el("a:ln", {}, [el("a:tailEnd", { type: "triangle" })])] : [])]), LINE_STYLE()])
    : el("p:sp", {}, [nvSp(id, `도형 ${id}`), el("p:spPr", {}, [xfrm(b), el("a:prstGeom", { prst }, [el("a:avLst")])]), STYLE(), el("p:txBody", {}, [el("a:bodyPr", { rtlCol: "0", anchor: "ctr" }), el("a:lstStyle"), textPara(text, undefined, "ctr")])]);
  tree.children.push(node);
  pkg.touch(slide);
  return String(id);
}

export function addTextBox(pkg: Pkg, slide: string, b: Box, text: string, size = 18): string {
  const tree = spTree(pkg, slide);
  const id = nextId(tree);
  tree.children.push(
    el("p:sp", {}, [
      nvSp(id, `TextBox ${id}`, { txBox: "1" }),
      el("p:spPr", {}, [xfrm(b), el("a:prstGeom", { prst: "rect" }, [el("a:avLst")]), el("a:noFill")]),
      el("p:txBody", {}, [el("a:bodyPr", { wrap: "square", rtlCol: "0" }, [el("a:spAutoFit")]), el("a:lstStyle"), ...text.split("\n").map((t) => textPara(t, size))]),
    ]),
  );
  pkg.touch(slide);
  return String(id);
}

/** 그림 파일을 패키지에 넣고 관계 id */
export function addMedia(pkg: Pkg, slide: string, data: Uint8Array, ext: string): string {
  const part = pkg.freeName("ppt/media/", "image", ext);
  pkg.setBytes(part, data);
  pkg.addDefault(ext, mimeOf(part));
  return pkg.addRel(slide, REL.image, part);
}

export function addPicture(pkg: Pkg, slide: string, data: Uint8Array, ext: string, b: Box, name = "그림"): string {
  const rId = addMedia(pkg, slide, data, ext);
  const tree = spTree(pkg, slide);
  const id = nextId(tree);
  tree.children.push(
    el("p:pic", {}, [
      el("p:nvPicPr", {}, [el("p:cNvPr", { id, name: `${name} ${id}` }), el("p:cNvPicPr", {}, [el("a:picLocks", { noChangeAspect: "1" })]), el("p:nvPr")]),
      el("p:blipFill", {}, [el("a:blip", { "r:embed": rId }), el("a:stretch", {}, [el("a:fillRect")])]),
      el("p:spPr", {}, [xfrm(b), el("a:prstGeom", { prst: "rect" }, [el("a:avLst")])]),
    ]),
  );
  pkg.touch(slide);
  return String(id);
}

export function addTable(pkg: Pkg, slide: string, rows: number, cols: number, b: Box): string {
  const tree = spTree(pkg, slide);
  const id = nextId(tree);
  const colW = Math.round((b.w * EMU) / cols);
  const rowH = Math.round((Math.max(b.h / rows, 30) * EMU));
  const cell = () => el("a:tc", {}, [el("a:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [el("a:endParaRPr", { lang: "ko-KR", altLang: "en-US" })])]), el("a:tcPr")]);
  const tbl = el("a:tbl", {}, [
    el("a:tblPr", { firstRow: "1", bandRow: "1" }, [el("a:tableStyleId", {}, ["{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"])]),
    el("a:tblGrid", {}, Array.from({ length: cols }, () => el("a:gridCol", { w: colW }))),
    ...Array.from({ length: rows }, () => el("a:tr", { h: rowH }, Array.from({ length: cols }, cell))),
  ]);
  tree.children.push(
    el("p:graphicFrame", {}, [
      el("p:nvGraphicFramePr", {}, [el("p:cNvPr", { id, name: `표 ${id}` }), el("p:cNvGraphicFramePr", {}, [el("a:graphicFrameLocks", { noGrp: "1" })]), el("p:nvPr")]),
      el("p:xfrm", {}, [el("a:off", { x: emu(b.x), y: emu(b.y) }), el("a:ext", { cx: String(colW * cols), cy: String(rowH * rows) })]),
      el("a:graphic", {}, [el("a:graphicData", { uri: "http://schemas.openxmlformats.org/drawingml/2006/table" }, [tbl])]),
    ]),
  );
  pkg.touch(slide);
  return String(id);
}

/** 자유형 (펜 · 잉크) — 점은 px, 도형 상자 기준으로 바꿔 넣는다 */
export function addFreeform(pkg: Pkg, slide: string, pts: [number, number][], color: string, width: number, alpha = 1): string {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const w = Math.max(1, Math.max(...xs) - x0);
  const h = Math.max(1, Math.max(...ys) - y0);
  const tree = spTree(pkg, slide);
  const id = nextId(tree);
  const pt = ([x, y]: [number, number]) => el("a:pt", { x: emu(x - x0), y: emu(y - y0) });
  const pathEls = [el("a:moveTo", {}, [pt(pts[0])]), ...pts.slice(1).map((p) => el("a:lnTo", {}, [pt(p)]))];
  tree.children.push(
    el("p:sp", {}, [
      nvSp(id, `잉크 ${id}`),
      el("p:spPr", {}, [
        xfrm({ x: x0, y: y0, w, h }),
        el("a:custGeom", {}, [el("a:avLst"), el("a:gdLst"), el("a:ahLst"), el("a:cxnLst"), el("a:rect", { l: "0", t: "0", r: "r", b: "b" }), el("a:pathLst", {}, [el("a:path", { w: emu(w), h: emu(h), fill: "none" }, pathEls)])]),
        el("a:noFill"),
        el("a:ln", { w: Math.round(width * EMU), cap: "rnd" }, [el("a:solidFill", {}, [el("a:srgbClr", { val: hex(color) }, alpha < 1 ? [el("a:alpha", { val: Math.round(alpha * 100000) })] : [])]), el("a:round")]),
      ]),
    ]),
  );
  pkg.touch(slide);
  return String(id);
}

export function deleteShapes(pkg: Pkg, slide: string, ids: string[]) {
  const tree = spTree(pkg, slide);
  for (const id of ids) {
    const f = findShape(tree, id);
    if (f) f.parent.children = f.parent.children.filter((c) => c !== f.node);
  }
  pruneTiming(pkg, slide);
  pkg.touch(slide);
}

/** 없는 도형을 가리키는 애니메이션 (p:timing) 정리 — 남으면 PowerPoint 가 복구를 묻는다 */
export function pruneTiming(pkg: Pkg, slide: string) {
  const root = pkg.xml(slide)!.root;
  const timing = kid(root, "p:timing");
  if (!timing) return;
  const tree = spTree(pkg, slide);
  const alive = new Set(findAll(tree, "p:cNvPr").map((c) => c.attrs.id));
  const dead = findAll(timing, "p:spTgt").some((t) => !alive.has(t.attrs.spid));
  if (!dead) return;
  const effects = readTiming(root);
  if (effects.some((e) => e.interactive) || findAll(timing, "p:bldP").some((b) => !alive.has(b.attrs.spid))) {
    // 다시 쓸 수 없는 효과가 섞였으면 지운 도형을 가리키는 효과 덩이만 뺀다
    const drop = (n: XNode): boolean => {
      n.children = n.children.filter((c) => !(isNode(c) && ((c.name === "p:par" && findAll(c, "p:spTgt").length > 0 && findAll(c, "p:spTgt").every((t) => !alive.has(t.attrs.spid))) || (c.name === "p:bldP" && !alive.has(c.attrs.spid)))));
      kids(n).forEach(drop);
      return true;
    };
    drop(timing);
    return;
  }
  setEffects(pkg, slide, effects.filter((e) => alive.has(e.spid)));
}

/** 순서 바꾸기 (같은 부모 안) */
export function reorder(pkg: Pkg, slide: string, id: string, how: "front" | "back" | "forward" | "backward") {
  const tree = spTree(pkg, slide);
  const f = findShape(tree, id);
  if (!f) return;
  const list = f.parent.children;
  const shapes = list.filter((c) => isNode(c) && !/^p:(nvGrpSpPr|grpSpPr|extLst)$/.test(c.name));
  const i = list.indexOf(f.node);
  list.splice(i, 1);
  const sIdx = shapes.indexOf(f.node);
  if (how === "front") {
    const ext = list.findIndex((c) => isNode(c) && c.name === "p:extLst");
    if (ext < 0) list.push(f.node);
    else list.splice(ext, 0, f.node);
  } else if (how === "back") {
    // 그룹 속성 (nvGrpSpPr · grpSpPr) 바로 뒤
    const first = list.findIndex((c) => isNode(c) && !/^p:(nvGrpSpPr|grpSpPr)$/.test(c.name));
    list.splice(first < 0 ? list.length : first, 0, f.node);
  } else {
    const target = shapes[how === "forward" ? sIdx + 1 : sIdx - 1];
    if (!target) list.splice(i, 0, f.node);
    else {
      const ti = list.indexOf(target);
      list.splice(how === "forward" ? ti + 1 : ti, 0, f.node);
    }
  }
  pkg.touch(slide);
}

/** 묶기: 고른 도형 (같은 부모, 슬라이드 맨 위 수준) 을 그룹으로 */
export function group(pkg: Pkg, slide: string, ids: string[], boxes: Box[]): string | null {
  const tree = spTree(pkg, slide);
  const nodes = ids.map((id) => findShape(tree, id)).filter((f): f is { node: XNode; parent: XNode } => !!f && f.parent === tree).map((f) => f.node);
  if (nodes.length < 2) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w));
  const bt = Math.max(...boxes.map((b) => b.y + b.h));
  const id = nextId(tree);
  const at = Math.max(...nodes.map((n) => tree.children.indexOf(n)));
  const g = el("p:grpSp", {}, [
    el("p:nvGrpSpPr", {}, [el("p:cNvPr", { id, name: `그룹 ${id}` }), el("p:cNvGrpSpPr"), el("p:nvPr")]),
    el("p:grpSpPr", {}, [el("a:xfrm", {}, [el("a:off", { x: emu(x), y: emu(y) }), el("a:ext", { cx: emu(r - x), cy: emu(bt - y) }), el("a:chOff", { x: emu(x), y: emu(y) }), el("a:chExt", { cx: emu(r - x), cy: emu(bt - y) })])]),
    ...nodes,
  ]);
  tree.children.splice(at + 1, 0, g);
  tree.children = tree.children.filter((c) => !nodes.includes(c as XNode));
  retargetTiming(pkg, slide, nodes.map((n) => find(n, "p:cNvPr")?.attrs.id ?? ""), String(id));
  pkg.touch(slide);
  return String(id);
}

/**
 * 묶은 도형을 가리키던 애니메이션 · 트리거를 그룹으로 옮긴다.
 * 그룹 안 도형은 따로 움직일 수 없어 그대로 두면 PowerPoint 가 효과를 버리거나 복구를 묻는다 (PowerPoint 자신은 묶을 때 효과를 지운다 — COM 실측).
 * 효과를 다시 쓰거나 줄이지 않고 대상 번호만 바꾼다 — 클릭 순서 · 트리거 · 이동 경로 · 같은 효과의 반복이 그대로 남는다.
 * 같은 효과가 그룹에 두 번 걸려도 두 번째는 보이는 변화가 없을 뿐이다.
 * 그룹에는 글 · 차트 요소가 없으므로 하위 대상 (p:txEl · p:graphicEl · p:oleChartEl · p:subSp) 과 빌드 목록은 뺀다.
 * 동영상 · 소리 재생 설정 (p:cMediaNode · p:cmd) 은 그 도형 자체여야 하므로 옮기지 않는다.
 */
export function retargetTiming(pkg: Pkg, slide: string, members: string[], groupId: string) {
  const timing = kid(pkg.xml(slide)!.root, "p:timing");
  if (!timing) return;
  const set = new Set(members.filter(Boolean));
  const walk = (n: XNode, media: boolean) => {
    for (const c of kids(n)) {
      if (c.name === "p:spTgt" && !media && set.has(c.attrs.spid)) {
        c.attrs = { ...c.attrs, spid: groupId };
        c.children = c.children.filter((x) => !(isNode(x) && /^p:(txEl|graphicEl|oleChartEl|subSp)$/.test(x.name)));
      }
      walk(c, media || c.name === "p:cMediaNode" || c.name === "p:cmd");
    }
  };
  walk(timing, false);
  // 빌드 목록 (글 빌드 bldP · 차트 빌드 bldGraphic) 은 그 도형 종류에만 쓰는 것이라 옮기지 않고 뺀다.
  // PowerPoint 도 그룹 효과에는 빌드 항목을 쓰지 않는다 (COM 으로 만든 파일에서 확인)
  const bld = kid(timing, "p:bldLst");
  if (bld) {
    bld.children = bld.children.filter((c) => !(isNode(c) && set.has(c.attrs.spid)));
    if (!kids(bld).length) timing.children = timing.children.filter((c) => c !== bld);
  }
}

/** 묶기 풀기: 자식 좌표를 그룹 좌표계에서 슬라이드 좌표로 */
export function ungroup(pkg: Pkg, slide: string, id: string) {
  const tree = spTree(pkg, slide);
  const f = findShape(tree, id);
  if (!f || f.node.name !== "p:grpSp") return;
  const xf = path(f.node, "p:grpSpPr/a:xfrm");
  const n = (k: string, a: string) => Number(kid(xf, k)?.attrs[a] ?? 0);
  const [ox, oy, cx, cy, chx, chy, chw, chh] = [n("a:off", "x"), n("a:off", "y"), n("a:ext", "cx"), n("a:ext", "cy"), n("a:chOff", "x"), n("a:chOff", "y"), n("a:chExt", "cx"), n("a:chExt", "cy")];
  const sx = chw ? cx / chw : 1;
  const sy = chh ? cy / chh : 1;
  const children = kids(f.node).filter((c) => !/^p:(nvGrpSpPr|grpSpPr)$/.test(c.name));
  for (const c of children) {
    const x = c.name === "p:graphicFrame" ? kid(c, "p:xfrm") : path(c, c.name === "p:grpSp" ? "p:grpSpPr/a:xfrm" : "p:spPr/a:xfrm");
    const off = kid(x, "a:off");
    const ext = kid(x, "a:ext");
    if (off) off.attrs = { x: String(Math.round(ox + (Number(off.attrs.x) - chx) * sx)), y: String(Math.round(oy + (Number(off.attrs.y) - chy) * sy)) };
    if (ext) ext.attrs = { cx: String(Math.round(Number(ext.attrs.cx) * sx)), cy: String(Math.round(Number(ext.attrs.cy) * sy)) };
  }
  const i = f.parent.children.indexOf(f.node);
  f.parent.children.splice(i, 1, ...children);
  pruneTiming(pkg, slide);
  pkg.touch(slide);
}

/** 같은 도형을 복제 (새 id, 조금 옮겨서) */
export function duplicateShape(pkg: Pkg, slide: string, id: string, dx = 12, dy = 12): string | null {
  const tree = spTree(pkg, slide);
  const f = findShape(tree, id);
  if (!f) return null;
  const copy = clone(f.node);
  let nid = nextId(tree);
  const first = nid;
  for (const c of findAll(copy, "p:cNvPr")) c.attrs.id = String(nid++);
  for (const off of findAll(copy, "a:off").slice(0, 1)) off.attrs = { x: String(Number(off.attrs.x) + Math.round(dx * EMU)), y: String(Number(off.attrs.y) + Math.round(dy * EMU)) };
  f.parent.children.splice(f.parent.children.indexOf(f.node) + 1, 0, copy);
  pkg.touch(slide);
  return String(first);
}

/** 다른 슬라이드 (같은 파일) 로 도형 노드 붙여넣기 (그림 관계도 옮긴다) */
export function pasteNodes(pkg: Pkg, fromSlide: string, toSlide: string, nodes: XNode[], dx = 0, dy = 0, srcRels?: Rel[], boxes?: (Box | undefined)[]): string[] {
  const tree = spTree(pkg, toSlide);
  const ids: string[] = [];
  let nid = nextId(tree);
  for (const n of nodes) {
    const copy = clone(n);
    ids.push(String(nid));
    for (const c of findAll(copy, "p:cNvPr")) c.attrs.id = String(nid++);
    // 자리 표시자처럼 위치를 물려받던 도형은 지금 위치를 적어 둔다
    const box = boxes?.[nodes.indexOf(n)];
    if (box && !findAll(copy, "a:off").length) setBox(copy, box);
    const off = findAll(copy, "a:off")[0];
    if (off && (dx || dy)) off.attrs = { x: String(Number(off.attrs.x) + Math.round(dx * EMU)), y: String(Number(off.attrs.y) + Math.round(dy * EMU)) };
    // 관계 (그림 · 링크 · 차트 · SmartArt · OLE): r: 로 시작하는 모든 속성
    // 원본 슬라이드를 지웠으면 ("" ) 복사할 때 기억한 관계로
    const relOf = (v: string) => (fromSlide ? pkg.rel(fromSlide, v) : undefined) ?? srcRels?.find((r) => r.id === v);
    const walk = (x: XNode) => {
      for (const [k, v] of Object.entries(x.attrs)) {
        if (!/^r:/.test(k) || fromSlide === toSlide) continue;
        const rel = relOf(v);
        if (rel) x.attrs[k] = pkg.addRel(toSlide, rel.type, OWN_PART.test(rel.type) && !rel.external ? copyPartDeep(pkg, rel.target) : rel.target, rel.external);
      }
      kids(x).forEach(walk);
    };
    walk(copy);
    // 같은 슬라이드에 붙여 넣은 차트 · SmartArt 도 제 파트를 갖게
    if (fromSlide === toSlide) {
      const own = (x: XNode) => {
        for (const [k, v] of Object.entries(x.attrs)) {
          const rel = /^r:/.test(k) ? pkg.rel(toSlide, v) : undefined;
          if (rel && OWN_PART.test(rel.type) && !rel.external) x.attrs[k] = pkg.addRel(toSlide, rel.type, copyPartDeep(pkg, rel.target));
        }
        kids(x).forEach(own);
      };
      own(copy);
    }
    // 자리 표시자는 붙여 넣으면 보통 도형으로
    for (const ph of findAll(copy, "p:ph")) {
      const nvPr = findAll(copy, "p:nvPr").find((p) => p.children.includes(ph));
      if (nvPr) nvPr.children = nvPr.children.filter((c) => c !== ph);
    }
    tree.children.push(copy);
  }
  pkg.touch(toSlide);
  return ids;
}

// ───── 표 ─────

export function tableNode(frame: XNode): XNode | undefined {
  return find(frame, "a:tbl");
}

/** 행 (axis "r") · 열 ("c") 경계 at 에 걸친 병합을 푼다. inside: at 을 지우면 true (그 줄을 포함한 병합), 넣으면 false (가운데를 지나는 병합) */
function unmergeAcross(frame: XNode, axis: "r" | "c", at: number, inside: boolean) {
  const rows = kids(tableNode(frame), "a:tr");
  for (let r = 0; r < rows.length; r++) {
    const tcs = kids(rows[r], "a:tc");
    for (let c = 0; c < tcs.length; c++) {
      const tc = tcs[c];
      const span = Number((axis === "c" ? tc.attrs.gridSpan : tc.attrs.rowSpan) ?? 1);
      if (span <= 1) continue;
      const start = axis === "c" ? c : r;
      const hit = inside ? at >= start && at < start + span : at > start && at < start + span;
      if (hit) splitCell(frame, r, c);
    }
  }
}

export function tableAddRow(frame: XNode, at: number) {
  unmergeAcross(frame, "r", at, false);
  const tbl = tableNode(frame)!;
  const rows = kids(tbl, "a:tr");
  const src = rows[Math.min(at, rows.length - 1)] ?? rows[rows.length - 1];
  const copy = clone(src);
  for (const tc of kids(copy, "a:tc")) {
    const tx = kid(tc, "a:txBody");
    if (tx) tx.children = tx.children.filter((c) => !(isNode(c) && c.name === "a:p")).concat([el("a:p", {}, [el("a:endParaRPr", { lang: "ko-KR" })])]);
    delete tc.attrs.rowSpan;
    delete tc.attrs.vMerge;
  }
  const idx = tbl.children.indexOf(rows[Math.min(at, rows.length - 1)]) + (at >= rows.length ? 1 : 0);
  tbl.children.splice(at >= rows.length ? tbl.children.indexOf(rows[rows.length - 1]) + 1 : idx, 0, copy);
  syncFrameHeight(frame);
}

export function tableAddCol(frame: XNode, at: number) {
  unmergeAcross(frame, "c", at, false);
  const tbl = tableNode(frame)!;
  const grid = kid(tbl, "a:tblGrid")!;
  const cols = kids(grid, "a:gridCol");
  const ref = cols[Math.min(at, cols.length - 1)];
  const w = ref?.attrs.w ?? "914400";
  grid.children.splice(at >= cols.length ? grid.children.length : grid.children.indexOf(cols[at]), 0, el("a:gridCol", { w }));
  for (const tr of kids(tbl, "a:tr")) {
    const tcs = kids(tr, "a:tc");
    const src = tcs[Math.min(at, tcs.length - 1)];
    const copy = clone(src);
    const tx = kid(copy, "a:txBody");
    if (tx) tx.children = tx.children.filter((c) => !(isNode(c) && c.name === "a:p")).concat([el("a:p", {}, [el("a:endParaRPr", { lang: "ko-KR" })])]);
    delete copy.attrs.gridSpan;
    delete copy.attrs.hMerge;
    tr.children.splice(at >= tcs.length ? tr.children.indexOf(tcs[tcs.length - 1]) + 1 : tr.children.indexOf(tcs[at]), 0, copy);
  }
  syncFrameWidth(frame);
}

export function tableDeleteRow(frame: XNode, at: number) {
  const tbl = tableNode(frame)!;
  const rows = kids(tbl, "a:tr");
  if (rows.length <= 1) return;
  unmergeAcross(frame, "r", at, true);
  tbl.children = tbl.children.filter((c) => c !== rows[at]);
  syncFrameHeight(frame);
}

export function tableDeleteCol(frame: XNode, at: number) {
  const tbl = tableNode(frame)!;
  const grid = kid(tbl, "a:tblGrid")!;
  const cols = kids(grid, "a:gridCol");
  if (cols.length <= 1) return;
  unmergeAcross(frame, "c", at, true);
  grid.children = grid.children.filter((c) => c !== cols[at]);
  for (const tr of kids(tbl, "a:tr")) {
    const tcs = kids(tr, "a:tc");
    tr.children = tr.children.filter((c) => c !== tcs[at]);
  }
  syncFrameWidth(frame);
}

function syncFrameHeight(frame: XNode) {
  const tbl = tableNode(frame)!;
  const h = kids(tbl, "a:tr").reduce((a, r) => a + Number(r.attrs.h ?? 0), 0);
  const ext = path(frame, "p:xfrm/a:ext");
  if (ext) ext.attrs.cy = String(h);
}

function syncFrameWidth(frame: XNode) {
  const tbl = tableNode(frame)!;
  const w = kids(kid(tbl, "a:tblGrid"), "a:gridCol").reduce((a, c) => a + Number(c.attrs.w ?? 0), 0);
  const ext = path(frame, "p:xfrm/a:ext");
  if (ext) ext.attrs.cx = String(w);
}

export function cellNode(frame: XNode, r: number, c: number): XNode | undefined {
  return kids(kids(tableNode(frame), "a:tr")[r], "a:tc")[c];
}

export function setCellFill(tc: XNode, color: string | null) {
  const pr = ensure(tc, "a:tcPr");
  pr.children = pr.children.filter((c) => !(isNode(c) && FILLS.includes(c.name)));
  pr.children.push(color ? el("a:solidFill", {}, [el("a:srgbClr", { val: hex(color) })]) : el("a:noFill"));
}

/** 셀 병합 (오른쪽 · 아래 범위) */
export function mergeCells(frame: XNode, r1: number, c1: number, r2: number, c2: number) {
  const rows = kids(tableNode(frame), "a:tr");
  for (let r = r1; r <= r2; r++) {
    const tcs = kids(rows[r], "a:tc");
    for (let c = c1; c <= c2; c++) {
      const tc = tcs[c];
      if (!tc) continue;
      delete tc.attrs.gridSpan;
      delete tc.attrs.rowSpan;
      delete tc.attrs.hMerge;
      delete tc.attrs.vMerge;
      if (r === r1 && c === c1) {
        if (c2 > c1) tc.attrs.gridSpan = String(c2 - c1 + 1);
        if (r2 > r1) tc.attrs.rowSpan = String(r2 - r1 + 1);
      } else {
        if (c > c1) tc.attrs.hMerge = "1";
        if (r > r1) tc.attrs.vMerge = "1";
      }
    }
  }
}

export function splitCell(frame: XNode, r: number, c: number) {
  const tc = cellNode(frame, r, c);
  if (!tc) return;
  const gs = Number(tc.attrs.gridSpan ?? 1);
  const rs = Number(tc.attrs.rowSpan ?? 1);
  mergeCells(frame, r, c, r + rs - 1, c + gs - 1);
  const rows = kids(tableNode(frame), "a:tr");
  for (let rr = r; rr < r + rs; rr++)
    for (let cc = c; cc < c + gs; cc++) {
      const t = kids(rows[rr], "a:tc")[cc];
      if (t) for (const k of ["gridSpan", "rowSpan", "hMerge", "vMerge"]) delete t.attrs[k];
    }
}

// ───── 슬라이드 ─────

function presDoc(pkg: Pkg, presPath: string): XDoc {
  return pkg.xml(presPath)!;
}

export function slideIds(pkg: Pkg, presPath: string): XNode[] {
  return kids(kid(presDoc(pkg, presPath).root, "p:sldIdLst"), "p:sldId");
}

function addSlidePart(pkg: Pkg, presPath: string, doc: XDoc, layoutPath: string, at: number): string {
  const part = pkg.freeName("ppt/slides/", "slide", "xml");
  pkg.setXml(part, doc);
  pkg.addOverride(part, CT.slide);
  pkg.addRel(part, REL.slideLayout, layoutPath);
  const rId = pkg.addRel(presPath, REL.slide, part);
  const pres = presDoc(pkg, presPath);
  const list = ensure(pres.root, "p:sldIdLst", ["p:sldSz", "p:notesSz", "p:smartTags", "p:embeddedFontLst", "p:custShowLst", "p:photoAlbum", "p:custDataLst", "p:kinsoku", "p:defaultTextStyle", "p:modifyVerifier", "p:extLst"]);
  const ids = kids(list, "p:sldId").map((s) => Number(s.attrs.id));
  const id = Math.max(255, ...ids) + 1;
  const node = el("p:sldId", { id, "r:id": rId });
  const items = kids(list, "p:sldId");
  if (at >= items.length) list.children.push(node);
  else list.children.splice(list.children.indexOf(items[at]), 0, node);
  pkg.touch(presPath);
  return part;
}

const SLIDE_ROOT = () => el("p:sld", { "xmlns:a": NS_A, "xmlns:r": NS_R, "xmlns:p": NS_P });

/** 레이아웃으로 새 슬라이드 (자리 표시자를 빈 채로 가져온다) */
export function addSlide(pkg: Pkg, presPath: string, layoutPath: string, at: number): string {
  const layout = pkg.xml(layoutPath);
  const ltree = path(layout?.root, "p:cSld/p:spTree");
  const tree = el("p:spTree", {}, [el("p:nvGrpSpPr", {}, [el("p:cNvPr", { id: 1, name: "" }), el("p:cNvGrpSpPr"), el("p:nvPr")]), el("p:grpSpPr", {}, [el("a:xfrm", {}, [el("a:off", { x: 0, y: 0 }), el("a:ext", { cx: 0, cy: 0 }), el("a:chOff", { x: 0, y: 0 }), el("a:chExt", { cx: 0, cy: 0 })])])]);
  let id = 2;
  for (const n of kids(ltree)) {
    const ph = phOf(n);
    if (!ph || ["dt", "ftr", "sldNum"].includes(ph.type)) continue;
    const phNode = find(n, "p:ph")!;
    const name = kid(kids(n).find((k) => /^p:nv/.test(k.name)), "p:cNvPr")?.attrs.name ?? "";
    if (n.name === "p:sp")
      tree.children.push(el("p:sp", {}, [nvSp(id++, name, {}, clone(phNode)), el("p:spPr"), el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [el("a:endParaRPr", { lang: "ko-KR", altLang: "en-US" })])])]));
  }
  const doc: XDoc = { decl: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', root: SLIDE_ROOT() };
  doc.root.children.push(el("p:cSld", {}, [tree]), el("p:clrMapOvr", {}, [el("a:masterClrMapping")]));
  return addSlidePart(pkg, presPath, doc, layoutPath, at);
}

export function duplicateSlide(pkg: Pkg, presPath: string, slidePath: string, at: number): string {
  const doc = clone(pkg.xml(slidePath)!);
  const layout = pkg.relOfType(slidePath, REL.slideLayout)?.target ?? "";
  const part = addSlidePart(pkg, presPath, doc, layout, at);
  // 그림 · 차트 · 링크 관계도 같은 대상으로
  const map = new Map<string, string>();
  for (const r of pkg.rels(slidePath)) {
    if (r.type === REL.slideLayout || r.type === REL.notesSlide || r.type === REL.comments || r.type === REL.modernComments) continue;
    map.set(r.id, pkg.addRel(part, r.type, OWN_PART.test(r.type) && !r.external ? copyPartDeep(pkg, r.target) : r.target, r.external));
  }
  const walk = (x: XNode) => {
    for (const [k, v] of Object.entries(x.attrs)) if (/^r:/.test(k) && map.has(v)) x.attrs[k] = map.get(v)!;
    kids(x).forEach(walk);
  };
  walk(doc.root);
  pkg.touch(part);
  return part;
}

export function deleteSlide(pkg: Pkg, presPath: string, slidePath: string) {
  const pres = presDoc(pkg, presPath);
  const list = kid(pres.root, "p:sldIdLst");
  const rel = pkg.rels(presPath).find((r) => r.type === REL.slide && r.target === slidePath);
  if (!list || !rel) return;
  const numId = kids(list, "p:sldId").find((c) => c.attrs["r:id"] === rel.id)?.attrs.id;
  list.children = list.children.filter((c) => !(isNode(c) && c.attrs["r:id"] === rel.id));
  // 재구성한 쇼 (p:custShowLst) · 구역 (p14:sectionLst) 에서도 뺀다
  for (const sld of findAll(kid(pres.root, "p:custShowLst"), "p:sld")) if (sld.attrs["r:id"] === rel.id) for (const lst of findAll(pres.root, "p:sldLst")) lst.children = lst.children.filter((c) => c !== sld);
  if (numId) for (const lst of findAll(pres.root, "p14:sldIdLst")) lst.children = lst.children.filter((c) => !(isNode(c) && c.attrs.id === numId));
  pkg.removeRel(presPath, rel.id);
  // 다른 슬라이드 · 노트에서 이 슬라이드로 가는 링크 관계와 그 링크
  for (const part of pkg.parts()) {
    if (part.endsWith(".rels") || part === slidePath || !/\.xml$/.test(part) || !/^ppt\/(slides|notesSlides|slideLayouts|slideMasters)\//.test(part)) continue;
    const dead = pkg.rels(part).filter((r) => r.type === REL.slide && r.target === slidePath);
    if (!dead.length) continue;
    const ids = new Set(dead.map((r) => r.id));
    const doc = pkg.xml(part);
    if (doc) {
      const strip = (n: XNode) => {
        n.children = n.children.filter((c) => !(isNode(c) && /^a:hlink(Click|MouseOver)$/.test(c.name) && ids.has(c.attrs["r:id"])));
        kids(n).forEach(strip);
      };
      strip(doc.root);
      pkg.touch(part);
    }
    for (const r of dead) pkg.removeRel(part, r.id);
  }
  // 이 슬라이드의 메모 파트
  for (const t of [REL.comments, REL.modernComments]) {
    const c = pkg.relOfType(slidePath, t);
    if (c && !c.external) {
      pkg.remove(c.target);
      pkg.remove(relsOf(c.target));
      pkg.removeOverride(c.target);
    }
  }
  // 메모 슬라이드도
  const notes = pkg.relOfType(slidePath, REL.notesSlide);
  if (notes) {
    pkg.remove(notes.target);
    pkg.remove(relsOf(notes.target));
    pkg.removeOverride(notes.target);
  }
  pkg.remove(slidePath);
  pkg.remove(relsOf(slidePath));
  pkg.removeOverride(slidePath);
  pkg.touch(presPath);
}

export function moveSlide(pkg: Pkg, presPath: string, from: number, to: number) {
  const list = kid(presDoc(pkg, presPath).root, "p:sldIdLst")!;
  const items = kids(list, "p:sldId");
  const node = items[from];
  if (!node) return;
  list.children = list.children.filter((c) => c !== node);
  const rest = kids(list, "p:sldId");
  if (to >= rest.length) list.children.push(node);
  else list.children.splice(list.children.indexOf(rest[to]), 0, node);
  pkg.touch(presPath);
}

export function setHidden(pkg: Pkg, slidePath: string, hidden: boolean) {
  const root = pkg.xml(slidePath)!.root;
  if (hidden) root.attrs.show = "0";
  else delete root.attrs.show;
  pkg.touch(slidePath);
}

export function setLayout(pkg: Pkg, slidePath: string, layoutPath: string) {
  const rel = pkg.relOfType(slidePath, REL.slideLayout);
  if (rel) pkg.setRelTarget(slidePath, rel.id, layoutPath);
}

export function setBackground(pkg: Pkg, slidePath: string, f: FillSpec | null) {
  const cSld = kid(pkg.xml(slidePath)!.root, "p:cSld")!;
  removeKids(cSld, "p:bg");
  if (f) cSld.children.unshift(el("p:bg", {}, [el("p:bgPr", {}, [fillXml(f), el("a:effectLst")])]));
  pkg.touch(slidePath);
}

// ───── 전환 ─────

/** PowerPoint 2010 이전에도 있는 전환 (p:transition 의 자식) */
export const TRANSITIONS: { kind: string; label: string; dirs?: string[] }[] = [
  { kind: "none", label: "없음" },
  { kind: "cut", label: "자르기" },
  { kind: "fade", label: "페이드" },
  { kind: "push", label: "밀어내기", dirs: ["l", "r", "u", "d"] },
  { kind: "wipe", label: "닦아내기", dirs: ["l", "r", "u", "d"] },
  { kind: "split", label: "나누기" },
  { kind: "cover", label: "덮기", dirs: ["l", "r", "u", "d"] },
  { kind: "pull", label: "당기기", dirs: ["l", "r", "u", "d"] },
  { kind: "randomBar", label: "임의 막대" },
  { kind: "zoom", label: "확대/축소" },
  { kind: "dissolve", label: "디졸브" },
  { kind: "blinds", label: "블라인드" },
  { kind: "checker", label: "바둑판" },
  { kind: "circle", label: "원형" },
  { kind: "diamond", label: "다이아몬드" },
  { kind: "plus", label: "더하기" },
  { kind: "wedge", label: "부채꼴" },
  { kind: "wheel", label: "시계 방향 회전" },
  { kind: "newsflash", label: "뉴스 속보" },
];

export function setTransition(pkg: Pkg, slidePath: string, kind: string, dur: number, advClick: boolean, advTime?: number, dir?: string) {
  const root = pkg.xml(slidePath)!.root;
  const known = TRANSITIONS.find((t) => t.kind === kind);
  if (!known) {
    // p14 · p159 전환 (소용돌이 · 모핑 등): 요소는 그대로 두고 시간 · 넘기기만 고친다
    const spd = dur <= 500 ? "fast" : dur <= 750 ? "med" : "slow";
    for (const t of findAll(root, "p:transition")) {
      t.attrs.spd = spd;
      if (t.attrs["p14:dur"] !== undefined) t.attrs["p14:dur"] = String(Math.round(dur));
      if (advClick) delete t.attrs.advClick;
      else t.attrs.advClick = "0";
      if (advTime !== undefined) t.attrs.advTm = String(Math.round(advTime));
      else delete t.attrs.advTm;
    }
    pkg.touch(slidePath);
    return;
  }
  if (dir && !known.dirs?.includes(dir)) dir = known.dirs?.[0];
  // 이전 전환 (mc 안 포함) 지우기
  root.children = root.children.filter((c) => !(isNode(c) && (c.name === "p:transition" || (c.name === "mc:AlternateContent" && find(c, "p:transition")))));
  if (kind === "none" && advClick && advTime === undefined) {
    pkg.touch(slidePath);
    return;
  }
  const spd = dur <= 500 ? "fast" : dur <= 750 ? "med" : "slow";
  const t = el("p:transition", { spd, advClick: advClick ? undefined : "0", advTm: advTime !== undefined ? Math.round(advTime) : undefined });
  if (kind !== "none") {
    const attrs: Record<string, string | undefined> = {};
    if (dir && ["push", "wipe", "cover", "pull"].includes(kind)) attrs.dir = dir;
    if (kind === "split") attrs.orient = "horz";
    t.children.push(el(`p:${kind}`, attrs));
  }
  // p:timing · p:extLst 앞
  const at = root.children.findIndex((c) => isNode(c) && (c.name === "p:timing" || c.name === "p:extLst"));
  if (at < 0) root.children.push(t);
  else root.children.splice(at, 0, t);
  pkg.touch(slidePath);
  void transitionNode;
}

// ───── 애니메이션 ─────

export const EFFECTS: { cls: Effect["cls"]; preset: number; label: string }[] = [
  { cls: "entr", preset: 1, label: "나타내기" },
  { cls: "entr", preset: 10, label: "페이드" },
  { cls: "entr", preset: 2, label: "날아오기" },
  { cls: "entr", preset: 22, label: "닦아내기" },
  { cls: "entr", preset: 53, label: "확대/축소" },
  { cls: "emph", preset: 8, label: "회전" },
  { cls: "emph", preset: 6, label: "커지기/줄어들기" },
  { cls: "emph", preset: 9, label: "투명" },
  { cls: "exit", preset: 1, label: "사라지기" },
  { cls: "exit", preset: 10, label: "페이드 (끝내기)" },
  { cls: "exit", preset: 2, label: "날아가기" },
  { cls: "exit", preset: 22, label: "닦아내기 (끝내기)" },
  { cls: "exit", preset: 53, label: "확대/축소 (끝내기)" },
];

export function effectLabel(e: Effect): string {
  return EFFECTS.find((x) => x.cls === e.cls && x.preset === e.preset)?.label ?? `${e.cls === "entr" ? "나타내기" : e.cls === "exit" ? "끝내기" : e.cls === "emph" ? "강조" : "이동 경로"} ${e.preset}`;
}

/** 효과 목록 → p:timing (주 순서). 이동 경로 등 모르는 효과는 넘긴 그대로 둘 수 없어 슬라이드 쪽에서 막는다 */
export function setEffects(pkg: Pkg, slidePath: string, effects: Effect[]) {
  const root = pkg.xml(slidePath)!.root;
  removeKids(root, "p:timing");
  if (!effects.length) {
    pkg.touch(slidePath);
    return;
  }
  let id = 3;
  const tgt = (spid: string) => el("p:tgtEl", {}, [el("p:spTgt", { spid })]);
  const cond = (delay: string | number) => el("p:stCondLst", {}, [el("p:cond", { delay })]);
  const behaviors = (e: Effect): XNode[] => {
    const dur = Math.round(e.dur);
    const vis = (v: string) => el("p:set", {}, [el("p:cBhvr", {}, [el("p:cTn", { id: id++, dur: 1, fill: "hold" }, [cond(e.cls === "exit" ? dur - 1 : 0)]), tgt(e.spid), el("p:attrNameLst", {}, [el("p:attrName", {}, ["style.visibility"])])]), el("p:to", {}, [el("p:strVal", { val: v })])]);
    const anim = (attr: string, from: string, to: string) =>
      el("p:anim", { calcmode: "lin", valueType: "num" }, [
        el("p:cBhvr", { additive: "base" }, [el("p:cTn", { id: id++, dur, fill: "hold" }), tgt(e.spid), el("p:attrNameLst", {}, [el("p:attrName", {}, [attr])])]),
        el("p:tavLst", {}, [el("p:tav", { tm: 0 }, [el("p:val", {}, [el("p:strVal", { val: from })])]), el("p:tav", { tm: 100000 }, [el("p:val", {}, [el("p:strVal", { val: to })])])]),
      ]);
    const effect = (filter: string) => el("p:animEffect", { transition: e.cls === "exit" ? "out" : "in", filter }, [el("p:cBhvr", {}, [el("p:cTn", { id: id++, dur }), tgt(e.spid)])]);
    if (e.cls === "entr" || e.cls === "exit") {
      const inOut = e.cls === "entr";
      const out: XNode[] = [];
      if (inOut) out.push(vis("visible"));
      switch (e.preset) {
        case 10:
          out.push(effect("fade"));
          break;
        case 2:
          out.push(anim("ppt_x", "#ppt_x", "#ppt_x"), anim("ppt_y", inOut ? "1+#ppt_h/2" : "#ppt_y", inOut ? "#ppt_y" : "1+#ppt_h/2"));
          break;
        case 22:
          out.push(effect("wipe(left)"));
          break;
        case 53:
          out.push(anim("ppt_w", inOut ? "0" : "#ppt_w", inOut ? "#ppt_w" : "0"), anim("ppt_h", inOut ? "0" : "#ppt_h", inOut ? "#ppt_h" : "0"), effect("fade"));
          break;
      }
      if (!inOut) out.push(vis("hidden"));
      return out;
    }
    switch (e.preset) {
      case 8:
        return [el("p:animRot", { by: "21600000" }, [el("p:cBhvr", {}, [el("p:cTn", { id: id++, dur, fill: "hold" }), tgt(e.spid), el("p:attrNameLst", {}, [el("p:attrName", {}, ["r"])])])])];
      case 6:
        return [el("p:animScale", {}, [el("p:cBhvr", {}, [el("p:cTn", { id: id++, dur, fill: "hold" }), tgt(e.spid)]), el("p:by", { x: "150000", y: "150000" })])];
      default:
        return [el("p:set", {}, [el("p:cBhvr", {}, [el("p:cTn", { id: id++, dur, fill: "hold" }), tgt(e.spid), el("p:attrNameLst", {}, [el("p:attrName", {}, ["style.opacity"])])]), el("p:to", {}, [el("p:strVal", { val: "0.5" })])])];
    }
  };
  // 클릭 묶음 → 그 안의 (함께 · 다음) 덩이
  const groups: Effect[][][] = [];
  for (const e of effects) {
    if (e.trigger === "click" || !groups.length) groups.push([[e]]);
    else if (e.trigger === "with") groups[groups.length - 1][groups[groups.length - 1].length - 1].push(e);
    else groups[groups.length - 1].push([e]);
  }
  const clickPars = groups.map((g) => {
    let start = 0;
    const inner = g.map((chunk) => {
      const par = el("p:par", {}, [
        el("p:cTn", { id: id++, fill: "hold" }, [
          cond(start),
          el(
            "p:childTnLst",
            {},
            chunk.map((e, i) => {
              const ctnId = id++;
              return el("p:par", {}, [
                el("p:cTn", { id: ctnId, presetID: e.preset, presetClass: e.cls, presetSubtype: e.sub ?? (e.preset === 2 ? 4 : 0), fill: "hold", nodeType: i === 0 ? (e.trigger === "with" ? "withEffect" : e.trigger === "after" ? "afterEffect" : "clickEffect") : "withEffect" }, [cond(Math.round(e.delay)), el("p:childTnLst", {}, behaviors(e))]),
              ]);
            }),
          ),
        ]),
      ]);
      start += Math.max(...chunk.map((e) => e.dur + e.delay));
      return par;
    });
    const auto = g === groups[0] && g[0][0].trigger !== "click";
    const st = auto ? el("p:stCondLst", {}, [el("p:cond", { delay: "indefinite" }), el("p:cond", { evt: "onBegin", delay: 0 }, [el("p:tn", { val: 2 })])]) : cond("indefinite");
    return el("p:par", {}, [el("p:cTn", { id: id++, fill: "hold" }, [st, el("p:childTnLst", {}, inner)])]);
  });
  const timing = el("p:timing", {}, [
    el("p:tnLst", {}, [
      el("p:par", {}, [
        el("p:cTn", { id: 1, dur: "indefinite", restart: "never", nodeType: "tmRoot" }, [
          el("p:childTnLst", {}, [
            el("p:seq", { concurrent: "1", nextAc: "seek" }, [
              el("p:cTn", { id: 2, dur: "indefinite", nodeType: "mainSeq" }, [el("p:childTnLst", {}, clickPars)]),
              el("p:prevCondLst", {}, [el("p:cond", { evt: "onPrev", delay: 0 }, [el("p:tgtEl", {}, [el("p:sldTgt")])])]),
              el("p:nextCondLst", {}, [el("p:cond", { evt: "onNext", delay: 0 }, [el("p:tgtEl", {}, [el("p:sldTgt")])])]),
            ]),
          ]),
        ]),
      ]),
    ]),
  ]);
  const at = root.children.findIndex((c) => isNode(c) && c.name === "p:extLst");
  if (at < 0) root.children.push(timing);
  else root.children.splice(at, 0, timing);
  pkg.touch(slidePath);
}

// ───── 메모 ─────

export function setNotes(pkg: Pkg, slidePath: string, text: string): boolean {
  let rel = pkg.relOfType(slidePath, REL.notesSlide);
  if (!rel) {
    const presRel = pkg.rels("").find((r) => r.type === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument");
    const master = presRel ? pkg.relOfType(presRel.target, REL.notesMaster) ?? ensureNotesMaster(pkg, presRel.target) : undefined;
    if (!master) return false;
    const part = pkg.freeName("ppt/notesSlides/", "notesSlide", "xml");
    const doc: XDoc = {
      decl: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      root: el("p:notes", { "xmlns:a": NS_A, "xmlns:r": NS_R, "xmlns:p": NS_P }, [
        el("p:cSld", {}, [
          el("p:spTree", {}, [
            el("p:nvGrpSpPr", {}, [el("p:cNvPr", { id: 1, name: "" }), el("p:cNvGrpSpPr"), el("p:nvPr")]),
            el("p:grpSpPr"),
            el("p:sp", {}, [el("p:nvSpPr", {}, [el("p:cNvPr", { id: 2, name: "슬라이드 이미지 개체 틀 1" }), el("p:cNvSpPr", {}, [el("a:spLocks", { noGrp: "1", noRot: "1", noChangeAspect: "1" })]), el("p:nvPr", {}, [el("p:ph", { type: "sldImg" })])]), el("p:spPr")]),
            el("p:sp", {}, [el("p:nvSpPr", {}, [el("p:cNvPr", { id: 3, name: "슬라이드 노트 개체 틀 2" }), el("p:cNvSpPr", {}, [el("a:spLocks", { noGrp: "1" })]), el("p:nvPr", {}, [el("p:ph", { type: "body", idx: "1" })])]), el("p:spPr"), el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p")])]),
          ]),
        ]),
        el("p:clrMapOvr", {}, [el("a:masterClrMapping")]),
      ]),
    };
    pkg.setXml(part, doc);
    pkg.addOverride(part, CT.notesSlide);
    pkg.addRel(part, REL.notesMaster, master.target);
    pkg.addRel(part, REL.slide, slidePath);
    pkg.addRel(slidePath, REL.notesSlide, part);
    rel = pkg.relOfType(slidePath, REL.notesSlide);
  }
  const doc = pkg.xml(rel!.target)!;
  const body = kids(path(doc.root, "p:cSld/p:spTree")).find((n) => phOf(n)?.type === "body");
  if (!body) return false;
  setText(body, text.split("\n").map((t) => ({ runs: t ? [{ text: t }] : [] })));
  pkg.touch(rel!.target);
  return true;
}

/** 노트 마스터가 없는 파일 (새로 만든 것 등) 에 PowerPoint 기본과 같은 노트 마스터를 만든다. 노트 마스터는 제 테마를 따로 가진다 */
function ensureNotesMaster(pkg: Pkg, presPath: string) {
  const themeRel = pkg.relOfType(presPath, REL.theme) ?? pkg.rels(presPath).filter((r) => r.type === REL.slideMaster).map((m) => pkg.relOfType(m.target, REL.theme)).find(Boolean);
  const themeSrc = themeRel ? pkg.bytes(themeRel.target) : undefined;
  if (!themeSrc) return undefined;
  const theme = pkg.freeName("ppt/theme/", "theme", "xml");
  pkg.setBytes(theme, themeSrc);
  pkg.addOverride(theme, "application/vnd.openxmlformats-officedocument.theme+xml");
  const part = "ppt/notesMasters/notesMaster1.xml";
  const ph = (id: number, name: string, type: string, idx: string | null, x: number, y: number, w: number, h: number, body: boolean) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"${type === "sldImg" ? ' noRot="1" noChangeAspect="1"' : ""}/></p:cNvSpPr><p:nvPr><p:ph type="${type}"${idx ? ` idx="${idx}"` : ""}/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${type === "sldImg" ? '<a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln>' : ""}</p:spPr>${body ? '<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody>' : ""}</p:sp>`;
  const lvl = (n: number) => `<a:lvl${n}pPr marL="${(n - 1) * 457200}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notesMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${ph(2, "머리글 개체 틀 1", "hdr", null, 0, 0, 2971800, 458788, true)}${ph(3, "날짜 개체 틀 2", "dt", "1", 3884613, 0, 2971800, 458788, true)}${ph(4, "슬라이드 이미지 개체 틀 3", "sldImg", "2", 685800, 1143000, 5486400, 3086100, false)}${ph(5, "슬라이드 노트 개체 틀 4", "body", "3", 685800, 4400550, 5486400, 3600450, true)}${ph(6, "바닥글 개체 틀 5", "ftr", "4", 0, 8685213, 2971800, 458787, true)}${ph(7, "슬라이드 번호 개체 틀 6", "sldNum", "5", 3884613, 8685213, 2971800, 458787, true)}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:notesStyle>${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(lvl).join("")}</p:notesStyle></p:notesMaster>`;
  pkg.setXml(part, parseXml(xml));
  pkg.addOverride(part, "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml");
  pkg.addRel(part, REL.theme, theme);
  const rId = pkg.addRel(presPath, REL.notesMaster, part);
  const pres = pkg.xml(presPath)!;
  const lst = ensure(pres.root, "p:notesMasterIdLst", ["p:handoutMasterIdLst", "p:sldIdLst", "p:sldSz", "p:notesSz"]);
  lst.children = [el("p:notesMasterId", { "r:id": rId })];
  pkg.touch(presPath);
  return pkg.relOfType(presPath, REL.notesMaster);
}

// ───── 문서 ─────

export function setSlideSize(pkg: Pkg, presPath: string, w: number, h: number) {
  const sz = kid(pkg.xml(presPath)!.root, "p:sldSz");
  if (!sz) return;
  sz.attrs.cx = emu(w);
  sz.attrs.cy = emu(h);
  delete sz.attrs.type;
  pkg.touch(presPath);
}

/** 모든 슬라이드 도형을 비율로 (슬라이드 크기 바꿀 때) */
export function scaleSlide(pkg: Pkg, slidePath: string, sx: number, sy: number) {
  const tree = spTree(pkg, slidePath);
  for (const c of kids(tree)) {
    const x = c.name === "p:graphicFrame" ? kid(c, "p:xfrm") : path(c, c.name === "p:grpSp" ? "p:grpSpPr/a:xfrm" : "p:spPr/a:xfrm");
    const off = kid(x, "a:off");
    const ext = kid(x, "a:ext");
    if (off) off.attrs = { x: String(Math.round(Number(off.attrs.x) * sx)), y: String(Math.round(Number(off.attrs.y) * sy)) };
    if (ext) ext.attrs = { cx: String(Math.round(Number(ext.attrs.cx) * sx)), cy: String(Math.round(Number(ext.attrs.cy) * sy)) };
  }
  pkg.touch(slidePath);
}

export function setThemeColors(pkg: Pkg, themePath: string, colors: Record<string, string>) {
  const scheme = find(pkg.xml(themePath)?.root, "a:clrScheme");
  if (!scheme) return;
  for (const [k, v] of Object.entries(colors)) {
    const n = kid(scheme, `a:${k}`);
    if (!n) continue;
    n.children = [el("a:srgbClr", { val: hex(v) })];
  }
  pkg.touch(themePath);
}

export function setThemeFonts(pkg: Pkg, themePath: string, major: string, minor: string) {
  const fs = find(pkg.xml(themePath)?.root, "a:fontScheme");
  for (const [k, v] of [["a:majorFont", major], ["a:minorFont", minor]] as const) {
    const f = kid(fs, k);
    if (!f) continue;
    const latin = kid(f, "a:latin");
    if (latin) latin.attrs.typeface = v;
    const ea = kid(f, "a:ea");
    if (ea) ea.attrs.typeface = v;
    const hang = kids(f, "a:font").find((x) => x.attrs.script === "Hang");
    if (hang) hang.attrs.typeface = v;
  }
  pkg.touch(themePath);
}

/** 바닥글 · 날짜 · 번호 자리 표시자를 슬라이드에 넣거나 뺀다 (레이아웃 것을 가져온다) */
export function setHeaderFooter(pkg: Pkg, slidePath: string, opts: { date: boolean; dateText?: string; number: boolean; footer: boolean; footerText: string }) {
  const tree = spTree(pkg, slidePath);
  const layoutPath = pkg.relOfType(slidePath, REL.slideLayout)?.target ?? "";
  const ltree = path(pkg.xml(layoutPath)?.root, "p:cSld/p:spTree");
  for (const [type, on] of [["dt", opts.date], ["sldNum", opts.number], ["ftr", opts.footer]] as const) {
    const exist = kids(tree).find((n) => phOf(n)?.type === type);
    if (!on) {
      if (exist) tree.children = tree.children.filter((c) => c !== exist);
      continue;
    }
    if (exist) {
      if (type === "ftr") setText(exist, [{ runs: [{ text: opts.footerText }] }]);
      continue;
    }
    const lph = kids(ltree).find((n) => phOf(n)?.type === type);
    if (!lph) continue;
    const id = nextId(tree);
    const phNode = clone(find(lph, "p:ph")!);
    const run: XNode =
      type === "sldNum"
        ? el("a:fld", { id: "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}", type: "slidenum" }, [el("a:rPr", { lang: "ko-KR", altLang: "en-US" }), el("a:t", {}, ["‹#›"])])
        : type === "dt"
          ? opts.dateText
            ? el("a:r", {}, [el("a:rPr", { lang: "ko-KR", altLang: "en-US" }), el("a:t", {}, [opts.dateText])])
            : el("a:fld", { id: "{8A8EA6BE-8C5A-4B4F-9E2C-1D1A0B9E3C11}", type: "datetimeFigureOut" }, [el("a:rPr", { lang: "ko-KR", altLang: "en-US" }), el("a:t", {}, [new Date().toLocaleDateString("ko-KR")])])
          : el("a:r", {}, [el("a:rPr", { lang: "ko-KR", altLang: "en-US" }), el("a:t", {}, [opts.footerText])]);
    tree.children.push(el("p:sp", {}, [nvSp(id, type === "dt" ? "날짜 개체 틀" : type === "ftr" ? "바닥글 개체 틀" : "슬라이드 번호 개체 틀", {}, phNode), el("p:spPr"), el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [run])])]));
  }
  pkg.touch(slidePath);
}

/** 바꾸기 (모든 a:t). 바꾼 개수 */
export function replaceAll(pkg: Pkg, slides: string[], find_: string, to: string, caseSensitive: boolean): number {
  if (!find_) return 0;
  let n = 0;
  const re = new RegExp(find_.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "g" : "gi");
  for (const s of slides) {
    let changed = false;
    for (const t of findAll(pkg.xml(s)!.root, "a:t")) {
      const v = textOf(t);
      const next = v.replace(re, () => {
        n++;
        return to;
      });
      if (next !== v) {
        t.children = [next];
        changed = true;
      }
    }
    if (changed) pkg.touch(s);
  }
  return n;
}

/** 새 빈 프레젠테이션 (16:9, 마스터 · 레이아웃 · 테마 최소) */
export function blankPptx(): Record<string, string> {
  return {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/slideLayouts/slideLayout2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL.slideMaster}" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="${REL.slide}" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${REL.theme}" Target="theme/theme1.xml"/></Relationships>`,
    "ppt/slideMasters/slideMaster1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="제목 개체 틀 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="텍스트 개체 틀 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="1825625"/><a:ext cx="10515600" cy="4351338"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="4400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="2800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr><a:lvl2pPr marL="685800" indent="-228600"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="500"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="2400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl2pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL.slideLayout}" Target="../slideLayouts/slideLayout2.xml"/><Relationship Id="rId3" Type="${REL.theme}" Target="../theme/theme1.xml"/></Relationships>`,
    "ppt/slideLayouts/slideLayout1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="title" preserve="1"><p:cSld name="제목 슬라이드"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="제목 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1524000" y="1122363"/><a:ext cx="9144000" cy="2387600"/></a:xfrm></p:spPr><p:txBody><a:bodyPr anchor="b"/><a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="6000"/></a:lvl1pPr></a:lstStyle><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="부제목 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1524000" y="3602038"/><a:ext cx="9144000" cy="1655762"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="2400"/></a:lvl1pPr></a:lstStyle><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL.slideMaster}" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    "ppt/slideLayouts/slideLayout2.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="obj" preserve="1"><p:cSld name="제목 및 내용"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="제목 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="내용 개체 틀 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout2.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL.slideMaster}" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="제목 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="부제목 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
    "ppt/theme/theme1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="${NS_A}" name="Office 테마"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="0E2841"/></a:dk2><a:lt2><a:srgbClr val="E8E8E8"/></a:lt2><a:accent1><a:srgbClr val="156082"/></a:accent1><a:accent2><a:srgbClr val="E97132"/></a:accent2><a:accent3><a:srgbClr val="196B24"/></a:accent3><a:accent4><a:srgbClr val="0F9ED5"/></a:accent4><a:accent5><a:srgbClr val="A02B93"/></a:accent5><a:accent6><a:srgbClr val="4EA72E"/></a:accent6><a:hlink><a:srgbClr val="467886"/></a:hlink><a:folHlink><a:srgbClr val="96607D"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Aptos Display"/><a:ea typeface="맑은 고딕"/><a:cs typeface=""/><a:font script="Hang" typeface="맑은 고딕"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/><a:ea typeface="맑은 고딕"/><a:cs typeface=""/><a:font script="Hang" typeface="맑은 고딕"/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  };
}

export { parseXml };
