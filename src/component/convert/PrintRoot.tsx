import { Component, ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { printToPdf } from "../../api/document";
import "../../styles/print.css";

/** 쪽 크기마다 이름 붙은 용지 규칙 (한 문서에 크기가 다른 쪽이 섞일 수 있다). 값은 CSS 길이 "210mm" */
export interface PaperSize {
  name: string;
  width: string;
  height: string;
}

interface Props {
  papers: PaperSize[];
  /** 있으면 인쇄 창 대신 이 경로에 PDF 로 쓴다 */
  pdfPath?: string;
  /** 찍고 나면 (인쇄 창은 닫히면) 부른다. 실패하면 error */
  onDone: (error?: string) => void;
  className?: string;
  children: ReactNode;
}

/** CSS 길이 → pt */
export function toPt(length: string): number {
  const n = parseFloat(length);
  const unit = length.replace(/^[\d.]+/, "");
  return unit === "mm" ? (n / 25.4) * 72 : unit === "in" ? n * 72 : unit === "px" ? n * 0.75 : n;
}

/** 찍을 내용을 그리다 실패해도 앱 (열어 둔 문서) 까지 사라지지 않게 막고 까닭을 알린다 */
export class PrintGuard extends Component<{ onError: (error: string) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    this.props.onError(e instanceof Error ? e.message : String(e));
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const settle = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, ms))]);

/** 그림 · 배경 그림 · 글꼴이 다 읽힐 때까지 기다린다 (못 읽는 그림 하나 때문에 멈추지는 않는다) */
async function ready(root: HTMLElement) {
  // 차트처럼 effect 에서 그리는 것까지 한 번 그려진 뒤
  await new Promise((r) => setTimeout(r, 60));
  const images = Array.from(root.querySelectorAll("img"));
  const urls = new Set<string>();
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[style*='url(']"))) {
    for (const m of (el.getAttribute("style") ?? "").matchAll(/url\(["']?([^"')]+)["']?\)/g)) urls.add(m[1]);
  }
  for (const el of Array.from(root.querySelectorAll("image"))) {
    const href = el.getAttribute("href") ?? el.getAttribute("xlink:href");
    if (href) urls.add(href);
  }
  const load = (src: string) => {
    const img = new Image();
    img.src = src;
    return img.decode();
  };
  await settle(Promise.all([...images.map((img) => img.decode().catch(() => undefined)), ...[...urls].map((u) => load(u).catch(() => undefined))]), 30000);
  if (document.fonts) await settle(document.fonts.ready, 10000);
}

/**
 * 찍을 쪽들을 body 바로 아래 화면 밖에 그린 뒤, 인쇄 창을 띄우거나 PDF 파일로 쓴다.
 * 자식은 .print-page 들이고 `page: <PaperSize.name>` 으로 용지를 고른다.
 */
export default function PrintRoot({ papers, pdfPath, onDone, className = "", children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const failed = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (failed.current) return;
    (async () => {
      try {
        if (ref.current) await ready(ref.current);
        if (cancelled || failed.current) return;
        if (pdfPath) {
          await printToPdf(pdfPath, { width: toPt(papers[0]?.width ?? "210mm"), height: toPt(papers[0]?.height ?? "297mm") });
          if (!cancelled) done.current();
          return;
        }
        // 인쇄 창이 닫히면 끝. afterprint 를 보내지 않는 엔진도 있어 인쇄 매체 상태가 풀리는 것도 함께 본다
        const media = window.matchMedia("print");
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          window.removeEventListener("afterprint", finish);
          media.removeEventListener("change", onMedia);
          if (!cancelled) done.current();
        };
        const onMedia = (e: MediaQueryListEvent) => !e.matches && finish();
        window.addEventListener("afterprint", finish);
        media.addEventListener("change", onMedia);
        window.print();
      } catch (e) {
        if (!cancelled) done.current(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
    // 한 번 그리면 한 번만 찍는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const css = papers.map((p) => `@page ${p.name} { size: ${p.width} ${p.height}; margin: 0; }`).join("\n");
  const first = papers[0];
  return createPortal(
    <div ref={ref} className={`print-root ${className}`} aria-hidden>
      <style>{`@page { ${first ? `size: ${first.width} ${first.height}; ` : ""}margin: 0; }\n${css}`}</style>
      <PrintGuard
        onError={(e) => {
          failed.current = true;
          done.current(e);
        }}
      >
        {children}
      </PrintGuard>
    </div>,
    document.body,
  );
}
