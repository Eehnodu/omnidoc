/** 개체 넣기: 그림 */
import { FlowDocument, Shape } from "../../../../types/flow";
import { deleteSelection, EditResult, insertInlines, Selection, splitPath, updateParagraph } from "./model";
import { gridPos, tableAt } from "./table";

export interface NewImage {
  /** 그림 값 (Rust가 돌려준 열쇠 또는 data: URL) */
  value: string;
  /** 픽셀 크기 */
  width: number;
  height: number;
}

/** 96 DPI 픽셀 → HWPUNIT */
const PX = 75;

/** 쓰지 않은 그림 번호 (image1, image2 …) */
export function freeImageId(doc: FlowDocument): string {
  for (let n = Object.keys(doc.images).length + 1; ; n++) {
    const id = `image${n}`;
    if (!(id in doc.images)) return id;
  }
}

/** 커서 자리에 그림을 글자처럼 넣는다. 본문(표 칸 안이면 칸) 폭보다 크면 비율을 지켜 줄인다. */
export function insertPicture(doc: FlowDocument, sel: Selection, image: NewImage): EditResult {
  const { doc: d, pos } = deleteSelection(doc, sel);
  const s = Number(splitPath(pos.path).container.split(/[/:]/)[0]) || 0;
  const section = d.sections[s];
  if (!section) return { doc, sel };
  const m = section.page.margin;
  const cell = tableAt(d, pos.path);
  const limit = cell
    ? (gridPos(cell.table, cell.row, cell.cell)?.cell.width ?? 20000) - 1100
    : section.page.width - m.left - m.right;
  let width = Math.max(1, image.width) * PX;
  let height = Math.max(1, image.height) * PX;
  if (width > limit) {
    height = Math.round((height * limit) / width);
    width = limit;
  }
  const id = freeImageId(d);
  const shape: Shape = {
    kind: { type: "picture", image: id, clip: null },
    width: Math.round(width),
    height: Math.round(height),
    x: 0,
    y: 0,
    placement: null,
    line: null,
    fill: null,
    shadow: null,
    text: null,
    rotation: 0,
  };
  const next = updateParagraph({ ...d, images: { ...d.images, [id]: image.value } }, pos.path, (p) => insertInlines(p, pos.offset, [{ type: "shape", ...shape }]));
  const after = { ...pos, offset: pos.offset + 1 };
  return { doc: next, sel: { anchor: after, focus: after } };
}
