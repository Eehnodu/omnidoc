/** 슬라이드 메모 (검토 › 메모): 옛 메모 (p:cmLst) 와 새 메모 (p188) 를 읽고, 새로 다는 것은 옛 형식으로 쓴다 */
import { CT, Pkg, REL } from "./pkg";
import { el, find, findAll, kid, kids, textOf, XDoc } from "./xml";
import { NS_P } from "./edit";

export interface SlideComment {
  id: string;
  author: string;
  date: string;
  text: string;
  x: number;
  y: number;
  modern: boolean;
  replies: { author: string; date: string; text: string }[];
}

const AUTHORS = "ppt/commentAuthors.xml";

function presPath(pkg: Pkg): string {
  return pkg.rels("").find((r) => r.type.endsWith("/officeDocument"))?.target ?? "ppt/presentation.xml";
}

export function readComments(pkg: Pkg, slidePath: string): SlideComment[] {
  const out: SlideComment[] = [];
  // 옛 메모
  const legacy = pkg.relOfType(slidePath, REL.comments);
  if (legacy) {
    const names = new Map<string, string>();
    const ad = pkg.xml(AUTHORS);
    for (const a of kids(ad?.root, "p:cmAuthor")) names.set(a.attrs.id, a.attrs.name);
    for (const cm of kids(pkg.xml(legacy.target)?.root, "p:cm")) {
      const pos = kid(cm, "p:pos");
      out.push({ id: `L${cm.attrs.authorId}-${cm.attrs.idx}`, author: names.get(cm.attrs.authorId) ?? "", date: cm.attrs.dt ?? "", text: textOf(kid(cm, "p:text")), x: Number(pos?.attrs.x ?? 0) / 8, y: Number(pos?.attrs.y ?? 0) / 8, modern: false, replies: [] });
    }
  }
  // 새 메모
  const modern = pkg.relOfType(slidePath, REL.modernComments);
  if (modern) {
    const authorsRel = pkg.relOfType(presPath(pkg), REL.authors);
    const names = new Map<string, string>();
    for (const a of findAll(pkg.xml(authorsRel?.target ?? "")?.root, "p188:author")) names.set(a.attrs.id, a.attrs.name);
    for (const cm of kids(pkg.xml(modern.target)?.root, "p188:cm")) {
      const txt = (n: Parameters<typeof find>[0]) => findAll(kid(n, "p188:txBody"), "a:t").map((t) => textOf(t)).join("");
      const pos = find(cm, "p188:pos") ?? find(cm, "a:off");
      out.push({
        id: `M${cm.attrs.id}`,
        author: names.get(cm.attrs.authorId) ?? "",
        date: cm.attrs.created ?? "",
        text: txt(cm),
        x: Number(pos?.attrs.x ?? 0) / 12700,
        y: Number(pos?.attrs.y ?? 0) / 12700,
        modern: true,
        replies: kids(kid(cm, "p188:replyLst"), "p188:reply").map((r) => ({ author: names.get(r.attrs.authorId) ?? "", date: r.attrs.created ?? "", text: txt(r) })),
      });
    }
  }
  return out;
}

function authorsDoc(pkg: Pkg): XDoc {
  let d = pkg.xml(AUTHORS);
  if (!d) {
    d = { decl: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', root: el("p:cmAuthorLst", { "xmlns:a": "http://schemas.openxmlformats.org/drawingml/2006/main", "xmlns:r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "xmlns:p": NS_P }) };
    pkg.setXml(AUTHORS, d);
    pkg.addOverride(AUTHORS, CT.commentAuthors);
    pkg.addRel(presPath(pkg), REL.commentAuthors, AUTHORS);
  }
  return d;
}

/** 옛 형식 메모 달기 (x, y: pt) */
export function addComment(pkg: Pkg, slidePath: string, author: string, text: string, x: number, y: number) {
  const ad = authorsDoc(pkg);
  let a = kids(ad.root, "p:cmAuthor").find((n) => n.attrs.name === author);
  if (!a) {
    // 기존 id 가 비거나 1 부터 시작해도 겹치지 않게
    const id = Math.max(-1, ...kids(ad.root, "p:cmAuthor").map((n) => Number(n.attrs.id) || 0)) + 1;
    a = el("p:cmAuthor", { id, name: author, initials: author.slice(0, 2), lastIdx: 0, clrIdx: id % 8 });
    ad.root.children.push(a);
  }
  const idx = Number(a.attrs.lastIdx ?? 0) + 1;
  a.attrs.lastIdx = String(idx);
  pkg.touch(AUTHORS);
  let rel = pkg.relOfType(slidePath, REL.comments);
  if (!rel) {
    const part = pkg.freeName("ppt/comments/", "comment", "xml");
    pkg.setXml(part, { decl: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', root: el("p:cmLst", { "xmlns:a": "http://schemas.openxmlformats.org/drawingml/2006/main", "xmlns:r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "xmlns:p": NS_P }) });
    pkg.addOverride(part, CT.comments);
    pkg.addRel(slidePath, REL.comments, part);
    rel = pkg.relOfType(slidePath, REL.comments)!;
  }
  const doc = pkg.xml(rel.target)!;
  const dt = new Date().toISOString().slice(0, 19) + ".000";
  doc.root.children.push(el("p:cm", { authorId: a.attrs.id, dt, idx }, [el("p:pos", { x: Math.round(x * 8), y: Math.round(y * 8) }), el("p:text", {}, [text])]));
  pkg.touch(rel.target);
}

export function deleteComment(pkg: Pkg, slidePath: string, id: string) {
  if (id.startsWith("L")) {
    const rel = pkg.relOfType(slidePath, REL.comments);
    const doc = rel ? pkg.xml(rel.target) : undefined;
    if (!doc) return;
    const [aid, idx] = id.slice(1).split("-");
    doc.root.children = doc.root.children.filter((c) => !(typeof c === "object" && c.attrs.authorId === aid && c.attrs.idx === idx));
    pkg.touch(rel!.target);
  } else {
    const rel = pkg.relOfType(slidePath, REL.modernComments);
    const doc = rel ? pkg.xml(rel.target) : undefined;
    if (!doc) return;
    doc.root.children = doc.root.children.filter((c) => !(typeof c === "object" && c.attrs.id === id.slice(1)));
    pkg.touch(rel!.target);
  }
}
