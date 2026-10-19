//! 구 MS Office 포맷 (DOC · XLS · PPT).
//!
//! 직접 구현하지 않고 LibreOffice(soffice --headless --convert-to)를 sidecar로 호출해
//! 열 때는 DOCX · XLSX · PPTX로, 저장할 때는 다시 원래 포맷으로 변환한다.
