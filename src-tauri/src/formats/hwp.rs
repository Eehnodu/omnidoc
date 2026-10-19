//! HWP 5.0 (바이너리) 읽기 · 쓰기.
//!
//! - 컨테이너: OLE 복합 파일 (FileHeader, DocInfo, BodyText/SectionN, BinData ...)
//! - 스트림 대부분은 raw deflate 압축, 배포용 문서는 추가로 암호화
//! - 본문은 레코드(tag id · level · size 헤더 + 데이터)의 연속
//! - 사양: 한컴 공개 "한글 문서 파일 형식 5.0"
