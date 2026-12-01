import { Construction } from "lucide-react";
import FormatTile from "../common/FormatTile";
import { FORMAT_META, formatSize } from "../../lib/format";
import { DocumentInfo } from "../../types/document";
import { readDocxDocument, readHwpxDocument } from "../../api/document";
import { readDocDocument, readHwpAny } from "../../api/legacy";
import CsvViewer from "./CsvViewer";
import FlowViewer from "./flow/FlowViewer";
import MarkdownViewer from "./MarkdownViewer";
import TextViewer from "./TextViewer";
import SheetViewer from "./sheet/SheetViewer";
import SlideViewer from "./slide/SlideViewer";
import PdfViewer from "./pdf/PdfViewer";
import ViewerBoundary from "./ViewerBoundary";

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
  /** 편집 뷰어: 저장하지 않은 고침이 생기거나 없어질 때 */
  onModified?: (modified: boolean) => void;
  /** 다른 이름으로 저장한 뒤 그 파일로 다시 열기 */
  onReopen?: (path: string) => void;
  /** 새 통합 문서 */
  onNew?: () => void;
}

/** 포맷에 맞는 뷰어를 고른다. 그리기 오류는 뷰어 안에서 막는다. */
export default function ViewerHost(props: Props) {
  return (
    <ViewerBoundary key={props.doc.path || props.doc.name}>
      <PickViewer {...props} />
    </ViewerBoundary>
  );
}

function PickViewer({ doc, onStatus, onModified, onReopen, onNew }: Props) {
  switch (doc.format) {
    case "txt":
      return <TextViewer key={doc.path} doc={doc} onStatus={onStatus} />;
    case "md":
      return <MarkdownViewer key={doc.path} doc={doc} onStatus={onStatus} />;
    case "csv":
      // CSV 도 Excel 처럼 통합 문서로 열어 고치고, 저장하면 다시 CSV 로 (아주 큰 파일은 읽기 전용 보기)
      return doc.size > 30_000_000 ? <CsvViewer key={doc.path} doc={doc} onStatus={onStatus} /> : <SheetViewer key={doc.path} doc={doc} onStatus={onStatus} onModified={onModified} onReopen={onReopen} onNew={onNew} />;
    case "hwpx":
      return <FlowViewer key={doc.path} doc={doc} load={readHwpxDocument} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
    case "hwp":
      // 한글 97 (HWP 3.0) · 문서 암호가 걸린 HWP 는 화면 쪽에서 바꾸거나 풀어서 연다
      return <FlowViewer key={doc.path} doc={doc} load={readHwpAny} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
    case "docx":
      return <FlowViewer key={doc.path} doc={doc} load={readDocxDocument} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
    case "doc":
      // Word 97-2003: DOCX 로 바꿔 연다 (저장은 .docx)
      return <FlowViewer key={doc.path} doc={doc} load={readDocDocument} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
    case "pdf":
      return <PdfViewer key={doc.path} doc={doc} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
    case "xlsx":
    case "xls":
      return <SheetViewer key={doc.path || doc.name} doc={doc} onStatus={onStatus} onModified={onModified} onReopen={onReopen} onNew={onNew} />;
    case "pptx":
    case "ppt":
      return <SlideViewer key={doc.path || doc.name} doc={doc} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
    default:
      return <ComingSoon doc={doc} />;
  }
}

function ComingSoon({ doc }: { doc: DocumentInfo }) {
  return (
    <div className="coming-soon">
      <FormatTile format={doc.format} size="lg" />
      <h2>{doc.name}</h2>
      <p className="coming-soon__meta">
        {FORMAT_META[doc.format].label} · {formatSize(doc.size)}
      </p>
      <p className="coming-soon__note">
        <Construction size={16} />
        {FORMAT_META[doc.format].label} 뷰어는 아직 준비 중입니다.
      </p>
    </div>
  );
}
