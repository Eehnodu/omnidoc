import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { beforeAll, describe, expect, it } from "vitest";
import { Pkg } from "../../component/viewer/slide/pkg";
import { readDoc, shapeText, Shape } from "../../component/viewer/slide/model";
import { findAll, kid, kids, path } from "../../component/viewer/slide/xml";
import { pptToPptx, PPT_ENCRYPTED } from "./ppt";

beforeAll(() => {
  (globalThis as unknown as { URL: { createObjectURL: () => string } }).URL.createObjectURL = () => "blob:test";
});

const OUT = "test_file/private/legacy";
const read = (p: string) => new Uint8Array(readFileSync(p));
const save = (name: string, b: Uint8Array) => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${name}`, b);
};
const all = (list: Shape[]): Shape[] => list.flatMap((s) => [s, ...all(s.children ?? [])]);

// ───── 합성 PPT: 레코드 · OLE 복합 파일을 시험 안에서 만든다 ─────

const le16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const le32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const cat = (parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
/** 레코드: 원자 (바이트) 또는 컨테이너 (자식 레코드) */
const atom = (type: number, body: number[] | Uint8Array, inst = 0, ver = 0) => cat([le16(((inst & 0xfff) << 4) | ver), le16(type), le32(body.length), body]);
const box = (type: number, kids: Uint8Array[], inst = 0) => atom(type, cat(kids), inst, 0xf);
const utf16 = (s: string) => [...s].flatMap((c) => le16(c.charCodeAt(0)));

/** 512 바이트 섹터, 미니 스트림 없이 (cutoff 0) 스트림을 이어 붙인 복합 파일 */
function makeCfb(streams: Record<string, Uint8Array>): Uint8Array {
  const names = Object.keys(streams);
  const fat: number[] = [0xfffffffd, 0xfffffffe];
  const data: Uint8Array[] = [];
  const starts: number[] = [];
  for (const n of names) {
    const s = streams[n];
    const count = Math.max(1, Math.ceil(s.length / 512));
    starts.push(fat.length);
    for (let i = 0; i < count; i++) fat.push(i === count - 1 ? 0xfffffffe : fat.length + 1);
    const pad = new Uint8Array(count * 512);
    pad.set(s);
    data.push(pad);
  }
  if (fat.length > 128) throw new Error("시험용 복합 파일이 너무 큽니다");
  const header = new Uint8Array(512);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const hv = new DataView(header.buffer);
  hv.setUint16(0x18, 0x3e, true);
  hv.setUint16(0x1a, 3, true);
  hv.setUint16(0x1c, 0xfffe, true);
  hv.setUint16(0x1e, 9, true);
  hv.setUint16(0x20, 6, true);
  hv.setUint32(0x2c, 1, true);
  hv.setUint32(0x30, 1, true);
  hv.setUint32(0x38, 0, true);
  hv.setUint32(0x3c, 0xfffffffe, true);
  hv.setUint32(0x44, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) hv.setUint32(0x4c + i * 4, i === 0 ? 0 : 0xffffffff, true);
  const fatSec = new Uint8Array(512).fill(0xff);
  fat.forEach((v, i) => new DataView(fatSec.buffer).setUint32(i * 4, v, true));
  const dir = new Uint8Array(512);
  const entry = (i: number, name: string, type: number, right: number, child: number, start: number, size: number) => {
    const e = new DataView(dir.buffer, i * 128, 128);
    [...name].forEach((c, k) => e.setUint16(k * 2, c.charCodeAt(0), true));
    e.setUint16(0x40, (name.length + 1) * 2, true);
    e.setUint8(0x42, type);
    e.setUint32(0x44, 0xffffffff, true);
    e.setUint32(0x48, right, true);
    e.setUint32(0x4c, child, true);
    e.setUint32(0x74, start, true);
    e.setUint32(0x78, size, true);
  };
  entry(0, "Root Entry", 5, 0xffffffff, 1, 0xfffffffe, 0);
  names.forEach((n, i) => entry(i + 1, n, 2, i + 1 < names.length ? i + 2 : 0xffffffff, 0xffffffff, starts[i], streams[n].length));
  return cat([header, fatSec, dir, ...data]);
}

interface Synth {
  /** 두 번째 편집 (슬라이드를 고쳐 덧붙임) */
  secondEdit?: boolean;
  encrypted?: boolean;
}

/** 슬라이드 하나: 제목 자리 표시자 (글은 SlideListWithText 에, OutlineTextRefAtom 으로) + 빨간 사각형 (글은 도형 안) */
function makePpt(opt: Synth = {}): Uint8Array {
  const fopt = (props: [number, number][]) => atom(0xf00b, props.flatMap(([id, v]) => [...le16(id), ...le32(v)]), props.length, 3);
  const anchor = (t: number, l: number, r: number, b: number) => atom(0xf010, [...le16(t), ...le16(l), ...le16(r), ...le16(b)]);
  const fsp = (spt: number, spid: number, flags: number) => atom(0xf00a, [...le32(spid), ...le32(flags)], spt, 2);
  const groupHead = box(0xf004, [atom(0xf009, new Array(16).fill(0), 0, 1), fsp(0, 0x400, 0x5)]);
  const drawing = (shapes: Uint8Array[]) => box(0x040c, [box(0xf002, [atom(0xf008, [...le32(shapes.length + 1), ...le32(0x400 + shapes.length)], 1), box(0xf003, [groupHead, ...shapes])])]);
  // 굵게 · 24pt (master units 아님: pt) · 색 RGB(0,0,255) 를 처음 2 글자에, 나머지는 기본
  const style = (len: number) => [...le32(len + 1), ...le16(0), ...le32(0x800), ...le16(1), ...le32(2), ...le32(0x60001), ...le16(1), ...le16(24), 0, 0, 0xff, 0xfe, ...le32(len - 1), ...le32(0)];
  const slide = (boxText: string) =>
    box(0x03ee, [
      atom(0x03ef, [...le32(0x10), ...new Array(8).fill(0), ...le32(0x80000000), ...le32(0), ...le16(7), 0, 0], 0, 2),
      drawing([
        box(0xf004, [fsp(1, 0x401, 0xa00), fopt([[0x7f, 0x10001]]), anchor(100, 200, 5000, 900), box(0xf011, [atom(0x0bc3, [...le32(0xffffffff), 0x0d, 0, 0, 0])]), box(0xf00d, [atom(0x0f9e, le32(0))])]),
        box(0xf004, [fsp(1, 0x402, 0xa00), fopt([[0x181, 0x0000ff], [0x1c0, 0x00ff00], [0x1cb, 25400]]), anchor(1440, 1152, 2880, 2304), box(0xf00d, [atom(0x0f9f, le32(4)), atom(0x0fa0, utf16(boxText)), atom(0x0fa1, style(boxText.length))])]),
      ]),
    ]);
  const masterStyle = (size: number) => atom(0x0fa3, [...le16(1), ...le32(0x800), ...le16(1), ...le32(0x70000), ...le16(0), ...le16(size), 0, 0, 0, 1], 0);
  const master = box(0x03f8, [atom(0x03ef, [...le32(0), ...new Array(8).fill(0), ...le32(0), ...le32(0), ...le16(0), 0, 0], 0, 2), atom(0x07f0, [0xff, 0xff, 0xff, 0, 0x11, 0x22, 0x33, 0, ...new Array(24).fill(0x80)], 1), masterStyle(40), drawing([])]);
  const title = "옛 제목";
  const doc = box(0x03e8, [
    atom(0x03e9, [...le32(5760), ...le32(4320), ...le32(4320), ...le32(5760), ...new Array(24).fill(0)], 0, 1),
    box(0x03f2, [box(0x07d5, [atom(0x0fb7, [...utf16("굴림"), ...new Array(64 - 4 + 4).fill(0)], 0)])]),
    box(0x0ff0, [atom(0x03f3, [...le32(3), ...le32(0), ...le32(0), ...le32(0x80000000), ...le32(0)])], 1),
    box(0x0ff0, [atom(0x03f3, [...le32(2), ...le32(0), ...le32(1), ...le32(256), ...le32(0)]), atom(0x0f9f, le32(0)), atom(0x0fa0, utf16(title))], 0),
    atom(0x03ea, []),
  ]);
  const parts: Uint8Array[] = [];
  let off = 0;
  const put = (b: Uint8Array) => {
    const at = off;
    parts.push(b);
    off += b.length;
    return at;
  };
  const docAt = put(doc);
  const slideAt = put(slide("처음 상자"));
  const masterAt = put(master);
  const persist = (start: number, offs: number[]) => atom(0x1772, [...le32(start | (offs.length << 20)), ...offs.flatMap(le32)]);
  const dirAt = put(persist(1, [docAt, slideAt, masterAt]));
  const userEdit = (lastEdit: number, dirOff: number, crypt?: number) => atom(0x0ff5, [...le32(256), ...le16(0), 3, 0, ...le32(lastEdit), ...le32(dirOff), ...le32(1), ...le32(crypt ? 5 : 4), ...le16(1), 0, 0, ...(crypt ? le32(crypt) : [])]);
  let editAt = put(userEdit(0, dirAt));
  if (opt.secondEdit) {
    const slide2 = put(slide("고친 상자"));
    const dir2 = put(persist(2, [slide2]));
    editAt = put(userEdit(editAt, dir2));
  }
  if (opt.encrypted) {
    const crypt = put(box(0x2f14, [atom(0x0001, [0, 0, 0, 0])]));
    const dir3 = put(persist(4, [crypt]));
    editAt = put(userEdit(editAt, dir3, 4));
  }
  const docStream = cat(parts);
  const cu = cat([atom(0x0ff6, [...le32(0x14), ...le32(0xe391c05f), ...le32(editAt), ...le16(0), ...le16(0x3f4), 3, 0, ...le16(0)])]);
  return makeCfb({ "Current User": cu, "PowerPoint Document": docStream });
}

async function open(bytes: Uint8Array) {
  const pkg = await Pkg.open(await pptToPptx(bytes));
  return { pkg, doc: readDoc(pkg) };
}

describe("PPT 97-2003 → PPTX (합성 파일)", () => {
  it("편집 기록 · 슬라이드 · 자리 표시자 글 · 도형 글 · 서식 · 위치", async () => {
    const { pkg, doc } = await open(makePpt());
    expect(doc.slides.length).toBe(1);
    expect(doc.width).toBeCloseTo(960, 0); // 10 인치 = 960 px
    const s = doc.slides[0];
    expect(s.shapes.length).toBe(2);
    expect(shapeText(s.shapes[0])).toBe("옛 제목");
    // 마스터 제목 서식 40pt 를 런에 풀어 적는다
    expect(s.shapes[0].text!.paras[0].runs[0].size).toBe(40);
    expect(shapeText(s.shapes[1])).toBe("처음 상자");
    const run0 = s.shapes[1].text!.paras[0].runs[0];
    expect(run0.text).toBe("처음");
    expect(run0.bold).toBe(true);
    expect(run0.size).toBe(24);
    expect(run0.color.toUpperCase()).toContain("0000FF");
    expect(s.shapes[1].text!.paras[0].runs[1].bold).toBe(false);
    // 위치: master unit 1152 = 2 인치 = 192 px, 크기 1728 x 864 → 288 x 144 px
    expect(s.shapes[1].x).toBeCloseTo(192, 0);
    expect(s.shapes[1].y).toBeCloseTo(240, 0);
    expect(s.shapes[1].w).toBeCloseTo(288, 0);
    expect(s.shapes[1].h).toBeCloseTo(144, 0);
    const xml = new TextDecoder().decode(pkg.bytes("ppt/slides/slide1.xml"));
    expect(xml).toContain('<p:ph type="title"/>');
    expect(xml).toContain('<a:srgbClr val="FF0000"/>'); // 채우기 (COLORREF 0x0000FF = 빨강)
    expect(xml).toContain('<a:ln w="25400">');
    expect(xml).toContain('<a:latin typeface="굴림"/>');
  });

  it("두 번 저장한 파일은 마지막 편집의 슬라이드를 쓴다", async () => {
    const { doc } = await open(makePpt({ secondEdit: true }));
    expect(doc.slides.length).toBe(1);
    expect(shapeText(doc.slides[0].shapes[1])).toBe("고친 상자");
    expect(shapeText(doc.slides[0].shapes[0])).toBe("옛 제목");
  });

  it("암호 걸린 파일 (CryptSession10Container) 은 알맞은 오류", async () => {
    await expect(pptToPptx(makePpt({ encrypted: true }))).rejects.toThrow(PPT_ENCRYPTED);
    expect(PPT_ENCRYPTED).toBe("암호가 걸린 PowerPoint 97-2003 파일은 열 수 없습니다");
  });

  it("PPT 가 아닌 복합 파일은 오류", async () => {
    await expect(pptToPptx(makeCfb({ WordDocument: new Uint8Array(600) }))).rejects.toThrow();
  });
});

describe("PPT 97-2003 → PPTX (공개 표본)", () => {
  it("test_file/sample.ppt: 슬라이드 · 표 (그룹) · 글", async () => {
    const bytes = await pptToPptx(read("test_file/sample.ppt"));
    save("sample.pptx", bytes);
    const pkg = await Pkg.open(bytes);
    const doc = readDoc(pkg);
    expect(doc.slides.length).toBe(3);
    const texts = doc.slides.map((s) => all(s.shapes).map(shapeText).join("|"));
    expect(texts.join("\n")).toContain("일정");
    // 표 (PPT 는 tableProperties 를 단 그룹) → a:tbl 3 열 × 4 행, 칸 글 · 테두리
    const table = doc.slides[2].shapes.find((s) => s.kind === "table")!.table!;
    expect(table.cols.length).toBe(3);
    expect(table.rows.length).toBe(4);
    const cell = (r: number, c: number) => (table.rows[r].cells[c].paras?.paras ?? []).map((p) => p.runs.map((x) => x.text).join("")).join("\n");
    expect([cell(0, 0), cell(0, 1), cell(0, 2)]).toEqual(["항목", "담당", "기한"]);
    expect([cell(1, 0), cell(3, 1), cell(3, 2)]).toEqual(["TXT · MD · CSV 뷰어", "박서연", "10/21"]);
    expect(table.rows[0].cells[0].borders.t).toBeTruthy();
    // 모든 관계 대상이 패키지에 있다
    for (const part of pkg.parts().filter((p) => p.endsWith(".xml") && !p.includes("_rels"))) for (const r of pkg.rels(part)) if (!r.external) expect(pkg.has(r.target), `${part} → ${r.target}`).toBe(true);
    // [Content_Types] 에 슬라이드 · 레이아웃 · 마스터가 모두 있다
    const ct = new TextDecoder().decode(pkg.bytes("[Content_Types].xml"));
    for (const p of pkg.parts().filter((x) => /^ppt\/(slides|slideLayouts|slideMasters)\/[^/]+\.xml$/.test(x))) expect(ct).toContain(`/${p}"`);
  });
});

const MADE = `${OUT}/made.ppt`;
describe.skipIf(!existsSync(MADE))("PPT 97-2003 → PPTX (PowerPoint 로 만든 시험 파일)", () => {
  it("made.ppt: 한글 제목 · 글머리 · 굵게/색 · 도형 · 그림 · 그룹 · 배경 · 숨김 · 노트", async () => {
    const bytes = await pptToPptx(read(MADE));
    save("made.pptx", bytes);
    const pkg = await Pkg.open(bytes);
    const doc = readDoc(pkg);
    expect(doc.slides.length).toBe(7);
    expect(shapeText(doc.slides[0].shapes[0])).toBe("한글 제목 슬라이드");
    const body = doc.slides[1].shapes[1].text!;
    expect(body.paras.map((p) => p.level)).toEqual([0, 1, 0, 0]);
    expect(body.paras[0].bullet?.text).toBe("•");
    const bold = body.paras[2].runs[0];
    expect([bold.text, bold.bold]).toEqual(["굵게", true]);
    const red = body.paras[2].runs.find((r) => r.text.startsWith("빨간"))!;
    expect(red.color.toUpperCase()).toContain("FF0000");
    expect(red.size).toBe(36);
    expect(doc.slides[1].notes).toContain("발표자 노트 첫 줄");
    const s3 = doc.slides[2].shapes;
    expect(s3.length).toBe(8);
    expect(s3.map((s) => (s.geom as { prst?: string }).prst ?? "")).toEqual(expect.arrayContaining(["rect", "ellipse", "rightArrow", "roundRect", "triangle"]));
    expect(s3.find((s) => s.kind === "pic")?.image).toBeTruthy();
    expect(s3.find((s) => (s.geom as { prst?: string }).prst === "roundRect")!.rot).toBeCloseTo(30, 3);
    expect(s3.find((s) => (s.geom as { prst?: string }).prst === "triangle")!.flipV).toBe(true);
    expect(doc.slides[3].shapes.find((s) => s.kind === "grp")?.children?.length).toBe(2);
    const sld4 = pkg.xml("ppt/slides/slide4.xml")!;
    expect(kid(path(sld4.root, "p:cSld/p:bg/p:bgPr"), "a:solidFill")).toBeTruthy();
    expect(doc.slides[4].hidden).toBe(true);
    expect(findAll(pkg.xml("ppt/presentation.xml")!.root, "p:sldId").length).toBe(7);
    expect(kids(path(pkg.xml("ppt/slideMasters/slideMaster1.xml")!.root, "p:txStyles/p:bodyStyle")).length).toBe(5);
    // 6: EMF (압축 풀기) · JPEG 그림, 90 도 회전 (앵커 가로세로 바뀜), 그러데이션, 자유형, 점선 화살표, 겹친 그룹
    const s6 = doc.slides[5].shapes;
    const media = pkg.parts().filter((p) => p.startsWith("ppt/media/"));
    expect(media.map((p) => p.split(".").pop()).sort()).toEqual(["emf", "jpeg", "png"]);
    const emf = pkg.bytes(media.find((p) => p.endsWith(".emf"))!)!;
    expect(emf[40] | (emf[41] << 8) | (emf[42] << 16) | (emf[43] << 24)).toBe(0x464d4520); // " EMF"
    expect(s6.filter((s) => s.kind === "pic").length).toBe(2);
    const rot = s6.find((s) => Math.round(s.rot) === 90)!;
    expect([Math.round(rot.w), Math.round(rot.h)]).toEqual([267, 80]); // 200 x 60 pt
    expect(s6.find((s) => s.fill.type === "grad")).toBeTruthy();
    expect(s6.find((s) => "paths" in s.geom)).toBeTruthy();
    expect(s6.find((s) => s.kind === "cxn")?.line?.dash).toBeTruthy();
    const outer = s6.find((s) => s.kind === "grp")!;
    expect(outer.children!.map((c) => c.kind)).toEqual(["grp", "sp"]);
  });
});

const MADE2 = `${OUT}/made2.ppt`;
describe.skipIf(!existsSync(MADE2))("PPT 97-2003 → PPTX (PowerPoint 로 다시 저장한 파일)", () => {
  it("made2.ppt: 고친 글이 보인다", async () => {
    const bytes = await pptToPptx(read(MADE2));
    save("made2.pptx", bytes);
    const doc = readDoc(await Pkg.open(bytes));
    expect(doc.slides.length).toBe(7);
    expect(shapeText(doc.slides[0].shapes[0])).toBe("Second save title");
    expect(shapeText(doc.slides[2].shapes[0])).toBe("Edited");
  });
});
