// 브라우저 미리보기 전용. Tauri 명령을 샘플 문서로 흉내 낸다. (개발 빌드에서만 로드)
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { DocumentInfo, Format } from "../types/document";
import { FORMAT_META } from "../lib/format";

const mockDocs = () => (window as unknown as { __mockDocs?: Record<string, string> }).__mockDocs;
const mockDoc = (path: unknown) => mockDocs()?.[String(path)];

const SAMPLE_DIR = "C:\\Users\\me\\Documents\\샘플";

const SAMPLES: Record<string, { format: Format; text?: string; size?: number }> = {
  "회의록.md": {
    format: "md",
    text: `# 주간 회의록

**일시** 2026-10-19 (월) 10:00 · **참석** 김하늘, 이도윤, 박서연

## 안건

1. omnidoc 1단계 범위 확정
2. HWP 파서 일정
3. 디자인 리뷰

## 결정 사항

| 항목 | 담당 | 기한 |
|---|---|---|
| TXT · MD · CSV 뷰어 | 이도윤 | 10/24 |
| HWPX 열람 | 김하늘 | 11/07 |
| 앱 아이콘 | 박서연 | 10/21 |

> 한글 문서는 받은 그대로 고쳐서 다시 보내야 하는 경우가 많으니, 저장까지 지원한다.

### 할 일

- [x] 레포 생성
- [x] 뼈대 잡기
- [ ] 뷰어 구현

\`\`\`rust
fn main() {
    println!("안녕, omnidoc");
}
\`\`\`

자세한 내용은 [Tauri 문서](https://tauri.app)를 참고.
`,
  },
  "메모.txt": {
    format: "txt",
    text: Array.from(
      { length: 40 },
      (_, i) =>
        [
          "오늘 할 일: 견적서 확인, 거래처 회신, 월말 정산 자료 정리",
          "",
          "긴 줄 예시 — 텍스트 뷰어는 줄 바꿈을 켜고 끌 수 있고, 줄 번호를 숨길 수도 있습니다. 이 줄은 창 너비보다 길어서 줄 바꿈 옵션을 확인하기 좋습니다.",
          "    들여쓰기된 줄",
        ][i % 4],
    ).join("\n"),
  },
  "매출.csv": {
    format: "csv",
    text: [
      "월,지역,제품,수량,단가,매출,비고",
      ...Array.from({ length: 60 }, (_, i) => {
        const month = `2026-${String((i % 12) + 1).padStart(2, "0")}`;
        const region = ["서울", "부산", "대구", "광주", "대전"][i % 5];
        const product = ["노트북", "모니터", "키보드", "마우스"][i % 4];
        const qty = 10 + ((i * 37) % 90);
        const price = [1290000, 349000, 89000, 39000][i % 4];
        const note = i % 7 === 0 ? "\"프로모션, 1+1\"" : "";
        return `${month},${region},${product},${qty},${price},"${(qty * price).toLocaleString("en-US")}",${note}`;
      }),
    ].join("\n"),
  },
  "샘플.hwpx": { format: "hwpx", size: 9_288 },
  "매출.xlsx": { format: "xlsx", size: 11_046 },
  "매크로.xlsm": { format: "xlsx", size: 24_576 },
  "사업계획서.hwp": { format: "hwp", size: 482_304 },
  "분기보고.pptx": { format: "pptx", size: 3_211_776 },
  "발표.ppsx": { format: "pptx", size: 3_211_776 },
  "옛발표.ppt": { format: "ppt", size: 249_856 },
  "옛장부.xls": { format: "xls", size: 18_432 },
  "안내문.pdf": { format: "pdf", size: 90_236 },
};

const KIND: Record<Format, DocumentInfo["kind"]> = {
  hwp: "text",
  hwpx: "text",
  docx: "text",
  doc: "text",
  txt: "text",
  md: "text",
  xlsx: "sheet",
  xls: "sheet",
  csv: "sheet",
  pptx: "slide",
  ppt: "slide",
  pdf: "pdf",
};

const MOCK_MACROS = [
  { name: "ThisWorkbook", kind: "document", code: `Option Explicit

Private Sub Workbook_Open()
    ' 열 때 첫 시트로
    Worksheets(1).Activate
End Sub`, procs: [{ name: "Workbook_Open", kind: "sub", public: false, runnable: false }] },
  {
    name: "Module1",
    kind: "standard",
    code: `Option Explicit

Sub 합계구하기()
    Dim r As Long
    r = Range("A1").CurrentRegion.Rows.Count
    Range("H1").Value = "합계"  ' 머리글
    Range("H2").Formula = "=SUM(F2:F" & r & ")"
End Sub

Public Function 부가세(금액 As Double) As Double
    부가세 = 금액 * 0.1
End Function`,
    procs: [
      { name: "합계구하기", kind: "sub", public: true, runnable: true },
      { name: "부가세", kind: "function", public: true, runnable: false },
    ],
  },
];

const names = Object.keys(SAMPLES);
let pickIndex = 0;

function info(path: string): DocumentInfo {
  const name = path.split("\\").pop() ?? path;
  const sample = SAMPLES[name];
  if (!sample) throw `파일을 열 수 없습니다: ${path}`;
  return {
    path,
    name,
    format: sample.format,
    kind: KIND[sample.format],
    size: sample.size ?? new TextEncoder().encode(sample.text ?? "").length,
  };
}

export function installMockTauri() {
  mockWindows("main");
  mockIPC(
    (cmd, payload) => {
      const args = payload as Record<string, unknown> | undefined;
      switch (cmd) {
        case "startup_path":
          return null;
        case "inspect_document":
          return info(String(args?.path));
        case "read_hwp_document":
        case "read_docx_document":
        case "read_hwpx_document":
          // test_file/sample.hwpx 를 Rust 파서로 읽은 결과 (cargo test export_preview_fixture -- --ignored)
          // 실제 앱처럼 원본 보관 번호를 붙여 저장 흐름도 확인할 수 있게 한다
          // 확인용: window.__mockDocs[경로] 에 주소를 넣어 두면 그 JSON 을 문서로 연다 (cargo test export_json)
          if (mockDoc(args?.path)) return fetch(mockDoc(args?.path)!).then((r) => r.json());
          return import("./sample-hwpx.json").then((m) => ({ ...m.default, source: 1 }));
        case "new_xlsx_document":
          return {
            sheets: [{ name: "Sheet1", part: "xl/worksheets/sheet1.xml", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 16.5, merges: [], showGrid: true }],
            styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }],
            originalStyles: 1,
            active: 0,
            defaultFont: { name: "맑은 고딕", size: 11 },
            images: {},
            source: 3,
          };
        case "read_xlsx_document":
          // test_file/sample.xlsx 를 Rust 파서로 읽은 결과 (cargo test xlsx::tests::export_preview_fixture -- --ignored)
          // 매크로.xlsm 은 같은 내용에 VBA 모듈을 붙여 매크로 대화 상자를 확인한다
          if (mockDoc(args?.path)) return fetch(mockDoc(args?.path)!).then((r) => r.json());
          return import("./sample-xlsx.json").then((m) => (String(args?.path).endsWith(".xlsm") ? { ...m.default, macros: MOCK_MACROS } : m.default));
        case "load_model3d": {
          // 브라우저 미리보기: 정육면체 GLB
          return makeCubeGlb();
        }
        case "load_image": {
          // 브라우저 미리보기: 그러데이션 그림을 만들어 돌려준다
          const canvas = document.createElement("canvas");
          canvas.width = 240;
          canvas.height = 120;
          const g = canvas.getContext("2d")!;
          const grad = g.createLinearGradient(0, 0, 240, 120);
          grad.addColorStop(0, "#4c6ef5");
          grad.addColorStop(1, "#f783ac");
          g.fillStyle = grad;
          g.fillRect(0, 0, 240, 120);
          return { image: canvas.toDataURL("image/png"), width: 240, height: 120 };
        }
        case "read_pdf_bytes":
        case "pdf_preview_bytes":
          // test_file/sample.pdf (공개 표본)
          // 확인용: window.__mockPdfUrl 을 정하면 그 파일 (예: 저장 결과)
          // PowerPoint: test_file/sample.pptx (공개 표본) · window.__mockPptxUrl 이 있으면 그 파일
          // Word · Excel 97-2003: test_file/sample.doc · sample.xls (공개 표본) — 바꾼 DOCX · XLSX 는 임시 파일로 쓰고
          // 가짜 리더는 늘 같은 표본 내용을 돌려주므로, 미리보기에서는 연결 흐름만 본다 (변환 결과는 vitest · Office 로 확인)
          if (/\.doc$/i.test(String(args?.path ?? ""))) return import("../../test_file/sample.doc?url").then((m) => fetch(m.default)).then((r) => r.arrayBuffer());
          if (/\.xls$/i.test(String(args?.path ?? ""))) return import("../../test_file/sample.xls?url").then((m) => fetch(m.default)).then((r) => r.arrayBuffer());
          // PowerPoint 97-2003: test_file/sample.ppt (공개 표본)
          if (/\.ppt$/i.test(String(args?.path ?? ""))) return import("../../test_file/sample.ppt?url").then((m) => fetch(m.default)).then((r) => r.arrayBuffer());
          if (/\.(pptx|pptm|ppsx|ppsm|potx|potm)$/i.test(String(args?.path ?? ""))) {
            const u = (window as unknown as { __mockPptxUrl?: string }).__mockPptxUrl;
            if (u) return fetch(u).then((r) => r.arrayBuffer());
            return import("../../test_file/sample.pptx?url").then((m) => fetch(m.default)).then((r) => r.arrayBuffer());
          }
          if ((window as unknown as { __mockPdfUrl?: string }).__mockPdfUrl) return fetch((window as unknown as { __mockPdfUrl: string }).__mockPdfUrl).then((r) => r.arrayBuffer());
          return import("../../test_file/sample.pdf?url").then((m) => fetch(m.default)).then((r) => r.arrayBuffer());
        case "pdf_meta":
          return { encrypted: false, owner: true, permissions: -1, encryption: "", signatures: [], version: "1.7", fonts: [], tagged: true, linearized: false, pageObjs: [], pageLabels: [], view: { pageLayout: "", pageMode: "", fitWindow: false, centerWindow: false, displayDocTitle: false, hideToolbar: false, hideMenubar: false } };
        case "ocr_languages":
          return ["ko", "en-US"];
        case "pdf_ocr":
          return { lines: [{ text: "흉내 글자", words: [{ text: "흉내", rect: [100, 100, 80, 30] }, { text: "글자", rect: [190, 100, 80, 30] }] }], angle: 0, language: "ko" };
        case "pdf_fonts":
          return ["맑은 고딕", "굴림", "돋움", "바탕", "궁서", "Arial", "Times New Roman"];
        case "print_to_pdf": {
          // 확인용: 화면 없는 브라우저 시험이 window.__onPrintToPdf 로 받아 같은 엔진의 PDF 를 만든다
          const hook = (window as unknown as { __onPrintToPdf?: (path: string) => Promise<void> }).__onPrintToPdf;
          if (!hook) throw "브라우저 미리보기에서는 PDF를 만들 수 없습니다";
          return hook(String(args?.path));
        }
        case "convert_document":
          (window as unknown as { __omnidocSaved: unknown }).__omnidocSaved = args;
          return [];
        case "release_document":
          return null;
        case "free_path":
          return args?.path;
        case "list_documents":
          return mockDocs() ? Object.keys(mockDocs()!) : Object.keys(SAMPLES).map((n) => `${SAMPLE_DIR}\\${n}`);
        case "save_binary_file":
          // 개발 서버가 test_file/private/mock-saved/ 에 써 준다 (실제 Office 로 열어 보는 확인용)
          (window as unknown as { __omnidocSaved: unknown }).__omnidocSaved = args;
          return fetch(`/__mock-save?name=${encodeURIComponent(String(args?.path ?? "saved").split(/[\\/]/).pop() ?? "saved")}`, { method: "POST", body: String(args?.data ?? "").split(",").pop() }).then(() => null);
        case "pdf_export_docx":
        case "save_pdf_document":
          (window as unknown as { __omnidocSaved: unknown }).__omnidocSaved = args;
          return null;
        case "read_file_base64":
          return "";
        case "save_hwp_document":
        case "save_hwpx_document":
        case "save_docx_document":
        case "save_xlsx_document":
        case "save_text_file":
          // 브라우저 미리보기에서는 파일을 쓰지 않고, 확인용으로 마지막 저장 요청만 남긴다
          (window as unknown as { __omnidocSaved: unknown }).__omnidocSaved = args;
          return null;
        case "read_text_document": {
          const name = String(args?.path).split("\\").pop() ?? "";
          return { text: SAMPLES[name]?.text ?? "", encoding: "UTF-8" };
        }
        case "plugin:dialog|ask":
          return window.confirm(String(args?.message ?? ""));
        case "plugin:dialog|message": {
          // ask()는 message 명령으로 묻고, 누른 단추 이름(직접 붙인 이름이면 그 글자)을 돌려받는다
          // 플러그인은 직접 붙인 단추를 { OkCancelCustom: [확인, 취소] } 모양으로 넘긴다
          const buttons = args?.buttons as { OkCancelCustom?: [string, string]; OkCustom?: string } | string | undefined;
          const ok = window.confirm(String(args?.message ?? ""));
          if (typeof buttons === "object" && buttons?.OkCancelCustom) return ok ? buttons.OkCancelCustom[0] : buttons.OkCancelCustom[1];
          if (typeof buttons === "object" && buttons?.OkCustom) return buttons.OkCustom;
          if (buttons === "YesNo") return ok ? "Yes" : "No";
          return ok ? "Ok" : "Cancel";
        }
        case "plugin:dialog|save":
          // 확인용: window.__mockSavePath 를 정하면 그 경로를 고른 것으로
          return (window as unknown as { __mockSavePath?: string }).__mockSavePath ?? null;
        case "plugin:dialog|open":
          // 열 때마다 샘플을 하나씩 돌아가며 고른다.
          return `${SAMPLE_DIR}\\${names[pickIndex++ % names.length]}`;
        case "plugin:updater|check":
          // 확인용: window.__mockUpdate = "9.9.9" 로 정하면 그 버전이 있는 것으로
          {
            const v = (window as unknown as { __mockUpdate?: string }).__mockUpdate;
            return v ? { rid: 1, currentVersion: "0.0.0", version: v, rawJson: {} } : null;
          }
        case "plugin:updater|download_and_install":
        case "plugin:process|restart":
          (window as unknown as { __mockUpdated?: string }).__mockUpdated = cmd;
          return null;
        case "plugin:path|resolve_directory":
          return "C:\\mock\\temp";
        case "plugin:path|join":
          return (args?.paths as string[] | undefined)?.join("\\") ?? "";
        case "plugin:opener|open_url":
          window.open(String(args?.url), "_blank");
          return null;
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  console.info(
    `[mock] Tauri 백엔드 흉내 중. 샘플: ${names.map((n) => FORMAT_META[SAMPLES[n].format].label).join(", ")}`,
  );
}

/** 미리보기용 정육면체 GLB (data URL) */
function makeCubeGlb(): string {
  const faces: [number[], number[][]][] = [
    [[1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]]],
    [[-1, 0, 0], [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]]],
    [[0, 1, 0], [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]]],
    [[0, -1, 0], [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]]],
    [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]],
    [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]],
  ];
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  faces.forEach(([n, quad]) => {
    const b = pos.length / 3;
    quad.forEach((p) => (pos.push(...p), nor.push(...n)));
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const pb = new Float32Array(pos).buffer;
  const nb = new Float32Array(nor).buffer;
  const ib = new Uint16Array(idx).buffer;
  const bin = new Uint8Array(pb.byteLength + nb.byteLength + ib.byteLength);
  bin.set(new Uint8Array(pb), 0);
  bin.set(new Uint8Array(nb), pb.byteLength);
  bin.set(new Uint8Array(ib), pb.byteLength + nb.byteLength);
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.27, 0.45, 0.77, 1] } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pb.byteLength },
      { buffer: 0, byteOffset: pb.byteLength, byteLength: nb.byteLength },
      { buffer: 0, byteOffset: pb.byteLength + nb.byteLength, byteLength: ib.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
    ],
  };
  let js = new TextEncoder().encode(JSON.stringify(gltf));
  const pad = (4 - (js.length % 4)) % 4;
  if (pad) js = new Uint8Array([...js, ...new Array(pad).fill(32)]);
  const binPad = new Uint8Array(Math.ceil(bin.length / 4) * 4);
  binPad.set(bin);
  const total = 12 + 8 + js.length + 8 + binPad.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, js.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20);
  dv.setUint32(20 + js.length, binPad.length, true);
  dv.setUint32(24 + js.length, 0x004e4942, true);
  out.set(binPad, 28 + js.length);
  let s = "";
  out.forEach((b) => (s += String.fromCharCode(b)));
  return `data:model/gltf-binary;base64,${btoa(s)}`;
}
