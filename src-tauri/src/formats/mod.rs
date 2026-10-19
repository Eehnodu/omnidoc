//! 포맷별 파서 · 저장기.
//!
//! 각 포맷은 파일 → 공통 문서 모델(읽기), 공통 문서 모델 → 파일(쓰기)을 담당한다.
//! DOCX · XLSX · PPTX · PDF · CSV · TXT · MD는 프런트엔드 JS 라이브러리로 처리하고,
//! Rust 쪽은 직접 구현이 필요한 한글 포맷과 LibreOffice 연동을 맡는다.

pub mod hwp;
pub mod hwpx;
pub mod legacy;
