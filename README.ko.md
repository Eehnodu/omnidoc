<p align="center"><img src="src-tauri/icons/icon.png" width="96" alt=""></p>
<h1 align="center">omnidoc</h1>
<p align="center">한글 · PPT · Word · Excel · PDF 문서를 한곳에서 열고 편집하는 문서 툴</p>

<p align="center"><a href="README.md">English</a> · 한국어</p>

<p align="center">
  <a href="https://github.com/Eehnodu/omnidoc/releases/latest"><img src="https://img.shields.io/github/v/release/Eehnodu/omnidoc" alt="최신 릴리스"></a>
  <a href="https://github.com/Eehnodu/omnidoc/actions/workflows/ci.yml"><img src="https://github.com/Eehnodu/omnidoc/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Eehnodu/omnidoc/releases"><img src="https://img.shields.io/github/downloads/Eehnodu/omnidoc/total" alt="내려받기 수"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Eehnodu/omnidoc" alt="MIT 라이선스"></a>
</p>

<p align="center"><img src="docs/images/hwp.png" width="860" alt="omnidoc 에서 HWPX 문서를 연 화면"></p>

한컴오피스나 MS Office 없이 문서를 열고 고쳐서 원래 형식으로 저장하는 데스크톱 앱입니다. 저장할 때는 고친 부분만 새로 쓰고 나머지는 원본 그대로 둡니다.

## 지원 형식

| 형식 | 지금 되는 것 |
|---|---|
| HWP · HWPX · DOCX | 보기 · 편집 · 저장 |
| XLSX · XLSM | 보기 · 편집 · 저장 |
| PDF | 보기 · 편집 · 저장 (암호 PDF 포함) |
| CSV | 통합 문서로 열어 편집하고 다시 CSV 로 저장 |
| TXT · MD | 보기 (인코딩 자동 감지: UTF-8 · EUC-KR · UTF-16) |
| PPTX · PPTM · PPSX · PPSM · POTX · POTM | 보기 · 편집 · 저장 · 슬라이드 쇼 (PPSX 는 열면 바로 쇼) |
| DOC · XLS · PPT (97-2003) | 새 형식으로 바꿔 보기 · 편집, 저장은 DOCX · XLSX · PPTX 로 ([docs/legacy-office.md](docs/legacy-office.md)) |

## 주요 기능

- 한글 · Word 보기: 글자 · 문단 모양, 표, 그림 · 도형 · 글상자, 머리말 · 꼬리말, 각주 · 미주, 문단 번호, 다단, 수식, 옛한글
- Word 의 변경 내용 추적 · 메모 표시
- 한글 · Word 편집: 글 고치기, 글자 · 문단 모양, 표 편집, 그림 · 각주 넣기, 하이퍼링크, 찾아 바꾸기, 인쇄, 되돌리기
- Excel: 함수 240여 개 계산, 셀 서식 · 조건부 서식 · 데이터 유효성, 표 · 차트 · 피벗 테이블 · 스파크라인, 필터 · 정렬, Excel 과 같은 탭 리본
- Excel 피벗: 슬라이서 · 시간 표시 막대로 거르기, 레이블 필터 / 사용자 지정 보기
- Excel 개체: 아이콘(SVG) · 3D 모델(GLB, 끌어서 돌리기) · SmartArt(레이아웃 159종, 텍스트 창) · 수식 편집기 · 양식 컨트롤(단추 · 확인란 · 콤보 상자 등, 셀 연결)
- VBA 매크로: 실행기 내장 (셀 · 서식 · 시트 · 함수 · 반복 · 오류 처리 · 이벤트), VBA 편집기 · 직접 실행 창 · 매크로 기록, 고친 코드를 .xlsm 에 저장 (파일 · 다른 프로그램을 건드리는 명령은 실행하지 않음)
- 맞춤법 검사 (Windows 맞춤법 사전 + 자주 틀리는 말), 쿼리 및 연결 (Power Query M 보기, 텍스트 · CSV 원본 새로 고침)
- PDF 보기: 쪽 썸네일 · 책갈피 · 찾기 · 글자 고르기 · 링크 · 레이어 · 첨부 파일 · 서명 정보, 연속 · 두 쪽 · 한 쪽 · 전체 화면 · 어둡게 읽기, 소리 내어 읽기
- PDF 주석: 형광펜 · 밑줄 · 취소선 · 물결선 · 메모 · 글상자 · 펜 · 선 · 화살표 · 도형 · 다각형 · 도장 · 서명 · 거리 · 넓이 재기, 답글 · 상태, XFDF 내보내기 · 가져오기
- PDF 편집: 글자 넣기 · 쪽의 글자 고치기 · 그림 · 흰색 덮기 · 링크, 워터마크 · 머리글/바닥글 · 배경 · 쪽 번호 · 베이츠 번호, 글자 인식 (Windows OCR)
- PDF 쪽: 순서 바꾸기 · 회전 · 지우기 · 복제 · 빈 쪽 · 다른 PDF · 그림에서 넣기 · 바꾸기 · 자르기 · 추출 · 나누기 · 쪽 번호 매기기
- PDF 양식 · 보안: 양식 채우기 · 필드 만들기 · 평면화, 가리기 (글자 · 그림 · 선을 실제로 지움), 암호 (AES-256 · AES-128), 숨은 정보 지우기, 문서 비교, Word · Excel · 그림 · 텍스트로 내보내기
- PowerPoint 보기: 마스터 · 레이아웃 상속, 테마 색 · 글꼴, 프리셋 도형 · 자유형 · 그룹, 그림 · 표 · 차트 · SmartArt (저장된 그림으로), 여러 슬라이드 · 개요 · 읽기용 보기
- PowerPoint 편집: 글 고치기 (글꼴 · 단락 · 글머리표 · 수준), 도형 · 텍스트 상자 · 그림 · 표 넣기, 옮기기 · 크기 · 회전 · 정렬 · 그룹, 채우기 · 윤곽선 · 그림자, 펜 · 형광펜, 새 슬라이드 · 레이아웃 · 복제 · 숨기기 · 끌어서 순서 바꾸기, 배경 · 슬라이드 크기 · 테마 색 · 글꼴, 머리글/바닥글, 링크, 슬라이드 노트, 메모, 찾아 바꾸기, 맞춤법, 인쇄 · 그림 (PNG) 내보내기
- PowerPoint 쇼: 전환 18종 · 애니메이션 (나타내기 · 강조 · 끝내기, 클릭 · 함께 · 다음), 발표자 보기 (다음 슬라이드 · 노트 · 시간), 펜 · 레이저 포인터
- 형식 바꾸기: HWP · HWPX · 워드 · 엑셀 · PPT → PDF, HWP ↔ HWPX, HWP · HWPX → 워드, 워드 → HWP · HWPX, 한글 · 워드 → TXT · Markdown · HTML, 엑셀 → CSV, PDF → 워드 · 텍스트 · 그림, PDF 하나로 묶기. 편집 화면의 **PDF로 저장** · **다른 형식으로 저장**, 또는 위쪽 **변환** 버튼으로 여러 파일을 한꺼번에, 파일을 창에 끌어다 형식 칸에 놓으면 바로 변환 ([docs/convert.md](docs/convert.md))
- 한글 문서 암호: 한글 2007 이후 HWP 5.0 ('보통' 수준) 와 한글 97 암호 문서는 암호를 넣어 엽니다. 저장하면 암호 없이 저장됩니다 (저장할 때 묻습니다)
- 한글 97 (HWP 3.0) 은 HWPX 로 바꿔 열고 .hwpx 로 저장합니다 ([docs/hwp-legacy.md](docs/hwp-legacy.md))
- 형식을 바꿀 때 옮기지 못하는 것 (메모 · 책갈피 · OLE 개체 등) 은 저장 뒤에 알려 줍니다. macOS 에서는 PDF 의 모든 쪽이 첫 쪽 용지 크기로 나옵니다
- 열 수 없는 것: 한글 2.x 이하, 공개 자료가 없는 옛 암호 방식 (한글 2004 이전 · '높음' 수준), HWPX 암호 문서

## 설치

[Releases](https://github.com/Eehnodu/omnidoc/releases) 에서 내려받습니다.

- Windows: `omnidoc_*_x64-setup.exe`
- macOS: Apple 실리콘은 `*_aarch64.dmg`, 인텔은 `*_x64.dmg`. Apple 인증서로 서명하지 않은 앱이라 응용 프로그램 폴더에 넣은 뒤 터미널에서 `xattr -cr /Applications/omnidoc.app` 를 한 번 실행합니다. (글자 인식 · Windows 맞춤법 사전은 Windows 에서만 됩니다)

0.2.1 부터는 앱 안에서 업데이트합니다. 새 버전이 있으면 위쪽 오른편에 **업데이트 x.y.z** 버튼이 나오고, 평소에는 같은 자리의 ↻ 버튼으로 직접 확인합니다. 누르면 받아서 서명을 확인한 뒤 설치하고 앱을 다시 켭니다 (저장하지 않은 고침이 있으면 먼저 묻습니다). 0.2.0 이하는 이 기능이 없어 한 번은 직접 내려받아 설치해야 합니다.

문서는 내 PC 안에서 읽고 저장하며 어디에도 올리지 않습니다. 앱이 스스로 인터넷에 묻는 것은 새 버전 확인 (GitHub Releases) 뿐입니다.

## 화면

| | |
|---|---|
| ![Excel 편집 화면](docs/images/excel.png) | ![PowerPoint 편집 화면](docs/images/powerpoint.png) |
| ![PDF 화면](docs/images/pdf.png) | ![한글 문서 편집 화면](docs/images/hwp.png) |

화면은 브라우저 미리보기 (`npm run dev`) 에서 이 저장소의 샘플 문서로 찍었습니다.

## 실행

필요: Node.js 22+, Rust (stable). Windows 는 Visual Studio C++ 빌드 도구와 WebView2 가 있어야 합니다.

```bash
npm install
npm run tauri dev     # 앱 실행
npm run tauri build   # 설치 파일 만들기 (NSIS)
```

`npm run dev` 로 브라우저에서 열면(http://localhost:1420) Tauri 백엔드 대신 샘플 응답(`src/dev/mockTauri.ts`)으로 화면만 확인할 수 있습니다.

앱 아이콘 원본은 `src-tauri/icons/source.png`(1024px, 바깥 투명)입니다. 바꾸면 `npx tauri icon src-tauri/icons/source.png` 로 모든 크기를 다시 만들고, 이 명령이 함께 만드는 `android/` · `ios/` 폴더는 지웁니다. 툴바 로고는 `64x64.png` 를 그대로 씁니다.

## 테스트

```bash
npm test                      # 프런트엔드 (vitest)
cd src-tauri && cargo test    # Rust 읽기 · 저장
```

두 테스트 모두 push · PR 마다 [CI](.github/workflows/ci.yml) 에서 돕니다. `test_file/` 에 형식별 샘플이 있습니다. 올리면 안 되는 실제 문서는 `test_file/private/` 에 두면 커밋되지 않습니다.

## 구조

```
src/                  React 화면 (형식별 뷰어 · 편집기)
src-tauri/src/
  document.rs         형식 판별 (확장자 + 파일 시그니처)
  formats/            형식별 읽기 · 저장 (hwp · hwpx · docx · xlsx · pdf …)
  ocr.rs              Windows 글자 인식
```

## 기술 스택

Tauri 2 · Rust · React 19 · TypeScript · Vite

## 기여 · 문의

- 버그는 [이슈](https://github.com/Eehnodu/omnidoc/issues/new/choose) 로 알려 주세요. 문제가 나는 샘플 문서가 있으면 가장 빨리 고칠 수 있습니다 (개인정보 · 대외비 문서는 올리지 마세요)
- 코드 기여 방법은 [CONTRIBUTING.md](CONTRIBUTING.md), 보안 문제 제보는 [SECURITY.md](SECURITY.md)
- 바뀐 내용은 [CHANGELOG.md](CHANGELOG.md), 릴리스 만드는 법은 [docs/releasing.md](docs/releasing.md)

## 라이선스

[MIT](LICENSE). 아래 서드파티 라이선스에 적은 파일은 각자의 라이선스를 따릅니다 (예: `src/lib/legacy/hwp3code.ts` 는 MPL 2.0).

## 서드파티 라이선스

- `test_file/hwp-rs/`: [hwp-rs](https://github.com/hahnlee/hwp-rs) 테스트 파일, Apache License 2.0 ([출처 · 목록](test_file/hwp-rs/README.md), 원문 `test_file/hwp-rs/LICENSE`)
- 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다. (한컴 공개 문서의 저작권 조항에 따라 앱 정보 창 · 이 문서 · HWP 소스에 적습니다)
- HWP 파서(`src-tauri/src/formats/hwp.rs`)는 한컴 공개 사양으로 새로 작성했고, 실제 파일과 사양이 다른 부분만 hwp-rs 의 주석을 참고했습니다 (코드 복사 없음)
- 옛한글 변환은 KTUG 한양 PUA 변환표(공개 도메인)를 씁니다
- 한글 97 문자 변환 표 (`src/lib/legacy/hwp3code.ts`) 는 [LibreOffice](https://github.com/LibreOffice/core) hwpfilter 에서 옮겼습니다 — 그 파일은 MPL 2.0 을 따릅니다
- 한글 97 문서 암호 (`src/lib/legacy/hwp3.ts`) 는 [rhwp](https://github.com/edwardkim/rhwp) `rhwp-password-crypto` (MIT, Copyright (c) 2025-2026 Edward Kim) 를 따라 만들었습니다. HWP 5.0 문서 암호는 공개 역공학 구현 ([hwp-extract](https://github.com/volexity/hwp-extract) BSD-3 · [hwp-crypto](https://github.com/dumoknam/hwp-crypto) MIT · rhwp) 의 알고리즘을 다시 구현했습니다
- PDF 화면은 [pdf.js](https://github.com/mozilla/pdf.js) (pdfjs-dist, Apache License 2.0) 로 그립니다. PDF 저장 (교차 참조 · 암호 · 글꼴 서브셋 · 주석 모양) 은 Rust 로 새로 작성했습니다
