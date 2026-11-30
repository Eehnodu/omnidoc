/** 도형 · 표 칸 글 고치기: contenteditable 로 그리고, 끝내면 문단 · 런 (원래 a:rPr + 바꾼 서식) 으로 되돌린다 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { EditPara, EditRun } from "./edit";
import { Para, TextBody } from "./model";
import { fontCss, paraStyle, runStyle } from "./SlideView";

const PT = 96 / 72;

export interface TextEditorHandle {
  /** 고른 글자에 서식 (고른 것이 없으면 전체) */
  exec: (cmd: string, value?: string) => void;
  /** 고른 문단 (없으면 모두) 의 문단 속성 */
  para: (attr: "align" | "level" | "bullet" | "spacing", value: string | number) => void;
  commit: () => EditPara[];
  /** 연 뒤로 글 · 서식이 바뀌었나 */
  changed: () => boolean;
  focus: () => void;
}

interface Props {
  text: TextBody;
  base: EditPara[];
  w: number;
  h: number;
  /** 표 칸이면 세로 정렬을 표가 맡는다 */
  plain?: boolean;
  /** 열자마자 끝에 넣을 글자 (도형을 고른 채 글자를 치면) */
  insert?: string;
  onDone: () => void;
}

const rgbHex = (c: string) => {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
  return m ? `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`.toUpperCase() : c.toUpperCase();
};

function selectAllIfCollapsed(root: HTMLElement) {
  const s = window.getSelection();
  if (!s || s.rangeCount === 0 || s.isCollapsed || !root.contains(s.anchorNode)) {
    const r = document.createRange();
    r.selectNodeContents(root);
    s?.removeAllRanges();
    s?.addRange(r);
  }
}

const TextEditor = forwardRef<TextEditorHandle, Props>(function TextEditor({ text, base, w, h, plain, insert, onDone }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const inserted = useRef(false);
  const initial = useRef<string | null>(null);
  const scale = text.fontScale;

  useEffect(() => {
    const el = box.current!;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
    if (initial.current === null) initial.current = JSON.stringify(read());
    // 개발 모드 (StrictMode) 는 효과를 두 번 돌린다 — 한 번만 넣는다
    if (insert && !inserted.current) document.execCommand("insertText", false, insert);
    inserted.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 문단 div 들 (선택에 걸친 것) */
  const selectedParas = (): HTMLElement[] => {
    const el = box.current!;
    const all = Array.from(el.querySelectorAll<HTMLElement>(":scope > div"));
    const s = window.getSelection();
    if (!s || s.rangeCount === 0 || !el.contains(s.anchorNode)) return all;
    const range = s.getRangeAt(0);
    const hit = all.filter((p) => range.intersectsNode(p));
    return hit.length ? hit : all;
  };

  const read = (): EditPara[] => {
    const el = box.current!;
    let prev: HTMLElement | null = null;
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).tagName === "DIV") {
        prev = null;
        continue;
      }
      if (n.nodeType === Node.TEXT_NODE && !(n.textContent ?? "").length) continue;
      if (!prev) {
        prev = document.createElement("div");
        prev.className = "sl-p";
        const before = n.previousSibling as HTMLElement | null;
        if (before?.dataset?.p) prev.dataset.p = before.dataset.p;
        else prev.dataset.p = "0";
        el.insertBefore(prev, n);
      }
      if ((n as HTMLElement).tagName === "P") {
        // <p> 는 새 문단으로
        const d = document.createElement("div");
        d.className = "sl-p";
        d.dataset.p = prev.dataset.p;
        while (n.firstChild) d.appendChild(n.firstChild);
        el.replaceChild(d, n);
        prev = null;
      } else prev.appendChild(n);
    }
    const out: EditPara[] = [];
    // 줄을 바꾸면 브라우저가 문단 div 를 복제한다 (data-p 가 같이 복사된다)
    const paras = Array.from(el.querySelectorAll<HTMLElement>(":scope > div"));
    for (const pd of paras) {
      const pi = Number(pd.dataset.p ?? -1);
      const orig = base[pi];
      const resolved = text.paras[pi];
      const runs: EditRun[] = [];
      const walk = (n: Node) => {
        if (n.nodeType === Node.TEXT_NODE) {
          const t = (n.textContent ?? "").replace(/​/g, "");
          if (!t) return;
          const host = n.parentElement!;
          if (host.closest(".sl-bullet")) return;
          const span = host.closest<HTMLElement>("[data-r]");
          const ri = Number(span?.dataset.r ?? -1);
          const baseRun = orig?.runs[ri] ?? orig?.runs.find((r) => !r.br) ?? base.flatMap((p) => p.runs).find((r) => !r.br);
          const res = resolved?.runs[ri] ?? resolved?.runs[0] ?? resolved?.end ?? text.paras[0]?.runs[0];
          const cs = getComputedStyle(host);
          const run: EditRun = { text: t, base: baseRun?.base, field: span?.dataset.field ? baseRun?.field : undefined };
          const bold = Number(cs.fontWeight) >= 600;
          const italic = cs.fontStyle === "italic";
          let deco = "";
          let bgUp = "";
          for (let a: HTMLElement | null = host; a && a !== pd.parentElement; a = a.parentElement) {
            const c = getComputedStyle(a);
            deco += ` ${c.textDecorationLine}`;
            if (!bgUp && c.backgroundColor && c.backgroundColor !== "rgba(0, 0, 0, 0)" && c.backgroundColor !== "transparent" && a !== pd) bgUp = c.backgroundColor;
          }
          const under = deco.includes("underline") || !!host.closest("u");
          const strike = deco.includes("line-through") || !!host.closest("s,strike");
          const color = rgbHex(cs.color);
          const size = Math.round((parseFloat(cs.fontSize) / PT / scale) * 2) / 2;
          const fam = cs.fontFamily.split(",")[0].replace(/['"]/g, "").trim();
          if (!res || bold !== res.bold) run.b = bold;
          if (!res || italic !== res.italic) run.i = italic;
          if (!res || under !== res.underline) run.u = under;
          if (!res || strike !== res.strike) run.strike = strike;
          if (!res || color !== rgbHex(res.color)) run.color = color;
          if (!res || Math.abs(size - res.size) > 0.25) run.sz = size;
          if (res && fam && fam !== res.font && fam !== "Malgun Gothic") run.font = fam;
          const bg = bgUp;
          const had = res?.highlight ? rgbHex(res.highlight) : "";
          if (bg && rgbHex(bg) !== had) run.highlight = rgbHex(bg);
          else if (!bg && had) run.highlight = null;
          // 같은 서식이면 앞 런에 이어 붙인다
          const prev = runs[runs.length - 1];
          const same = prev && !prev.br && !prev.field && !run.field && prev.base === run.base && ["b", "i", "u", "strike", "color", "sz", "font", "highlight"].every((k) => prev[k as keyof EditRun] === run[k as keyof EditRun]);
          if (same) prev.text += t;
          else runs.push(run);
        } else if (n.nodeName === "BR") {
          // 문단 끝 BR (빈 문단 표시) 은 빼고 가운데 BR 만 줄 바꿈
          if (n.nextSibling || (n.parentElement && n.parentElement !== pd && n.parentElement.nextSibling)) runs.push({ text: "\n", br: true, base: runs[runs.length - 1]?.base });
        } else n.childNodes.forEach(walk);
      };
      pd.childNodes.forEach(walk);
      while (runs.length && runs[runs.length - 1].br) runs.pop();
      const align = pd.style.textAlign;
      const p: EditPara = { runs, base: orig?.base, endRPr: orig?.endRPr ?? orig?.runs[0]?.base };
      const origAlign = resolved?.align;
      const cssAlign = origAlign === "ctr" ? "center" : origAlign === "r" ? "right" : origAlign === "just" || origAlign === "dist" ? "justify" : "left";
      if (align && align !== cssAlign) p.align = align === "center" ? "ctr" : align === "right" ? "r" : align === "justify" ? "just" : "l";
      if (pd.dataset.level !== undefined && Number(pd.dataset.level) !== (resolved?.level ?? 0)) p.level = Number(pd.dataset.level);
      if (pd.dataset.bullet) p.bullet = pd.dataset.bullet;
      if (pd.dataset.spacing) p.lineSpacing = Number(pd.dataset.spacing);
      out.push(p);
    }
    return out;
  };

  useImperativeHandle(ref, () => ({
    exec: (cmd, value) => {
      const el = box.current!;
      el.focus();
      selectAllIfCollapsed(el);
      document.execCommand("styleWithCSS", false, "true");
      if (cmd === "fontSize") {
        document.execCommand("fontSize", false, "7");
        el.querySelectorAll("font[size='7'], span[style*='xxx-large']").forEach((f) => {
          const span = document.createElement("span");
          span.style.fontSize = `${Number(value) * PT * scale}px`;
          if (f.tagName === "FONT") {
            while (f.firstChild) span.appendChild(f.firstChild);
            f.replaceWith(span);
          } else (f as HTMLElement).style.fontSize = span.style.fontSize;
        });
      } else if (cmd === "grow" || cmd === "shrink") {
        const s = window.getSelection();
        const node = s?.anchorNode?.parentElement;
        const cur = node ? parseFloat(getComputedStyle(node).fontSize) / PT / scale : 18;
        const steps = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96];
        const next = cmd === "grow" ? steps.find((v) => v > cur + 0.1) ?? cur + 8 : [...steps].reverse().find((v) => v < cur - 0.1) ?? Math.max(1, cur - 1);
        document.execCommand("fontSize", false, "7");
        el.querySelectorAll("font[size='7'], span[style*='xxx-large']").forEach((f) => {
          const span = document.createElement("span");
          span.style.fontSize = `${next * PT * scale}px`;
          if (f.tagName === "FONT") {
            while (f.firstChild) span.appendChild(f.firstChild);
            f.replaceWith(span);
          } else (f as HTMLElement).style.fontSize = span.style.fontSize;
        });
      } else document.execCommand(cmd, false, value);
    },
    para: (attr, value) => {
      for (const p of selectedParas()) {
        if (attr === "align") p.style.textAlign = String(value);
        if (attr === "level") {
          const lv = Math.max(0, Math.min(8, Number(p.dataset.level ?? 0) + Number(value)));
          p.dataset.level = String(lv);
          p.style.paddingLeft = `${lv * 36 + 24}px`;
        }
        if (attr === "bullet") {
          p.dataset.bullet = String(value);
          const b = p.querySelector(".sl-bullet");
          if (value === "none") b?.remove();
          else if (!b) {
            const s = document.createElement("span");
            s.className = "sl-bullet";
            s.contentEditable = "false";
            s.textContent = value === "num" ? "1." : "•";
            s.style.marginRight = "0.5em";
            p.prepend(s);
          }
        }
        if (attr === "spacing") {
          p.dataset.spacing = String(value);
          p.style.lineHeight = String(Number(value) * 1.2);
        }
      }
    },
    commit: read,
    changed: () => JSON.stringify(read()) !== initial.current,
    focus: () => box.current?.focus(),
  }));

  return (
    <div
      className="sl-text sl-text--edit"
      style={{
        width: w,
        height: plain ? undefined : h,
        minHeight: plain ? h : undefined,
        position: plain ? "relative" : "absolute",
        padding: plain ? 0 : `${text.insets[1]}px ${text.insets[2]}px ${text.insets[3]}px ${text.insets[0]}px`,
        justifyContent: plain ? undefined : text.anchor === "ctr" ? "center" : text.anchor === "b" ? "flex-end" : "flex-start",
        whiteSpace: text.wrap ? "pre-wrap" : "pre",
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        ref={box}
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        className="sl-editable"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onDone();
          if (e.key === "Tab") {
            e.preventDefault();
            for (const p of selectedParas()) {
              const lv = Math.max(0, Math.min(8, Number(p.dataset.level ?? 0) + (e.shiftKey ? -1 : 1)));
              p.dataset.level = String(lv);
              p.style.paddingLeft = `${lv * 36 + 24}px`;
            }
          }
          if ((e.ctrlKey || e.metaKey) && ["b", "i", "u"].includes(e.key.toLowerCase())) {
            e.preventDefault();
            document.execCommand(e.key.toLowerCase() === "b" ? "bold" : e.key.toLowerCase() === "i" ? "italic" : "underline");
          }
        }}
      >
        {(text.paras.length ? text.paras : [emptyPara()]).map((p, i) => (
          <div key={i} className="sl-p" data-p={i} data-level={p.level} style={{ ...(p.end ? runStyle(p.end, scale) : {}), ...paraStyle(p, scale, text.lineReduce) }}>
            {p.bullet && (
              <span className="sl-bullet" contentEditable={false} style={{ display: "inline-block", minWidth: p.indent < 0 ? -p.indent : undefined, textIndent: 0, fontFamily: fontCss(p.bullet.font), color: p.bullet.color ?? p.runs[0]?.color, fontSize: (p.runs[0]?.size ?? p.endSize) * PT * scale * p.bullet.scale }}>
                {p.bullet.text}
              </span>
            )}
            {p.runs.map((r, j) => (r.br ? <br key={j} /> : <span key={j} data-r={j} data-field={r.field || undefined} contentEditable={r.field ? false : undefined} style={runStyle(r, scale)}>{r.text}</span>))}
            {!p.runs.length && <br />}
          </div>
        ))}
      </div>
    </div>
  );
});

function emptyPara(): Para {
  return { runs: [], align: "l", level: 0, marL: 0, indent: 0, bullet: null, lineSpacing: { pct: 1 }, spaceBefore: 0, spaceAfter: 0, endSize: 18, rtl: false };
}

export default TextEditor;
