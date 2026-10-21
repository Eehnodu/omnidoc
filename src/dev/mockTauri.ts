// 브라우저 미리보기 전용. Tauri 명령을 샘플 문서로 흉내 낸다. (개발 빌드에서만 로드)
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { DocumentInfo, Format } from "../types/document";
import { FORMAT_META } from "../lib/format";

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
        case "read_hwpx_document":
          // test_file/sample.hwpx 를 Rust 파서로 읽은 결과 (cargo test export_preview_fixture -- --ignored)
          // 실제 앱처럼 원본 보관 번호를 붙여 저장 흐름도 확인할 수 있게 한다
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
          return import("./sample-xlsx.json").then((m) => (String(args?.path).endsWith(".xlsm") ? { ...m.default, macros: MOCK_MACROS } : m.default));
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
          return null;
        case "plugin:dialog|open":
          // 열 때마다 샘플을 하나씩 돌아가며 고른다.
          return `${SAMPLE_DIR}\\${names[pickIndex++ % names.length]}`;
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
