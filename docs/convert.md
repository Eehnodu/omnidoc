# 형식 바꾸기

## 바꿀 수 있는 것

| 원본 | 결과 | 여러 파일 |
|---|---|:-:|
| HWP · HWPX · DOCX · DOC | PDF | ✓ |
| XLSX · XLSM · XLS · CSV | PDF | ✓ |
| PPTX · PPT 등 PowerPoint | PDF | ✓ |
| HWP | HWPX · DOCX | ✓ |
| HWPX | HWP · DOCX | ✓ |
| DOCX | HWP · HWPX | ✓ |
| PDF | Word · Excel · 그림 · 텍스트 | |
| PowerPoint | 그림 (PNG) | |
| XLSX ↔ CSV | | |

- 문서를 연 화면: **PDF로 저장**, **다른 이름 · 다른 형식으로 저장** (저장 창에서 형식을 고릅니다)
- 여러 파일: 위쪽 **변환** 버튼이나 첫 화면의 **여러 파일 PDF로**. 파일이나 폴더를 넣고 바꿀 형식과 저장할 곳을 고릅니다. 같은 이름의 파일이 있으면 덮지 않고 `이름 (1).pdf` 로 씁니다.

## PDF 로 저장

인쇄와 같은 길을 씁니다. 화면에 보이지 않는 인쇄용 판 (`.print-root`, `src/component/convert/PrintRoot.tsx`) 에 쪽을 그리고, 그것을 웹뷰가 PDF 로 씁니다 (`src-tauri/src/print.rs`).

- Windows: WebView2 의 `Page.printToPDF`. 쪽마다 CSS `@page` 크기를 따릅니다.
- macOS: WKWebView 의 인쇄 작업을 파일로 저장. 용지 크기를 하나만 줄 수 있어 **모든 쪽이 첫 쪽 크기**로 나옵니다.

결과는 omnidoc 의 화면 배치를 따릅니다. 한글 · Word · Excel 이 찍는 것과 쪽 나눔이 다를 수 있습니다.

## HWP ↔ HWPX ↔ DOCX

`src-tauri/src/formats/convert/` 가 읽어 들인 문서 모델에서 새 파일을 처음부터 만듭니다. (평소 저장은 원본을 두고 고친 곳만 다시 쓰지만, 형식이 바뀌면 그럴 원본이 없습니다.)

옮기는 것: 구역 · 쪽 크기 · 여백 · 다단, 머리말 · 꼬리말 · 쪽 번호, 글자 · 문단 모양, 탭, 번호 · 글머리표 목록, 표 (병합 · 테두리 · 배경), 그림, 글상자 · 도형, 수식 (한글 수식 ↔ OMML), 각주 · 미주, 링크.

단순하게 바뀌는 것: 차트는 그림이 되고, 필드 · 차례는 지금 보이는 글자가 됩니다. 변경 내용 추적은 넣은 글은 확정하고 지운 글은 뺍니다.

옮기지 못하는 것: 메모, 책갈피, 찾아보기 표시, 숨긴 글자, OLE · 양식 개체.

옮기지 못했거나 달라진 것은 저장 뒤에 종류별로 묶어 알려 줍니다. 배포용 문서는 바꿀 수 없습니다.

만든 HWP · HWPX 는 한컴 표본 파일과 레코드 짜임을 비교하는 시험으로 확인합니다 (`convert/tests.rs`, `convert/check.rs`). DOCX 는 Word 에서 열어 확인했습니다.
