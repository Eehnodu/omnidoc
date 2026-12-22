/** 한글 · Word 문서를 글(TXT) · 마크다운 · 웹 문서(HTML)로 옮긴다. 머리말 · 꼬리말은 빼고 본문만 */
import { Cell, CharStyle, FlowDocument, Inline, Paragraph, Shape, Table } from "../../types/flow";

export interface Exported {
  text: string;
  /** 옮기지 못했거나 달라진 것 */
  notes: string[];
}

type Run = { text: string; style?: number; link?: string; sup?: boolean; mark?: string } | { br: true } | { img: string; width: number; height: number };
type CellBlocks = { cell: Cell; blocks: Block[] } | null;
type Block = { type: "p"; para: Paragraph; marker?: string; runs: Run[] } | { type: "table"; rows: CellBlocks[][] };

interface Ctx {
  doc: FlowDocument;
  foot: { n: number; blocks: Block[] }[];
  lost: Set<string>;
  /** 각주 안에서는 번호를 다시 적지 않는다 */
  inNote: boolean;
}

/** 합친 칸을 뺀 자리까지 넣은 줄 × 칸 */
export function tableGrid(t: Table): (Cell | null)[][] {
  const cols = Math.max(t.colWidths.length, ...t.rows.map((r) => r.reduce((n, c) => n + Math.max(1, c.colSpan), 0)));
  const busy: number[] = Array(cols).fill(0);
  return t.rows.map((row) => {
    const line: (Cell | null)[] = Array(cols).fill(null);
    let c = 0;
    for (const cell of row) {
      while (c < cols && busy[c] > 0) c++;
      if (c >= cols) break;
      line[c] = cell;
      for (let k = 0; k < Math.max(1, cell.colSpan) && c + k < cols; k++) busy[c + k] = Math.max(1, cell.rowSpan);
      c += Math.max(1, cell.colSpan);
    }
    for (let k = 0; k < cols; k++) busy[k] = Math.max(0, busy[k] - 1);
    return line;
  });
}

function build(paras: Paragraph[], ctx: Ctx): Block[] {
  const out: Block[] = [];
  for (const para of paras) {
    let cur: Block & { type: "p" } = { type: "p", para, marker: para.marker ?? (ctx.doc.paraStyles[para.style]?.bullet || undefined), runs: [] };
    let pushed = false;
    const flush = () => {
      if (cur.runs.length || !pushed) out.push(cur);
      pushed = true;
      cur = { type: "p", para, runs: [] };
    };
    const shape = (s: Shape) => {
      if (s.kind.type === "group") return s.kind.children.forEach(shape);
      if (s.kind.type === "picture") cur.runs.push({ img: s.kind.image, width: s.width, height: s.height });
      if (s.text?.paragraphs.length) {
        flush();
        out.push(...build(s.text.paragraphs, ctx));
      }
      if (s.caption?.paragraphs.length) {
        flush();
        out.push(...build(s.caption.paragraphs, ctx));
      }
    };
    const inline = (inl: Inline) => {
      switch (inl.type) {
        case "text":
          if (inl.text) cur.runs.push({ text: inl.text, style: inl.style, link: inl.link, mark: inl.mark });
          break;
        case "tab":
          cur.runs.push({ text: "\t", style: inl.style });
          break;
        case "lineBreak":
          cur.runs.push({ br: true });
          break;
        case "table": {
          flush();
          const grid = tableGrid(inl);
          out.push({ type: "table", rows: grid.map((row) => row.map((cell) => (cell ? { cell, blocks: build(cell.paragraphs, ctx) } : null))) });
          if (inl.caption?.paragraphs.length) out.push(...build(inl.caption.paragraphs, ctx));
          break;
        }
        case "shape":
          shape(inl);
          break;
        case "autoNumber":
          if (inl.kind === "page" || inl.kind === "totalPages") break;
          if (ctx.inNote && (inl.kind === "footnote" || inl.kind === "endnote")) break;
          cur.runs.push({ text: `${inl.prefix}${inl.number}${inl.suffix}`, style: inl.style });
          break;
        case "note": {
          const n = ctx.foot.length + 1;
          cur.runs.push({ text: String(n), style: inl.style, sup: true });
          const entry = { n, blocks: [] as Block[] };
          ctx.foot.push(entry);
          const was = ctx.inNote;
          ctx.inNote = true;
          entry.blocks = build(inl.paragraphs, ctx);
          ctx.inNote = was;
          break;
        }
        case "equation":
          ctx.lost.add("수식은 글자로 옮겼습니다");
          cur.runs.push({ text: inl.script, style: inl.style });
          break;
        case "hidden":
          if (inl.show?.type === "compose") cur.runs.push({ text: inl.show.text, style: inl.show.style });
          else if (inl.show?.type === "dutmal") cur.runs.push({ text: `${inl.show.main}(${inl.show.sub})`, style: inl.show.style });
          break;
      }
    };
    para.inlines.forEach(inline);
    flush();
  }
  return out;
}

function start(doc: FlowDocument): { blocks: Block[]; ctx: Ctx } {
  const ctx: Ctx = { doc, foot: [], lost: new Set(), inNote: false };
  const blocks = doc.sections.flatMap((s) => build(s.paragraphs, ctx));
  return { blocks, ctx };
}

const hasImage = (blocks: Block[]): boolean => blocks.some((b) => (b.type === "p" ? b.runs.some((r) => "img" in r) : b.rows.some((row) => row.some((c) => c && hasImage(c.blocks)))));

// ───── 글 (TXT) ─────

const runText = (r: Run) => ("text" in r ? r.text : "br" in r ? "\n" : "");

function plain(blocks: Block[]): string[] {
  return blocks.flatMap((b) => {
    if (b.type === "p") return [(b.marker ? `${b.marker} ` : "") + b.runs.map(runText).join("")];
    return b.rows.map((row) => row.map((c) => (c ? plain(c.blocks).join(" ").replace(/\s*\n\s*/g, " ") : "")).join("\t"));
  });
}

export function flowToText(doc: FlowDocument): Exported {
  const { blocks, ctx } = start(doc);
  const lines = plain(blocks);
  if (ctx.foot.length) lines.push("", ...ctx.foot.map((f) => `[${f.n}] ${plain(f.blocks).join(" ")}`));
  if (hasImage(blocks)) ctx.lost.add("그림은 옮기지 않았습니다");
  return { text: lines.join("\r\n").replace(/(\r\n){3,}/g, "\r\n\r\n").trim() + "\r\n", notes: [...ctx.lost] };
}

// ───── 마크다운 ─────

const mdEscape = (s: string) => s.replace(/([\\`*_[\]<|])/g, "\\$1");

/** 문서에서 가장 많이 쓴 글자 크기 (제목을 가려내는 기준) */
function baseSize(doc: FlowDocument, blocks: Block[]): number {
  const count = new Map<number, number>();
  const walk = (list: Block[]) =>
    list.forEach((b) => {
      if (b.type === "table") return b.rows.forEach((row) => row.forEach((c) => c && walk(c.blocks)));
      for (const r of b.runs) {
        if (!("text" in r) || r.sup) continue;
        const size = doc.charStyles[r.style ?? b.para.charStyle]?.size;
        if (size) count.set(size, (count.get(size) ?? 0) + r.text.length);
      }
    });
  walk(blocks);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
}

function mdInline(b: Block & { type: "p" }, doc: FlowDocument, bare: boolean): string {
  let out = "";
  let prev = "";
  let held = "";
  let open: { wrap: string; link?: string } | null = null;
  const close = () => {
    if (!open) return;
    // 꾸밈 기호 안쪽에는 빈칸을 두지 않는다
    const [, lead, core, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(held)!;
    const body = core ? `${open.wrap}${mdEscape(core)}${[...open.wrap].reverse().join("")}` : "";
    out += lead + (open.link && core ? `[${body}](${open.link.replace(/[()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)})` : body) + tail;
    open = null;
    held = "";
    prev = "";
  };
  for (const r of b.runs) {
    if ("img" in r) continue;
    if ("br" in r) {
      close();
      out += "  \n";
      continue;
    }
    if (r.sup) {
      close();
      out += `[^${r.text}]`;
      continue;
    }
    const st: Partial<CharStyle> = doc.charStyles[r.style ?? b.para.charStyle] ?? {};
    const wrap = bare ? "" : `${st.strike ? "~~" : ""}${st.bold ? "**" : ""}${st.italic ? "*" : ""}`;
    const key = `${wrap}\u0000${r.link ?? ""}`;
    if (key !== prev) {
      close();
      open = { wrap, link: r.link };
      prev = key;
    }
    held += r.text.replace(/\t/g, " ");
  }
  close();
  return out;
}

function markdown(blocks: Block[], doc: FlowDocument, base: number, inCell = false): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.type === "table") {
      if (inCell) {
        out.push(plain([b]).map(mdEscape).join("<br>"));
        continue;
      }
      const rows = b.rows.map((row) => row.map((c) => (c ? markdown(c.blocks, doc, base, true).join("<br>").replace(/\s*\n/g, "<br>") : "")));
      if (!rows.length) continue;
      const line = (cells: string[]) => `| ${cells.map((c) => c || " ").join(" | ")} |`;
      out.push([line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)].join("\n"));
      continue;
    }
    const texts = b.runs.filter((r): r is Extract<Run, { text: string }> => "text" in r && !r.sup && !!r.text.trim());
    if (!texts.length && !b.runs.some((r) => "text" in r && r.sup)) continue;
    const styles = texts.map((r) => doc.charStyles[r.style ?? b.para.charStyle]);
    // 문단 글자가 모두 커야 제목으로 본다 (큰 글자가 한 군데 섞인 본문은 아니다)
    const size = Math.min(...styles.map((s) => s?.size ?? 0));
    const length = texts.reduce((n, r) => n + r.text.length, 0);
    const single = !b.runs.some((r) => "br" in r) && length <= 80;
    const level = inCell || !single ? 0 : size >= base * 1.6 ? 1 : size >= base * 1.3 ? 2 : size >= base * 1.12 && styles.every((s) => s?.bold) ? 3 : 0;
    let text = mdInline(b, doc, level > 0).trim();
    if (!text) continue;
    if (level) out.push(`${"#".repeat(level)} ${b.marker ? `${mdEscape(b.marker)} ` : ""}${text}`);
    else if (b.marker) out.push(/^\d+\.$/.test(b.marker) ? `${b.marker} ${text}` : /^[\u2022\u25CF\u25CB\u25A0\u25A1\u25C6\u25C7\u2023\u00B7\uF0B7\uF0A7-]$/.test(b.marker) ? `- ${text}` : `${mdEscape(b.marker)} ${text}`);
    else {
      // 줄 처음의 #, -, 1. 이 제목 · 목록으로 읽히지 않게
      if (/^(#{1,6}\s|[-+>]\s|\d+[.)]\s)/.test(text)) text = `\\${text}`;
      out.push(text);
    }
  }
  return out;
}

export function flowToMarkdown(doc: FlowDocument): Exported {
  const { blocks, ctx } = start(doc);
  const base = baseSize(doc, blocks);
  const parts = markdown(blocks, doc, base);
  for (const f of ctx.foot) parts.push(`[^${f.n}]: ${markdown(f.blocks, doc, base, true).join(" ")}`);
  if (hasImage(blocks)) ctx.lost.add("그림은 옮기지 않았습니다");
  return { text: parts.join("\n\n") + "\n", notes: [...ctx.lost] };
}

// ───── 웹 문서 (HTML) ─────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pt = (hwpunit: number) => `${Math.round(hwpunit) / 100}pt`;
const safeColor = (c?: string | null) => (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : null);

function htmlBlocks(blocks: Block[], doc: FlowDocument, images: Record<string, string>, base: number, lost: Set<string>): string {
  return blocks
    .map((b) => {
      if (b.type === "table") {
        const rows = b.rows.map((row) => {
          const cells = row.map((c) => {
            if (!c) return "";
            const bg = safeColor(c.cell.borderFill != null ? doc.borderFills[c.cell.borderFill]?.background : null);
            const style = [`vertical-align:${c.cell.vAlign}`, bg ? `background:${bg}` : "", c.cell.width ? `width:${pt(c.cell.width)}` : ""].filter(Boolean).join(";");
            const span = `${c.cell.colSpan > 1 ? ` colspan="${c.cell.colSpan}"` : ""}${c.cell.rowSpan > 1 ? ` rowspan="${c.cell.rowSpan}"` : ""}`;
            return `<td${span} style="${style}">${htmlBlocks(c.blocks, doc, images, base, lost)}</td>`;
          });
          return `<tr>${cells.join("")}</tr>`;
        });
        return `<table>\n${rows.join("\n")}\n</table>`;
      }
      const ps = doc.paraStyles[b.para.style];
      const pStyle = [
        ps && ps.align !== "left" ? `text-align:${ps.align === "distribute" ? "justify" : ps.align}` : "",
        ps && ps.left + Math.max(0, -ps.indent) ? `margin-left:${pt(ps.left + Math.max(0, -ps.indent))}` : "",
        ps?.indent ? `text-indent:${pt(ps.indent)}` : "",
        ps?.lineSpacing.kind === "percent" && ps.lineSpacing.value !== 160 ? `line-height:${ps.lineSpacing.value / 100}` : "",
      ]
        .filter(Boolean)
        .join(";");
      const body = b.runs
        .map((r) => {
          if ("br" in r) return "<br>";
          if ("img" in r) {
            const src = images[r.img];
            if (!src) return lost.add("일부 그림은 옮기지 못했습니다"), "";
            return `<img src="${esc(src)}" width="${Math.round(r.width / 75)}" height="${Math.round(r.height / 75)}" alt="">`;
          }
          if (r.sup) return `<sup>${esc(r.text)}</sup>`;
          const st = doc.charStyles[r.style ?? b.para.charStyle];
          const color = safeColor(st?.color);
          const shade = safeColor(r.mark) ?? safeColor(st?.shade);
          const css = st
            ? [
                st.size && st.size !== base ? `font-size:${st.size}pt` : "",
                color && !/^#0{3,6}$/.test(color) ? `color:${color}` : "",
                shade ? `background:${shade}` : "",
                st.bold ? "font-weight:bold" : "",
                st.italic ? "font-style:italic" : "",
                st.underline || st.strike ? `text-decoration:${[st.underline ? "underline" : "", st.strike ? "line-through" : ""].filter(Boolean).join(" ")}` : "",
                st.superscript ? "vertical-align:super;font-size:smaller" : st.subscript ? "vertical-align:sub;font-size:smaller" : "",
              ]
                .filter(Boolean)
                .join(";")
            : "";
          let html = esc(r.text).replace(/\t/g, "&emsp;");
          if (css) html = `<span style="${css}">${html}</span>`;
          if (r.link && /^(https?:|mailto:)/i.test(r.link)) html = `<a href="${esc(r.link)}">${html}</a>`;
          return html;
        })
        .join("");
      return `<p${pStyle ? ` style="${pStyle}"` : ""}>${b.marker ? `${esc(b.marker)} ` : ""}${body || "<br>"}</p>`;
    })
    .join("\n");
}

/** images: 그림 id → data URL (없는 그림은 뺀다) */
export function flowToHtml(doc: FlowDocument, title: string, images: Record<string, string>): Exported {
  const { blocks, ctx } = start(doc);
  const base = baseSize(doc, blocks);
  const page = doc.sections[0]?.page;
  const width = page ? Math.round((page.width - page.margin.left - page.margin.right) / 75) : 680;
  const foot = ctx.foot.length ? `\n<hr>\n${ctx.foot.map((f) => `<div class="note"><sup>${f.n}</sup> ${htmlBlocks(f.blocks, doc, images, base, ctx.lost)}</div>`).join("\n")}` : "";
  const text = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
body { max-width: ${width}px; margin: 40px auto; padding: 0 24px; font-family: "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; font-size: ${base}pt; line-height: 1.6; color: #000; }
p { margin: 0; min-height: 1em; }
table { border-collapse: collapse; margin: 8px 0; }
td { border: 1px solid #888; padding: 4px 8px; }
img { max-width: 100%; height: auto; }
.note { font-size: smaller; }
.note p { display: inline; }
</style>
</head>
<body>
${htmlBlocks(blocks, doc, images, base, ctx.lost)}${foot}
</body>
</html>
`;
  return { text, notes: [...ctx.lost] };
}

/** 문서가 쓰는 그림 id 들 */
export function usedImages(doc: FlowDocument): string[] {
  const { blocks, ctx } = start(doc);
  const ids = new Set<string>();
  const walk = (list: Block[]) =>
    list.forEach((b) => {
      if (b.type === "table") b.rows.forEach((row) => row.forEach((c) => c && walk(c.blocks)));
      else b.runs.forEach((r) => "img" in r && ids.add(r.img));
    });
  walk(blocks);
  ctx.foot.forEach((f) => walk(f.blocks));
  return [...ids];
}
