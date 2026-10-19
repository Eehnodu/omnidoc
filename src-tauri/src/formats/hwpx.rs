//! HWPX (OWPML, KS X 6101) 읽기 · 쓰기.
//!
//! - 컨테이너: ZIP (mimetype, version.xml, Contents/header.xml, Contents/sectionN.xml, BinData/ ...)
//! - 본문 구조는 HWP 5.0 레코드와 거의 1:1로 대응하므로 공통 모델을 HWP와 공유한다.
