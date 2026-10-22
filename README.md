<p align="center"><img src="src-tauri/icons/icon.png" width="96" alt=""></p>
<h1 align="center">omnidoc</h1>
<p align="center">한글 · PPT · Word · Excel · PDF 문서를 한곳에서 열고 편집하는 문서 툴</p>

한컴오피스나 MS Office 없이 문서를 열고 고쳐서 원래 형식으로 저장하는 데스크톱 앱입니다. 저장할 때는 고친 부분만 새로 쓰고 나머지는 원본 그대로 둡니다.

## 지원 형식

| 형식 | 지금 되는 것 |
|---|---|
| HWP · HWPX · DOCX | 보기 · 편집 · 저장 |
| XLSX · XLSM | 보기 · 편집 · 저장 |
| CSV | 통합 문서로 열어 편집하고 다시 CSV 로 저장 |
| TXT · MD | 보기 (인코딩 자동 감지: UTF-8 · EUC-KR · UTF-16) |
| PPTX · PDF · DOC · XLS · PPT | 형식 판별까지 (뷰어 준비 중) |

## 주요 기능

- 한글 · Word 보기: 글자 · 문단 모양, 표, 그림 · 도형 · 글상자, 머리말 · 꼬리말, 각주 · 미주, 문단 번호, 다단, 수식, 옛한글
- Word 의 변경 내용 추적 · 메모 표시
- 한글 · Word 편집: 글 고치기, 글자 · 문단 모양, 표 편집, 그림 · 각주 넣기, 하이퍼링크, 찾아 바꾸기, 인쇄, 되돌리기
- Excel: 함수 240여 개 계산, 셀 서식 · 조건부 서식 · 데이터 유효성, 표 · 차트 · 피벗 테이블 · 스파크라인, 필터 · 정렬, Excel 과 같은 탭 리본
- 매크로가 든 통합 문서는 매크로를 그대로 두고 저장 (VBA 코드는 보기만, 실행하지 않음)
- 열 수 없는 것: 암호를 건 HWP, 한글 97 이전 HWP

## 실행

필요: Node.js 22+, Rust (stable). Windows 는 Visual Studio C++ 빌드 도구와 WebView2 가 있어야 합니다.

```bash
npm install
npm run tauri dev     # 앱 실행
npm run tauri build   # 설치 파일 만들기 (NSIS)
```

`npm run dev` 로 브라우저에서 열면(http://localhost:1420) Tauri 백엔드 대신 샘플 응답(`src/dev/mockTauri.ts`)으로 화면만 확인할 수 있습니다.

## 테스트

```bash
npm test                      # 프런트엔드 (vitest)
cd src-tauri && cargo test    # Rust 읽기 · 저장
```

`test_file/` 에 형식별 샘플이 있습니다. 올리면 안 되는 실제 문서는 `test_file/private/` 에 두면 커밋되지 않습니다.

## 구조

```
src/                  React 화면 (형식별 뷰어 · 편집기)
src-tauri/src/
  document.rs         형식 판별 (확장자 + 파일 시그니처)
  formats/            형식별 읽기 · 저장 (hwp · hwpx · docx · xlsx …)
```

## 기술 스택

Tauri 2 · Rust · React 19 · TypeScript · Vite

## 서드파티 라이선스

- `test_file/hwp-rs/`: [hwp-rs](https://github.com/hahnlee/hwp-rs) 테스트 파일, Apache License 2.0 ([출처 · 목록](test_file/hwp-rs/README.md), 원문 `test_file/hwp-rs/LICENSE`)
- HWP 파서(`src-tauri/src/formats/hwp.rs`)는 한컴 공개 사양으로 새로 작성했고, 실제 파일과 사양이 다른 부분만 hwp-rs 의 주석을 참고했습니다 (코드 복사 없음)
- 옛한글 변환은 KTUG 한양 PUA 변환표(공개 도메인)를 씁니다
