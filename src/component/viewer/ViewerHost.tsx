import { DocumentInfo, DocumentKind } from "../../types/document";

const KIND_LABEL: Record<DocumentKind, string> = {
  text: "문서",
  sheet: "표",
  slide: "발표",
  pdf: "PDF",
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface Props {
  doc: DocumentInfo;
}

/** 문서 종류에 맞는 뷰어를 고른다. 종류별 뷰어가 생기면 여기서 분기한다. */
export default function ViewerHost({ doc }: Props) {
  return (
    <section className="viewer-placeholder">
      <span className="badge">
        {KIND_LABEL[doc.kind]} · {doc.format.toUpperCase()}
      </span>
      <h2>{doc.name}</h2>
      <p className="muted">{formatSize(doc.size)}</p>
      <p className="muted path">{doc.path}</p>
      <p>이 포맷의 뷰어는 아직 준비 중입니다.</p>
    </section>
  );
}
