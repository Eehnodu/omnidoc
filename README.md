# omnidoc

한글 · Word · Excel · PowerPoint · PDF 문서를 하나의 도구에서 열고 · 보고 · 편집하는 데스크톱 문서 툴.

## 지원 포맷

| 구분 | 포맷 |
|---|---|
| 한글 | HWP, HWPX |
| MS Office | DOCX, DOC, XLSX, XLS, PPTX, PPT |
| 기타 | PDF, CSV, TXT, MD |

## 목표

- 한컴오피스 · MS Office 없이 위 포맷 열람 · 편집 · 저장
- 포맷 간 변환

## 구조

```
파일 → [포맷별 파서] → 공통 문서 모델 → [렌더러 / 에디터]
                              ↓
                       [포맷별 저장기] → 파일
```

| 대상 | 처리 위치 |
|---|---|
| HWP, HWPX | Rust 직접 구현 (`src-tauri/src/formats/hwp.rs`, `hwpx.rs`) |
| DOC, XLS, PPT | LibreOffice sidecar 변환 (`src-tauri/src/formats/legacy.rs`) |
| DOCX, XLSX, PPTX, PDF, CSV, TXT, MD | 프런트엔드 JS 라이브러리 |

```
src/                    React UI
  api/                  Tauri 명령 호출
  component/viewer/     문서 종류별 뷰어
  types/                Rust 쪽 직렬화 타입과 맞춘 타입
src-tauri/src/
  document.rs           포맷 판별 (확장자 + 파일 시그니처)
  formats/              포맷별 파서 · 저장기
```

## 개발

필요: Node.js 22+, Rust (stable), Windows는 Visual Studio C++ 빌드 도구 · WebView2

```bash
npm install
npm run tauri dev
```

```bash
cd src-tauri && cargo test
```

`npm run dev`로 일반 브라우저에서 열면 Tauri 백엔드 대신 샘플 응답(`src/dev/mockTauri.ts`)으로 화면을 확인할 수 있다. 실제 파일 테스트용 샘플은 `samples/`에 있다.

## 상태

- 뷰어: TXT · MD · CSV (인코딩 자동 감지: UTF-8 · EUC-KR · UTF-16)
- 나머지 포맷은 열기 · 포맷 판별까지
