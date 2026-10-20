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
| HWP, HWPX, DOCX | Rust 직접 구현 — 읽기 `hwp.rs` · `hwpx.rs` · `docx.rs`, 저장 `*_write.rs` (고친 문단만 다시 쓰고 나머지는 원본 그대로) |
| 수식 · 그림 · 차트 | OMML→MathML `omml.rs`, EMF/WMF→SVG `metafile.rs`, DrawingML 차트→SVG `chart.rs`, 옛한글 한양 PUA→자모 `hanyang.rs` |
| DOC, XLS, PPT | LibreOffice sidecar 변환 (`src-tauri/src/formats/legacy.rs`) |
| XLSX, PPTX, PDF, CSV, TXT, MD | 프런트엔드 JS 라이브러리 |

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
npm test                      # 프런트엔드 (쪽 나눔 등)
cd src-tauri && cargo test    # Rust (파서)
```

`npm run dev`로 일반 브라우저에서 열면 Tauri 백엔드 대신 샘플 응답(`src/dev/mockTauri.ts`)으로 화면을 확인할 수 있다.

### 테스트 파일

`test_file/`에 포맷별 샘플이 하나씩 있다.

| 파일 | 만든 방법 |
|---|---|
| sample.docx · doc · pdf · xlsx · xls · pptx · ppt | MS Office 자동화 (`scripts/make-office-samples.ps1`) |
| sample.hwpx | OWPML 구조를 직접 작성 (`scripts/make_sample_hwpx.py`), 한컴오피스로 만든 파일 아님 |
| sample.csv (EUC-KR) · txt · md | 직접 작성 |
| hwp-rs/*.hwp | [hwp-rs](https://github.com/hahnlee/hwp-rs) 프로젝트의 기능별 테스트 파일 (Apache-2.0, 원본 그대로) — [출처 · 목록](test_file/hwp-rs/README.md) |
| sample.hwp | 아직 없음 (sample.hwpx와 같은 내용으로 한컴독스에서 변환 예정) |

외부에 올리면 안 되는 실제 문서는 `test_file/private/`에 두면 커밋되지 않는다.
실제 한글 파일로 파서 확인:

```bash
cd src-tauri
OMNIDOC_HWPX_DIR=/path/to/dir cargo test hwpx::tests::real_files -- --ignored --nocapture
OMNIDOC_HWP_DIR=/path/to/dir cargo test hwp::tests::real_files -- --ignored --nocapture
```

## 상태

- TXT · MD · CSV 뷰어 (인코딩 자동 감지: UTF-8 · EUC-KR · UTF-16)
- HWPX · HWP 뷰어 (두 포맷 모두 같은 문서 모델 · 렌더러 사용): 글자 · 문단 모양, 표(병합 · 쪽 넘김 · 머리글 반복), 그림(자르기), 글머리표
  - 도형(사각형 · 타원 · 선 · 다각형 · 묶음) · 글상자, 채우기(단색 · 그러데이션 · 그림) · 선 · 그림자, 글 앞/뒤 · 자리 차지 배치
  - 머리말 · 꼬리말(짝수 · 홀수 쪽), 쪽 번호(위치 · 번호 모양 · 새 번호 · 감추기), 자동 번호, 표 캡션, 각주 · 미주(미주는 구역 · 문서 끝에 모음)
  - 문단 번호 · 개요 번호(1. 가. 1) … 3.2.1. 같은 다단계 번호), 다단(단마다 따로 배치)
  - 문단 테두리/배경, 탭(왼쪽 · 오른쪽 · 가운데, 점선 채움 — 차례 쪽 번호 정렬), 하이퍼링크(기본 브라우저로 열기), 옛한글 조합
  - 각주는 그 각주를 단 쪽(다단이면 단) 아래에 구분선과 함께 배치
  - 그림은 omnidoc:// 주소로 따로 받고 화면 근처 쪽만 그려 큰 문서도 빨리 열림
  - 수식: 한컴 수식 스크립트(분수 · 근호 · 첨자 · ∑ · ∫ · lim · LEFT/RIGHT 괄호 · matrix · cases · pile · 그리스 문자 · rm/it 등)를 MathML로 바꿔 한글이 잡아 둔 크기 · 바탕선에 맞춰 그림
  - HWP 배포용 문서 열람 (작성자가 막아 둔 복사는 화면에서도 막음)
  - 확장자만 바뀐 파일(내용은 HWP인데 이름이 .hwpx 등)은 내용대로 연다
  - 쪽 나눔은 화면에서 실제 높이를 재서 정한다 (한컴 글꼴이 없으면 한글과 쪽 수가 다를 수 있음). 한 쪽보다 큰 표 행은 셀 안의 줄 경계에서 나눈다
  - 바탕쪽 · 쪽 테두리/배경 · 구역 첫 쪽 감추기, 어울림 · 자리 차지(글이 그림 옆 · 위아래로 흐름, 쪽 기준 개체도 피해 감)
  - 장평 · 글자 그림자 · 외곽선 · 양각/음각, 형광펜, 글자 겹치기 · 덧말, 칸 대각선, 문단 테두리 잇기
  - 선 화살표, 그림 효과(회색조 · 흑백 · 밝기 · 대비), 그림 · 도형 캡션, 표 왼쪽 · 오른쪽 캡션, 떠 있는 수식
  - 문자표 기호(Wingdings · Symbol 글자), 구역 중간에서 바뀌는 다단 설정
  - 열 수 없음: 암호를 건 문서(HWP 암호 방식은 공개되지 않음), 한글 97 이전 HWP
  - 한컴 옛한글(한양 PUA) 글자는 첫가끝 자모로 바꿔 그림 (KTUG 한양 PUA 변환표, 공개 도메인)
- DOCX 뷰어 (같은 문서 모델 · 렌더러): 스타일 · 표 스타일(조건부 서식) · 테마 색/글꼴, 번호 매기기, 머리말 · 꼬리말(첫 쪽 · 짝/홀수),
  각주 · 미주, 그림 · 도형 · 글상자, 차트(막대 · 꺾은선 · 영역 · 분산 · 원/도넛) · SmartArt, EMF/WMF 그림, 수식(OMML),
  구역 나누기(새 쪽 · 이어서: 같은 쪽에 단 높이를 맞춰 이어 놓음), 단 구분선, 쪽 테두리
  - 변경 내용 추적(넣은 글 파란 밑줄 · 지운 글 빨간 취소선), 메모(표시에 마우스를 올리면 쓴 사람 · 내용), 덧말(ruby)
  - 밑줄 모양(이중 · 점선 · 물결 · 굵게)과 색, 강조점, 쪽 번호 모양(로마 숫자 등), 전체 쪽 수 필드
- HWP · HWPX · DOCX 편집
  - 글 넣기 · 지우기 · 문단 나누기/합치기 · 줄바꿈, 한글 조합 입력, 표 칸 · 글상자(묶음 · 쪽 기준 포함) · 캡션 · 머리말/꼬리말 · 각주 안 글도 고치기
  - 마우스 · 방향키 · Shift 선택, 복사 · 잘라내기 · 붙여 넣기, 되돌리기 · 다시 실행
  - 글자 모양: 글꼴 · 크기 · 진하게 · 기울임 · 밑줄 · 취소선 · 위/아래 첨자 · 글자 색 · 음영 · 자간 · 장평 (글자 모양 창 Alt+L), 형광펜(리본),
    커서만 둔 채 고르면 다음에 치는 글자에 적용
  - 문단 모양: 정렬 · 여백 · 들여쓰기/내어쓰기 · 문단 위/아래 · 줄 간격 4종 · 글머리표 (문단 모양 창 Alt+T)
  - 문단 번호(1. 가. 1) …): 켜고 끄기, 수준 바꾸기(Tab · Shift+Tab, 리본), 빈 번호 문단에서 Enter로 목록 끝내기.
    문단을 넣고 지우면 번호를 바로 다시 매기고, 저장할 때 각 형식의 번호 정의(numbering · 문단 머리)로 쓴다
  - 표: 칸을 골라 만들기, 줄 · 칸 넣기/지우기, 셀 합치기/나누기, 표 지우기, Tab으로 칸 이동
  - 그림 넣기, 각주 넣기(Ctrl+N, N), 편집 용지(F7: 용지 · 방향 · 여백), 쪽 나누기(Ctrl+Enter)
  - 하이퍼링크(Ctrl+K): 고른 글자에 주소 달기 · 주소 바꾸기 · 링크 지우기 (HWP · HWPX 필드, DOCX w:hyperlink로 저장)
  - 찾기(Ctrl+F) · 찾아 바꾸기(Ctrl+H): 대소문자 구분 · 온전한 낱말 · 모두 바꾸기
  - 인쇄(Ctrl+P): 화면 배율과 상관없이 쪽마다 문서 용지 크기 그대로
  - 저장(Ctrl+S): HWPX는 HWPX로, HWP는 HWP로, DOCX는 DOCX로. 원본을 보존하며 고친 부분만 새로 쓴다
    (DOCX 표에 줄 · 칸을 넣거나 합쳐도 원래 칸 음영 · 테두리 · 행 속성을 이어받고, 고친 문단의 변경 추적 표시도 남는다)
    (고치지 않은 문단 · 아직 그리지 못하는 기능은 원본 그대로 옮긴다)
  - 고친 뒤 쪽 나눔은 바뀐 문단만 다시 재서 큰 문서도 가볍게
  - 배포용 문서는 보기 전용 (커서 · 찾기만, 저장 안 함)
- 밑줄 모양 · 색과 강조점, 단 구분선은 HWP · HWPX에서도 그린다
- 나머지 포맷은 열기 · 포맷 판별까지

## 서드파티 라이선스

- `test_file/hwp-rs/`: hwp-rs 테스트 파일, Apache License 2.0 (원문: `test_file/hwp-rs/LICENSE`)
- HWP 파서(`src-tauri/src/formats/hwp.rs`)는 한컴 공개 사양을 바탕으로 새로 작성했고, 실제 파일과 사양이 다른 부분은 hwp-rs의 주석을 참고했다 (코드 복사 없음)
