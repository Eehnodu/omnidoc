import { DocumentInfo } from "../../types/document";
import { FORMAT_META, KIND_LABEL, formatSize } from "../../lib/format";
import { version as APP_VERSION } from "../../../package.json";
import { useState } from "react";
import AboutDialog from "./AboutDialog";

interface Props {
  doc: DocumentInfo | null;
  /** 뷰어가 알려주는 추가 정보 (인코딩, 줄 수, 행 · 열 수 등) */
  details: string[];
}

export default function StatusBar({ doc, details }: Props) {
  const [about, setAbout] = useState(false);
  return (
    <footer className="statusbar">
      {doc ? (
        <>
          <span>
            {KIND_LABEL[doc.kind]} · {FORMAT_META[doc.format].label}
          </span>
          {details.map((d) => (
            <span key={d}>{d}</span>
          ))}
          <span>{formatSize(doc.size)}</span>
        </>
      ) : (
        <span>준비됨</span>
      )}
      <span className="statusbar__spacer" />
      <button className="statusbar__about" onClick={() => setAbout(true)} title="omnidoc 정보">
        omnidoc {APP_VERSION}
      </button>
      {about && <AboutDialog onClose={() => setAbout(false)} />}
    </footer>
  );
}
