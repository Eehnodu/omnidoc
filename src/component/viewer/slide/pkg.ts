/** OPC 패키지 (PPTX): 파트 · 관계 · 콘텐츠 형식. 고친 파트만 다시 쓰고 나머지는 원본 바이트 그대로 저장한다. */
import { inflate, makeEntry, readZip, writeZip, ZipEntry } from "./zip";
import { el, kids, parseXml, serializeXml, XDoc } from "./xml";

export interface Rel {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

export const REL = {
  officeDocument: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  slide: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
  slideLayout: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout",
  slideMaster: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster",
  theme: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme",
  image: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  notesSlide: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide",
  notesMaster: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster",
  hyperlink: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
  chart: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
  diagramDrawing: "http://schemas.microsoft.com/office/2007/relationships/diagramDrawing",
  comments: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
  commentAuthors: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors",
  modernComments: "http://schemas.microsoft.com/office/2018/10/relationships/comments",
  authors: "http://schemas.microsoft.com/office/2018/10/relationships/authors",
  coreProps: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  video: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/video",
  media: "http://schemas.microsoft.com/office/2007/relationships/media",
};

export const CT = {
  slide: "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
  notesSlide: "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml",
  comments: "application/vnd.openxmlformats-officedocument.presentationml.comments+xml",
  commentAuthors: "application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml",
};

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", svg: "image/svg+xml", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf", mp4: "video/mp4", m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav" };
export const mimeOf = (path: string) => MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

/** 파트 경로 정규화 ("ppt/slides/../media/a.png" → "ppt/media/a.png") */
export function normPath(p: string): string {
  const out: string[] = [];
  for (const s of p.replace(/\\/g, "/").split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") out.pop();
    else out.push(s);
  }
  return out.join("/");
}

export const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/") + 1);
export const relsOf = (p: string) => `${dirOf(p)}_rels/${p.slice(p.lastIndexOf("/") + 1)}.rels`;

/** 다른 파트를 가리키는 상대 경로 */
export function relative(from: string, to: string): string {
  const a = dirOf(from).split("/").filter(Boolean);
  const b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill(".."), ...b.slice(i)].join("/");
}

export class Pkg {
  private order: string[] = [];
  private original = new Map<string, ZipEntry>();
  private raw = new Map<string, Uint8Array>();
  private docs = new Map<string, XDoc>();
  private dirty = new Set<string>();
  private replaced = new Map<string, Uint8Array>();
  private removed = new Set<string>();
  private urls = new Map<string, string>();

  static async open(bytes: Uint8Array): Promise<Pkg> {
    const p = new Pkg();
    for (const e of readZip(bytes)) {
      if (e.name.endsWith("/")) continue;
      p.order.push(e.name);
      p.original.set(e.name, e);
      p.raw.set(e.name, await inflate(e));
    }
    return p;
  }

  parts(): string[] {
    // 새로 만들었다가 지운 파트도 빼야 한다 (빈 파트로 저장되던 것 — 검토 지적 2026-11-30)
    return [...this.order.filter((n) => !this.removed.has(n)), ...[...this.replaced.keys()].filter((n) => !this.order.includes(n) && !this.removed.has(n))];
  }

  has(path: string): boolean {
    return !this.removed.has(path) && (this.raw.has(path) || this.replaced.has(path) || this.docs.has(path));
  }

  bytes(path: string): Uint8Array | undefined {
    if (this.removed.has(path)) return undefined;
    if (this.dirty.has(path)) return new TextEncoder().encode(serializeXml(this.docs.get(path)!));
    return this.replaced.get(path) ?? this.raw.get(path);
  }

  /** XML 파트 (읽은 것을 기억; 고치면 touch) */
  xml(path: string): XDoc | undefined {
    if (this.removed.has(path)) return undefined;
    let d = this.docs.get(path);
    if (d) return d;
    const b = this.replaced.get(path) ?? this.raw.get(path);
    if (!b) return undefined;
    d = parseXml(new TextDecoder().decode(b));
    this.docs.set(path, d);
    return d;
  }

  touch(path: string) {
    this.dirty.add(path);
  }

  setXml(path: string, doc: XDoc) {
    this.removed.delete(path);
    this.docs.set(path, doc);
    this.dirty.add(path);
    if (!this.order.includes(path) && !this.replaced.has(path)) this.replaced.set(path, new Uint8Array());
  }

  setBytes(path: string, data: Uint8Array) {
    this.removed.delete(path);
    this.replaced.set(path, data);
    this.docs.delete(path);
    this.dirty.delete(path);
    const u = this.urls.get(path);
    if (u) URL.revokeObjectURL(u);
    this.urls.delete(path);
  }

  remove(path: string) {
    this.removed.add(path);
    this.dirty.delete(path);
    this.docs.delete(path);
  }

  /** 그림 · 미디어 주소 (blob URL) */
  url(path: string): string | undefined {
    let u = this.urls.get(path);
    if (u) return u;
    const b = this.bytes(path);
    if (!b) return undefined;
    u = URL.createObjectURL(new Blob([b as BlobPart], { type: mimeOf(path) }));
    this.urls.set(path, u);
    return u;
  }

  // ───── 관계 ─────

  rels(path: string): Rel[] {
    const doc = this.xml(relsOf(path));
    if (!doc) return [];
    return kids(doc.root, "Relationship").map((r) => {
      const external = r.attrs.TargetMode === "External";
      const t = r.attrs.Target ?? "";
      return { id: r.attrs.Id, type: r.attrs.Type, external, target: external ? t : t.startsWith("/") ? normPath(t) : normPath(dirOf(path) + t) };
    });
  }

  rel(path: string, id: string): Rel | undefined {
    return this.rels(path).find((r) => r.id === id);
  }

  relOfType(path: string, type: string): Rel | undefined {
    return this.rels(path).find((r) => r.type === type);
  }

  private relsDoc(path: string): XDoc {
    const rp = relsOf(path);
    let doc = this.xml(rp);
    if (!doc) {
      doc = { decl: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', root: el("Relationships", { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" }) };
      this.setXml(rp, doc);
    }
    return doc;
  }

  /** 관계 더하기 (같은 것이 있으면 그 id) */
  addRel(path: string, type: string, target: string, external = false): string {
    const found = this.rels(path).find((r) => r.type === type && r.target === target && r.external === external);
    if (found) return found.id;
    const doc = this.relsDoc(path);
    const ids = new Set(kids(doc.root, "Relationship").map((r) => r.attrs.Id));
    let n = ids.size + 1;
    while (ids.has(`rId${n}`)) n++;
    const id = `rId${n}`;
    doc.root.children.push(el("Relationship", { Id: id, Type: type, Target: external ? target : relative(path, target), TargetMode: external ? "External" : undefined }));
    this.touch(relsOf(path));
    return id;
  }

  setRelTarget(path: string, id: string, target: string) {
    const doc = this.relsDoc(path);
    const r = kids(doc.root, "Relationship").find((x) => x.attrs.Id === id);
    if (r) r.attrs.Target = relative(path, target);
    this.touch(relsOf(path));
  }

  removeRel(path: string, id: string) {
    const doc = this.relsDoc(path);
    doc.root.children = doc.root.children.filter((c) => !(typeof c === "object" && c.attrs.Id === id));
    this.touch(relsOf(path));
  }

  // ───── 콘텐츠 형식 ─────

  addOverride(part: string, type: string) {
    const doc = this.xml("[Content_Types].xml")!;
    const name = `/${part}`;
    if (kids(doc.root, "Override").some((o) => o.attrs.PartName === name)) return;
    doc.root.children.push(el("Override", { PartName: name, ContentType: type }));
    this.touch("[Content_Types].xml");
  }

  /** 파트의 콘텐츠 형식 (Override, 없으면 확장자 Default) */
  contentType(part: string): string | undefined {
    const doc = this.xml("[Content_Types].xml")!;
    const o = kids(doc.root, "Override").find((x) => x.attrs.PartName === `/${part}`);
    if (o) return o.attrs.ContentType;
    const ext = part.split(".").pop()?.toLowerCase();
    return kids(doc.root, "Default").find((x) => x.attrs.Extension?.toLowerCase() === ext)?.attrs.ContentType;
  }

  removeOverride(part: string) {
    const doc = this.xml("[Content_Types].xml")!;
    const name = `/${part}`;
    doc.root.children = doc.root.children.filter((c) => !(typeof c === "object" && c.attrs.PartName === name));
    this.touch("[Content_Types].xml");
  }

  addDefault(ext: string, type: string) {
    const doc = this.xml("[Content_Types].xml")!;
    if (kids(doc.root, "Default").some((o) => o.attrs.Extension?.toLowerCase() === ext.toLowerCase())) return;
    doc.root.children.unshift(el("Default", { Extension: ext, ContentType: type }));
    this.touch("[Content_Types].xml");
  }

  /** 새 파트 이름 (ppt/slides/slide{n}.xml) */
  freeName(dir: string, stem: string, ext: string): string {
    let n = 1;
    while (this.has(`${dir}${stem}${n}.${ext}`)) n++;
    return `${dir}${stem}${n}.${ext}`;
  }

  // ───── 저장 ─────

  async save(): Promise<Uint8Array> {
    const names = this.parts();
    // [Content_Types].xml 을 맨 앞에
    names.sort((a, b) => (a === "[Content_Types].xml" ? -1 : b === "[Content_Types].xml" ? 1 : 0));
    const entries: ZipEntry[] = [];
    for (const n of names) {
      if (this.dirty.has(n)) entries.push(await makeEntry(n, new TextEncoder().encode(serializeXml(this.docs.get(n)!))));
      else if (this.replaced.has(n)) entries.push(await makeEntry(n, this.replaced.get(n)!));
      else {
        const e = this.original.get(n);
        if (e) entries.push({ ...e, name: n });
      }
    }
    return writeZip(entries);
  }

  isDirty(): boolean {
    return this.dirty.size > 0 || this.replaced.size > 0 || this.removed.size > 0;
  }

  /** 고친 파트 상태를 기억 (되돌리기) */
  snapshot(): Map<string, string | Uint8Array | null> {
    const m = new Map<string, string | Uint8Array | null>();
    for (const n of this.dirty) m.set(n, serializeXml(this.docs.get(n)!));
    for (const [n, b] of this.replaced) if (!this.dirty.has(n)) m.set(n, b);
    for (const n of this.removed) m.set(n, null);
    return m;
  }

  restore(s: Map<string, string | Uint8Array | null>) {
    // 고친 것을 모두 원본으로 돌린 뒤 스냅숏을 다시 적용
    for (const n of this.dirty) this.docs.delete(n);
    this.dirty.clear();
    for (const n of [...this.replaced.keys()]) if (!this.order.includes(n)) this.urls.delete(n);
    this.replaced.clear();
    this.removed.clear();
    for (const [n, v] of s) {
      if (v === null) this.removed.add(n);
      else if (typeof v === "string") {
        this.docs.set(n, parseXml(v));
        this.dirty.add(n);
        if (!this.order.includes(n)) this.replaced.set(n, new Uint8Array());
      } else this.replaced.set(n, v);
    }
    // 원본 그대로인 파트는 캐시를 지워 다시 읽게
    for (const n of [...this.docs.keys()]) if (!this.dirty.has(n)) this.docs.delete(n);
  }
}
