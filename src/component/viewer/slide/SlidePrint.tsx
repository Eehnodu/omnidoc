import { CSSProperties } from "react";
import PrintRoot from "../../convert/PrintRoot";
import { SlideCanvas } from "./SlideView";
import { Doc } from "./model";
import "../../../styles/slide.css";

interface Props {
  doc: Doc;
  /** 슬라이드 노트 인쇄: A4 한 장에 슬라이드와 노트 */
  notes?: boolean;
  /** 있으면 인쇄 창 대신 PDF 파일로 */
  pdfPath?: string;
  onDone: (error?: string) => void;
}

/** 노트 쪽에서 슬라이드 너비 (A4 세로에서 좌우 16mm 를 뺀 178mm) */
const NOTE_W = (178 / 25.4) * 96;

/** 슬라이드 인쇄 · PDF: 슬라이드 한 장이 슬라이드 크기 그대로 한 쪽 (PowerPoint 의 PDF 내보내기와 같다). 숨긴 슬라이드는 뺀다 */
export default function SlidePrint({ doc, notes, pdfPath, onDone }: Props) {
  const shown = doc.slides.filter((s) => !s.hidden);
  const slides = shown.length ? shown : doc.slides;
  const k = NOTE_W / doc.width;
  return (
    <PrintRoot papers={[notes ? { name: "slide", width: "210mm", height: "297mm" } : { name: "slide", width: `${doc.width}px`, height: `${doc.height}px` }]} pdfPath={pdfPath} onDone={onDone}>
      {slides.map((s) =>
        notes ? (
          <div key={s.path} className="print-page print-notes" style={{ page: "slide", width: "210mm", height: "296.5mm" } as CSSProperties}>
            <div className="print-notes__slide" style={{ width: NOTE_W, height: doc.height * k }}>
              <div style={{ width: doc.width, height: doc.height, transform: `scale(${k})`, transformOrigin: "0 0" }}>
                <SlideCanvas slide={s} />
              </div>
            </div>
            <div className="print-notes__text">{s.notes}</div>
          </div>
        ) : (
          <div key={s.path} className="print-page" style={{ page: "slide", width: doc.width, height: doc.height - 1 } as CSSProperties}>
            <SlideCanvas slide={s} />
          </div>
        ),
      )}
    </PrintRoot>
  );
}
