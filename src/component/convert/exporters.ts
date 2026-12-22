/** 화면에 그리지 않고 끝나는 변환들: 글 · 마크다운 · HTML · CSV · PDF 에서 꺼내기 · PDF 하나로 묶기 */
import Papa from "papaparse";
import { freePath, pdfExportDocx, readPdfBytes, saveBinaryFile, savePdfDocument, saveTextFile } from "../../api/document";
import { imageUrl } from "../../lib/imageUrl";
import { FlowDocument } from "../../types/flow";
import { PdfEdits } from "../../types/pdf";
import { Workbook } from "../../types/sheet";
import { pagePieces, toLines, toParagraphs } from "../viewer/pdf/layout";
import { isPasswordError, openPdf, pageText, PDFDocumentProxy, renderPage } from "../viewer/pdf/pdfjs";
import { extent, getCell } from "../viewer/sheet/model";
import { formatValue } from "../viewer/sheet/numfmt";
import { Doc, shapeText } from "../viewer/slide/model";
import { flowToHtml, flowToMarkdown, flowToText, usedImages } from "./flowExport";
import { numbered } from "./targets";

const stem = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, "");

/** 그림을 data URL 로 (HTML 한 파일에 넣으려고). 못 읽으면 뺀다 */
async function embedImages(doc: FlowDocument): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const id of usedImages(doc)) {
    const value = doc.images[id];
    if (!value) continue;
    if (value.startsWith("data:")) {
      out[id] = value;
      continue;
    }
    try {
      const blob = await (await fetch(imageUrl(value))).blob();
      out[id] = await new Promise<string>((ok, fail) => {
        const reader = new FileReader();
        reader.onload = () => ok(String(reader.result));
        reader.onerror = () => fail(reader.error);
        reader.readAsDataURL(blob);
      });
    } catch {
      // 못 읽은 그림은 빼고 간다 (달라진 점에 적힌다)
    }
  }
  return out;
}

/** 한글 · Word → 글 · 마크다운 · 웹 문서. 돌려주는 값은 달라진 점 */
export async function exportFlow(doc: FlowDocument, target: "txt" | "md" | "html", source: string, out: string): Promise<string[]> {
  if (doc.copyProtected) throw new Error("배포용 문서는 다른 형식으로 바꿀 수 없습니다");
  const result = target === "txt" ? flowToText(doc) : target === "md" ? flowToMarkdown(doc) : flowToHtml(doc, stem(source), await embedImages(doc));
  // 메모장 등에서 한글이 깨지지 않게 TXT 에는 BOM 을 붙인다
  await saveTextFile(out, result.text, target === "txt");
  return result.notes;
}

/** 시트 하나를 CSV 글로 (보이는 값 그대로) */
export function sheetCsv(wb: Workbook, index: number): string {
  const sheet = wb.sheets[index];
  const ext = extent(sheet);
  const rows: string[][] = [];
  for (let r = 0; r < ext.rows; r++) {
    const row: string[] = [];
    for (let c = 0; c < ext.cols; c++) {
      const cell = getCell(sheet, r, c);
      row.push(cell ? formatValue(cell.value, wb.styles[cell.style]?.numFmt ?? "General", wb.date1904).text : "");
    }
    rows.push(row);
  }
  return Papa.unparse(rows, { newline: "\r\n" });
}

/** 엑셀 → CSV. 시트가 여럿이면 시트마다 한 파일 ("이름_시트.csv"). 돌려주는 값은 만든 파일들 */
export async function exportCsv(wb: Workbook, out: string): Promise<string[]> {
  const sheets = wb.sheets.map((s, i) => ({ s, i })).filter(({ s }) => !s.hidden && extent(s).rows > 0 && extent(s).cols > 0);
  if (!sheets.length) throw new Error("옮길 내용이 없습니다");
  const made: string[] = [];
  for (const { s, i } of sheets) {
    const path = sheets.length === 1 ? out : await freePath(numbered(out, s.name));
    await saveTextFile(path, sheetCsv(wb, i), true);
    made.push(path);
  }
  return made;
}

/** 파워포인트 → 개요 글 */
export async function exportOutline(doc: Doc, out: string): Promise<void> {
  const text = doc.slides
    .map((s, i) => [`${i + 1}. ${s.title}`, ...s.shapes.filter((x) => !(x.ph && ["title", "ctrTitle"].includes(x.ph.type))).map(shapeText).filter(Boolean), s.notes ? `[메모] ${s.notes}` : ""].filter(Boolean).join("\r\n"))
    .join("\r\n\r\n");
  await saveTextFile(out, `${text}\r\n`, true);
}

async function openPlain(path: string): Promise<PDFDocumentProxy> {
  try {
    return await openPdf(await readPdfBytes(path));
  } catch (e) {
    if (isPasswordError(e)) throw new Error("암호가 걸린 PDF입니다. 먼저 열어서 암호를 푼 뒤 저장해 주세요");
    throw e;
  }
}

/** PDF → Word · 글 · 쪽마다 그림. 돌려주는 값은 만든 파일들. stopped() 가 참이면 그만둔다 */
export async function exportPdf(path: string, target: "docx" | "txt" | "png" | "jpg", out: string, stopped: () => boolean): Promise<string[]> {
  const pdf = await openPlain(path);
  const halt = () => {
    if (stopped()) throw new Error("멈췄습니다");
  };
  try {
    if (target === "txt") {
      const parts: string[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        halt();
        parts.push(await pageText(await pdf.getPage(i)));
      }
      await saveTextFile(out, parts.join("\r\n\r\n"), true);
      return [out];
    }
    if (target === "docx") {
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        halt();
        const page = await pdf.getPage(i);
        const { pieces, width, height } = await pagePieces(page);
        const paragraphs = toParagraphs(toLines(pieces), width);
        let image: string | undefined;
        if (!paragraphs.length) {
          // 글자 없는 쪽 (스캔) 은 쪽 그림으로
          const canvas = document.createElement("canvas");
          await renderPage(page, canvas, 150 / 72, page.rotate, true);
          image = canvas.toDataURL("image/png");
        }
        pages.push({ width, height, paragraphs, image });
      }
      await pdfExportDocx(pages, out);
      return [out];
    }
    const made: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      halt();
      const page = await pdf.getPage(i);
      const canvas = document.createElement("canvas");
      await renderPage(page, canvas, 150 / 72, page.rotate, true);
      const file = pdf.numPages === 1 ? out : await freePath(numbered(out, String(i)));
      await saveBinaryFile(file, canvas.toDataURL(target === "png" ? "image/png" : "image/jpeg", 0.92));
      made.push(file);
    }
    return made;
  } finally {
    void pdf.destroy();
  }
}

/** PDF 여러 개를 차례로 이어 한 파일로 */
export async function mergePdfs(paths: string[], out: string): Promise<void> {
  const pages: NonNullable<PdfEdits["pages"]> = [];
  for (const [k, path] of paths.entries()) {
    const pdf = await openPlain(path);
    for (let i = 0; i < pdf.numPages; i++) pages.push({ src: k + 1, index: i, rotate: 0 });
    void pdf.destroy();
  }
  const edits: PdfEdits = {
    pages,
    files: paths.map((path) => ({ path, password: "" })),
    annots: [],
    annotChanges: [],
    content: [],
    redactions: [],
    fields: [],
    newFields: [],
    removeFields: [],
    attachmentsAdd: [],
    attachmentsRemove: [],
    removeArtifacts: [],
    flatten: false,
    compact: false,
  };
  await savePdfDocument(null, "", edits, out);
}
