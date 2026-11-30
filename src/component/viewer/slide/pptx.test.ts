import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { beforeAll, describe, expect, it } from "vitest";
import { Pkg, REL } from "./pkg";
import { readDoc, shapeText } from "./model";
import * as E from "./edit";
import { el, find, findAll, kid, kids, parseXml, serializeXml } from "./xml";
import { crc32, readZip } from "./zip";
import { addComment, deleteComment, readComments } from "./comments";

beforeAll(() => {
  // 노드에는 blob URL 이 없어도 된다
  (globalThis as unknown as { URL: { createObjectURL: () => string } }).URL.createObjectURL = () => "blob:test";
});

const SAMPLE = "test_file/sample.pptx";
const open = async (p = SAMPLE) => Pkg.open(new Uint8Array(readFileSync(p)));
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

describe("XML · ZIP", () => {
  it("XML 을 읽은 그대로 다시 쓴다", () => {
    const src = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<a:p xmlns:a="x"><a:r><a:t xml:space="preserve"> 가 &amp; &lt;b&gt; </a:t></a:r><a:br/></a:p>';
    expect(serializeXml(parseXml(src))).toBe(src);
  });

  it("CRC32", () => {
    expect(crc32(new TextEncoder().encode("hello"))).toBe(0x3610a686);
  });

  it("고치지 않으면 파트가 그대로", async () => {
    const pkg = await open();
    const out = await pkg.save();
    const a = readZip(new Uint8Array(readFileSync(SAMPLE))).map((e) => [e.name, e.crc] as [string, number]);
    const b = readZip(out).map((e) => [e.name, e.crc] as [string, number]);
    expect(new Map(b)).toEqual(new Map(a));
  });
});

describe("PPTX 편집 왕복", () => {
  it("글 · 도형 · 그림 · 표 · 슬라이드 · 배경 · 전환 · 애니메이션 · 메모", async () => {
    const pkg = await open();
    let doc = readDoc(pkg);
    const pres = doc.presPath;
    const s1 = doc.slides[0];
    // 제목 글 바꾸기 (굵게 · 빨강)
    const title = E.findShape(E.spTree(pkg, s1.path), s1.shapes[0].id)!.node;
    E.setText(title, [{ runs: [{ text: "바뀐 제목", b: true, color: "#FF0000", sz: 40 }], align: "ctr" }]);
    pkg.touch(s1.path);
    // 도형 · 글상자 · 그림 · 표
    const sid = E.addShape(pkg, s1.path, "star5", { x: 50, y: 50, w: 120, h: 120 }, "별");
    E.addTextBox(pkg, s1.path, { x: 200, y: 500, w: 400, h: 40 }, "새 글상자\n둘째 줄", 20);
    const pid = E.addPicture(pkg, s1.path, PNG, "png", { x: 800, y: 50, w: 100, h: 100 });
    E.addTable(pkg, s1.path, 2, 3, { x: 100, y: 300, w: 600, h: 80 });
    E.addFreeform(pkg, s1.path, [[10, 10], [60, 40], [120, 15]], "#0000FF", 3);
    const node = E.findShape(E.spTree(pkg, s1.path), sid)!.node;
    E.setFill(node, { type: "solid", color: "#00AA00" });
    E.setLine(node, { color: "#000000", width: 2, dash: "dash" });
    E.setBox(node, { x: 60, y: 60, w: 150, h: 150, rot: 30 });
    E.reorder(pkg, s1.path, sid, "back");
    // 배경 · 전환 · 애니메이션 · 메모
    E.setBackground(pkg, s1.path, { type: "solid", color: "#FFFFEE" });
    E.setTransition(pkg, s1.path, "push", 750, true, 3000, "u");
    E.setEffects(pkg, s1.path, [
      { spid: sid, cls: "entr", preset: 10, trigger: "click", dur: 500, delay: 0 },
      { spid: pid, cls: "entr", preset: 2, trigger: "with", dur: 500, delay: 0 },
      { spid: sid, cls: "emph", preset: 8, trigger: "after", dur: 1000, delay: 200 },
      { spid: pid, cls: "exit", preset: 10, trigger: "click", dur: 500, delay: 0 },
    ]);
    // 슬라이드: 새로 · 복제 · 순서 · 숨기기 · 지우기
    const layout = pkg.relOfType(doc.slides[1].path, REL.slideLayout)!.target;
    const added = E.addSlide(pkg, pres, layout, 1);
    const dup = E.duplicateSlide(pkg, pres, s1.path, 2);
    E.moveSlide(pkg, pres, 0, 3);
    E.setHidden(pkg, dup, true);
    E.deleteSlide(pkg, pres, doc.slides[2].path);
    const replaced = E.replaceAll(pkg, pkg.parts().filter((p) => /slides\/slide\d+\.xml$/.test(p)), "범위", "범주", false);
    expect(replaced).toBeGreaterThan(0);
    const out = await pkg.save();
    if (process.env.PPTX_OUT) {
      mkdirSync("test_file/private/pptx", { recursive: true });
      writeFileSync(process.env.PPTX_OUT, out);
    }
    // 다시 읽기
    const back = await Pkg.open(out);
    doc = readDoc(back);
    expect(doc.slides).toHaveLength(4);
    const first = doc.slides.find((s) => s.path === s1.path)!;
    expect(shapeText(first.shapes.find((s) => s.ph)!)).toBe("바뀐 제목");
    const r = first.shapes.find((s) => s.ph)!.text!.paras[0].runs[0];
    expect([r.bold, r.color.toUpperCase(), r.size]).toEqual([true, "#FF0000", 40]);
    expect(first.shapes.some((s) => s.kind === "pic")).toBe(true);
    expect(first.shapes.some((s) => s.kind === "table")).toBe(true);
    const star = first.shapes.find((s) => s.id === sid)!;
    expect(star.rot).toBe(30);
    expect(star.fill).toEqual({ type: "solid", color: "#00aa00" });
    expect(first.shapes[0].id).toBe(sid);
    expect(first.bg).toEqual({ type: "solid", color: "#ffffee" });
    expect(first.transition).toMatchObject({ kind: "push", dir: "u", advTime: 3000 });
    expect(first.effects.map((e) => [e.cls, e.preset, e.trigger])).toEqual([
      ["entr", 10, "click"],
      ["entr", 2, "with"],
      ["emph", 8, "after"],
      ["exit", 10, "click"],
    ]);
    expect(doc.slides.find((s) => s.path === dup)!.hidden).toBe(true);
    // [s1, s2, s3] → 새 슬라이드 · 복제 · s1 을 뒤로 · s3 지움 → [새, 복제, s2, s1]
    expect(doc.slides.map((s) => s.path)).toEqual([added, dup, "ppt/slides/slide2.xml", s1.path]);
    expect(doc.slides.some((s) => s.title.includes("범주"))).toBe(true);
  });

  it("새 프레젠테이션", async () => {
    const files = E.blankPptx();
    const { makeEntry, writeZip } = await import("./zip");
    const entries = await Promise.all(Object.entries(files).map(([n, t]) => makeEntry(n, new TextEncoder().encode(t))));
    const pkg = await Pkg.open(writeZip(entries));
    const doc = readDoc(pkg);
    expect(doc.slides).toHaveLength(1);
    expect(doc.width).toBe(1280);
    const s = doc.slides[0];
    const title = E.findShape(E.spTree(pkg, s.path), s.shapes[0].id)!.node;
    E.setText(title, [{ runs: [{ text: "새 발표" }] }]);
    pkg.touch(s.path);
    // 노트 마스터가 없는 파일에도 노트를 쓴다 (노트 마스터를 만든다)
    expect(E.setNotes(pkg, s.path, "발표 메모")).toBe(true);
    if (process.env.PPTX_OUT) writeFileSync(process.env.PPTX_OUT.replace(/\.pptx$/, "_new.pptx"), await pkg.save());
    const back = readDoc(await Pkg.open(await pkg.save()));
    expect(shapeText(back.slides[0].shapes[0])).toBe("새 발표");
    expect(back.slides[0].notes).toBe("발표 메모");
  });

  it("메모 달기 · 지우기", async () => {
    const pkg = await open();
    const s1 = readDoc(pkg).slides[0].path;
    addComment(pkg, s1, "검토자", "첫 메모", 100, 50);
    addComment(pkg, s1, "검토자", "둘째 메모", 200, 80);
    addComment(pkg, s1, "다른 사람", "셋째", 10, 10);
    const out = await pkg.save();
    if (process.env.PPTX_OUT) writeFileSync(process.env.PPTX_OUT.replace(/\.pptx$/, "_cm.pptx"), out);
    const back = await Pkg.open(out);
    const list = readComments(back, s1);
    expect(list.map((c) => [c.author, c.text])).toEqual([["검토자", "첫 메모"], ["검토자", "둘째 메모"], ["다른 사람", "셋째"]]);
    expect([list[0].x, list[0].y]).toEqual([100, 50]);
    deleteComment(back, s1, list[1].id);
    expect(readComments(back, s1).map((c) => c.text)).toEqual(["첫 메모", "셋째"]);
  });

  it.skipIf(!existsSync("test_file/private/pptx/rich.pptx"))("여러 기능 파일 읽기", async () => {
    const doc = readDoc(await open("test_file/private/pptx/rich.pptx"));
    expect(doc.slides).toHaveLength(6);
    expect(doc.slides[1].notes).toContain("발표자 메모");
    expect(doc.slides[2].shapes.length).toBeGreaterThan(15);
    expect(doc.slides[4].shapes.find((s) => s.kind === "grp")?.children).toHaveLength(2);
  });
});

// 검토 지적 (2026-11-30) 회귀 테스트 — 저장 파일 손상 · 글 잃음
describe("저장 파일이 깨지지 않게", () => {
  const firstSlide = async () => {
    const pkg = await open();
    const doc = readDoc(pkg);
    return { pkg, doc, pres: doc.presPath, s1: doc.slides[0].path };
  };

  it("새로 만든 슬라이드를 지우면 빈 파트가 남지 않는다", async () => {
    const { pkg, pres, doc } = await firstSlide();
    const layout = pkg.relOfType(doc.slides[0].path, REL.slideLayout)!.target;
    const added = E.addSlide(pkg, pres, layout, 1);
    E.deleteSlide(pkg, pres, added);
    const names = readZip(await pkg.save()).map((e) => [e.name, e.size] as [string, number]);
    const stem = added.split("/").pop()!;
    expect(names.filter(([n]) => n.endsWith(`/${stem}`) || n.endsWith(`/${stem}.rels`))).toEqual([]);
    expect(names.filter(([, size]) => size === 0)).toEqual([]);
  });

  it("슬라이드를 지우면 다른 슬라이드의 링크 관계 · 링크도 지운다", async () => {
    const { pkg, pres, doc, s1 } = await firstSlide();
    const target = doc.slides[2].path;
    const sh = doc.slides[0].shapes[0];
    const node = E.findShape(E.spTree(pkg, s1), sh.id)!.node;
    const rId = pkg.addRel(s1, REL.slide, target);
    find(node, "p:cNvPr")!.children.unshift(el("a:hlinkClick", { "r:id": rId, action: "ppaction://hlinksldjump" }));
    pkg.touch(s1);
    E.deleteSlide(pkg, pres, target);
    const back = await Pkg.open(await pkg.save());
    expect(back.rels(s1).some((r) => r.type === REL.slide)).toBe(false);
    expect(findAll(back.xml(s1)!.root, "a:hlinkClick")).toHaveLength(0);
  });

  it("애니메이션이 걸린 도형을 지우면 효과도 지운다", async () => {
    const { pkg, s1 } = await firstSlide();
    const a = E.addShape(pkg, s1, "rect", { x: 10, y: 10, w: 50, h: 50 });
    const b = E.addShape(pkg, s1, "ellipse", { x: 100, y: 10, w: 50, h: 50 });
    E.setEffects(pkg, s1, [
      { spid: a, cls: "entr", preset: 10, trigger: "click", dur: 500, delay: 0 },
      { spid: b, cls: "entr", preset: 10, trigger: "click", dur: 500, delay: 0 },
    ]);
    E.deleteShapes(pkg, s1, [a]);
    const spids = findAll(pkg.xml(s1)!.root, "p:spTgt").map((t) => t.attrs.spid);
    expect(spids.length).toBeGreaterThan(0);
    expect(spids.every((id) => id === b)).toBe(true);
    E.deleteShapes(pkg, s1, [b]);
    expect(kid(pkg.xml(s1)!.root, "p:timing")).toBeUndefined();
  });

  it("첫 효과가 '이전 효과 다음' 이면 쇼 시작 때 바로 시작한다", async () => {
    const { pkg, s1 } = await firstSlide();
    const a = E.addShape(pkg, s1, "rect", { x: 10, y: 10, w: 50, h: 50 });
    E.setEffects(pkg, s1, [{ spid: a, cls: "entr", preset: 10, trigger: "after", dur: 500, delay: 0 }]);
    expect(findAll(pkg.xml(s1)!.root, "p:cond").some((c) => c.attrs.evt === "onBegin")).toBe(true);
  });

  it("모르는 전환 (p14) 은 요소를 그대로 두고, 맞지 않는 방향은 고친다", async () => {
    const { pkg, s1 } = await firstSlide();
    const root = pkg.xml(s1)!.root;
    root.children.push(parseXml('<p:transition xmlns:p="x" xmlns:p14="y" spd="slow" p14:dur="2000"><p14:vortex dir="r"/></p:transition>').root);
    E.setTransition(pkg, s1, "vortex", 1000, false, 3000);
    const t = find(root, "p:transition")!;
    expect(kids(t)[0].name).toBe("p14:vortex");
    expect([t.attrs["p14:dur"], t.attrs.advClick, t.attrs.advTm]).toEqual(["1000", "0", "3000"]);
    E.setTransition(pkg, s1, "push", 500, true, undefined, "lu");
    expect(find(pkg.xml(s1)!.root, "p:push")!.attrs.dir).toBe("l");
  });

  it("글머리 기호는 a:defRPr 앞에 들어간다", () => {
    const pPr = parseXml('<a:pPr xmlns:a="x"><a:buFont typeface="Wingdings"/><a:buChar char="§"/><a:defRPr/></a:pPr>').root;
    const p = E.paraXml({ runs: [{ text: "가" }], base: pPr, bullet: "■" });
    expect(kids(kid(p, "a:pPr")).map((n) => n.name)).toEqual(["a:buFont", "a:buChar", "a:defRPr"]);
  });

  it("병합이 걸친 열 · 행을 지우거나 넣으면 병합을 푼다", async () => {
    const { pkg, s1 } = await firstSlide();
    const id = E.addTable(pkg, s1, 3, 3, { x: 10, y: 10, w: 300, h: 90 });
    const frame = E.findShape(E.spTree(pkg, s1), id)!.node;
    E.mergeCells(frame, 0, 0, 1, 1);
    E.tableDeleteCol(frame, 1);
    const tbl = E.tableNode(frame)!;
    const cols = kids(kid(tbl, "a:tblGrid"), "a:gridCol").length;
    for (const tr of kids(tbl, "a:tr")) {
      const tcs = kids(tr, "a:tc");
      expect(tcs).toHaveLength(cols);
      expect(tcs.every((tc) => !tc.attrs.gridSpan && !tc.attrs.hMerge)).toBe(true);
    }
    E.mergeCells(frame, 0, 0, 2, 0);
    E.tableAddRow(frame, 1);
    expect(kids(tbl, "a:tr").flatMap((tr) => kids(tr, "a:tc")).some((tc) => tc.attrs.rowSpan || tc.attrs.vMerge)).toBe(false);
  });

  it("슬라이드 번호 필드에도 서식이 들어간다", () => {
    const fld = parseXml('<a:fld xmlns:a="x" id="{1}" type="slidenum"><a:rPr lang="ko-KR"/><a:t>3</a:t></a:fld>').root;
    const p = E.paraXml({ runs: [{ text: "3", field: fld, base: kid(fld, "a:rPr"), b: true, sz: 20 }] });
    const rPr = kid(find(p, "a:fld")!, "a:rPr")!;
    expect([rPr.attrs.b, rPr.attrs.sz]).toEqual(["1", "2000"]);
    expect(kids(find(p, "a:fld")!).map((n) => n.name)).toEqual(["a:rPr", "a:t"]);
  });

  it("대체 내용 (mc) 도형은 Choice · Fallback 위치를 함께 고친다", () => {
    const mc = parseXml('<mc:AlternateContent xmlns:mc="m" xmlns:p="p" xmlns:a="a"><mc:Choice Requires="a14"><p:sp><p:nvSpPr><p:cNvPr id="5" name="x"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></a:xfrm></p:spPr></p:sp></mc:Choice><mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="5" name="x"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></a:xfrm></p:spPr></p:sp></mc:Fallback></mc:AlternateContent>').root;
    E.setBox(mc, { x: 10, y: 20, w: 30, h: 40 });
    expect(findAll(mc, "a:off").map((o) => o.attrs.x)).toEqual(["95250", "95250"]);
  });

  it("복제한 슬라이드의 차트는 제 차트 파트 (내장 통합 문서 포함) 를 갖는다", async () => {
    const { pkg, pres, s1 } = await firstSlide();
    pkg.setXml("ppt/charts/chart1.xml", parseXml('<?xml version="1.0"?><c:chartSpace xmlns:c="c" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:externalData r:id="rId1"/></c:chartSpace>'));
    pkg.addOverride("ppt/charts/chart1.xml", "application/vnd.openxmlformats-officedocument.drawingml.chart+xml");
    pkg.setBytes("ppt/embeddings/book1.xlsx", new Uint8Array([1, 2, 3]));
    pkg.addRel("ppt/charts/chart1.xml", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/package", "ppt/embeddings/book1.xlsx");
    const rId = pkg.addRel(s1, REL.chart, "ppt/charts/chart1.xml");
    E.spTree(pkg, s1).children.push(el("p:graphicFrame", {}, [el("a:graphic", {}, [el("a:graphicData", {}, [el("c:chart", { "r:id": rId })])])]));
    pkg.touch(s1);
    const dup = E.duplicateSlide(pkg, pres, s1, 1);
    const chart = pkg.relOfType(dup, REL.chart)!.target;
    expect(chart).not.toBe("ppt/charts/chart1.xml");
    expect(pkg.contentType(chart)).toContain("chart+xml");
    const emb = pkg.rels(chart)[0].target;
    expect(emb).not.toBe("ppt/embeddings/book1.xlsx");
    expect([...pkg.bytes(emb)!]).toEqual([1, 2, 3]);
  });

  it("지운 슬라이드에서 복사한 그림도 붙여 넣으면 관계를 잇는다", async () => {
    const { pkg, pres, doc } = await firstSlide();
    const from = doc.slides[1].path;
    const pid = E.addPicture(pkg, from, PNG, "png", { x: 0, y: 0, w: 10, h: 10 });
    const node = E.findShape(E.spTree(pkg, from), pid)!.node;
    const rels = pkg.rels(from);
    E.deleteSlide(pkg, pres, from);
    const [nid] = E.pasteNodes(pkg, "", doc.slides[0].path, [node], 0, 0, rels);
    const pasted = E.findShape(E.spTree(pkg, doc.slides[0].path), nid)!.node;
    const r = pkg.rel(doc.slides[0].path, find(pasted, "a:blip")!.attrs["r:embed"]);
    expect(r?.type).toBe(REL.image);
  });

  it("메모 작성자 id 는 기존 id 와 겹치지 않는다", async () => {
    const { pkg, s1 } = await firstSlide();
    addComment(pkg, s1, "가", "하나", 0, 0);
    const ad = pkg.xml("ppt/commentAuthors.xml")!;
    kids(ad.root, "p:cmAuthor")[0].attrs.id = "1";
    addComment(pkg, s1, "나", "둘", 0, 0);
    const ids = kids(ad.root, "p:cmAuthor").map((n) => n.attrs.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("XML 에 못 쓰는 제어 문자는 빼고 쓴다", () => {
    const d = parseXml('<a:t xmlns:a="x">x</a:t>');
    d.root.children = ["가\u000B나\u0001"];
    expect(serializeXml(d)).toContain(">가나<");
  });
});

describe("검토 지적 묶음을 한 파일로 (PowerPoint 로 여는 확인용)", () => {
  it("링크 걸린 슬라이드 지우기 · 효과 걸린 도형 지우기 · 병합 표 열 지우기 · 슬라이드 추가 후 지우기", async () => {
    const pkg = await open();
    const doc = readDoc(pkg);
    const pres = doc.presPath;
    const s1 = doc.slides[0].path;
    // 링크 → 지울 슬라이드
    const target = doc.slides[2].path;
    const node = E.findShape(E.spTree(pkg, s1), doc.slides[0].shapes[0].id)!.node;
    const rId = pkg.addRel(s1, REL.slide, target);
    find(node, "p:cNvPr")!.children.unshift(el("a:hlinkClick", { "r:id": rId, action: "ppaction://hlinksldjump" }));
    pkg.touch(s1);
    // 효과 둘, 하나 지우기
    const a = E.addShape(pkg, s1, "rect", { x: 10, y: 10, w: 50, h: 50 });
    const b = E.addShape(pkg, s1, "ellipse", { x: 100, y: 10, w: 50, h: 50 });
    E.setEffects(pkg, s1, [
      { spid: a, cls: "entr", preset: 10, trigger: "after", dur: 500, delay: 0 },
      { spid: b, cls: "entr", preset: 2, trigger: "click", dur: 500, delay: 0 },
    ]);
    E.deleteShapes(pkg, s1, [a]);
    // 병합 표
    const tid = E.addTable(pkg, s1, 3, 3, { x: 200, y: 200, w: 300, h: 90 });
    const frame = E.findShape(E.spTree(pkg, s1), tid)!.node;
    E.mergeCells(frame, 0, 0, 1, 1);
    E.tableDeleteCol(frame, 1);
    E.mergeCells(frame, 0, 0, 2, 0);
    E.tableAddRow(frame, 1);
    // 글머리 · 필드
    const box = E.addTextBox(pkg, s1, { x: 20, y: 400, w: 400, h: 60 }, "", 18);
    const bn = E.findShape(E.spTree(pkg, s1), box)!.node;
    const fld = parseXml('<a:fld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="ko-KR"/><a:t>1</a:t></a:fld>').root;
    E.setText(bn, [{ runs: [{ text: "쪽 " }, { text: "1", field: fld, base: kid(fld, "a:rPr"), b: true }], bullet: "■" }]);
    pkg.touch(s1);
    // 새 슬라이드 넣었다 지우기 · 링크 대상 슬라이드 지우기
    const added = E.addSlide(pkg, pres, pkg.relOfType(s1, REL.slideLayout)!.target, 1);
    E.deleteSlide(pkg, pres, added);
    E.deleteSlide(pkg, pres, target);
    const out = await pkg.save();
    if (process.env.PPTX_OUT) writeFileSync(process.env.PPTX_OUT.replace(/\.pptx$/, "_fix.pptx"), out);
    expect(readDoc(await Pkg.open(out)).slides).toHaveLength(2);
  });
});
