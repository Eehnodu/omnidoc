use encoding_rs::{Encoding, EUC_KR, UTF_16BE, UTF_16LE, UTF_8};
use serde::Serialize;
use std::path::Path;

/// 텍스트 뷰어가 한 번에 여는 최대 크기.
const MAX_TEXT_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct TextContent {
    pub text: String,
    pub encoding: &'static str,
}

/// TXT · MD · CSV 파일을 읽어 문자열로 돌려준다.
/// 한국어 텍스트 파일은 UTF-8 외에 EUC-KR(CP949)로 저장된 경우가 많아서 인코딩을 추정한다.
pub fn read(path: &Path) -> Result<TextContent, String> {
    let size = std::fs::metadata(path)
        .map_err(|e| format!("파일을 열 수 없습니다: {e}"))?
        .len();
    if size > MAX_TEXT_BYTES {
        return Err(format!(
            "텍스트 파일이 너무 큽니다 ({} MB). 최대 {} MB까지 열 수 있습니다.",
            size / 1024 / 1024,
            MAX_TEXT_BYTES / 1024 / 1024
        ));
    }
    let bytes = std::fs::read(path).map_err(|e| format!("파일을 읽을 수 없습니다: {e}"))?;
    let (text, encoding) = decode(&bytes);
    Ok(TextContent { text, encoding })
}

fn decode(bytes: &[u8]) -> (String, &'static str) {
    if let Some((encoding, bom_len)) = Encoding::for_bom(bytes) {
        let (text, _) = encoding.decode_without_bom_handling(&bytes[bom_len..]);
        return (text.into_owned(), label(encoding));
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return (text.to_owned(), label(UTF_8));
    }
    // UTF-8이 아니면 한국어 환경에서 가장 흔한 EUC-KR(CP949 상위 집합)로 해석한다.
    let (text, _) = EUC_KR.decode_without_bom_handling(bytes);
    (text.into_owned(), label(EUC_KR))
}

fn label(encoding: &'static Encoding) -> &'static str {
    if encoding == UTF_8 {
        "UTF-8"
    } else if encoding == EUC_KR {
        "EUC-KR"
    } else if encoding == UTF_16LE {
        "UTF-16LE"
    } else if encoding == UTF_16BE {
        "UTF-16BE"
    } else {
        encoding.name()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf8_with_and_without_bom() {
        assert_eq!(decode("가나다".as_bytes()), ("가나다".into(), "UTF-8"));
        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice("가나다".as_bytes());
        assert_eq!(decode(&with_bom), ("가나다".into(), "UTF-8"));
    }

    #[test]
    fn decodes_euc_kr() {
        let (bytes, _, _) = EUC_KR.encode("이름,나이\n홍길동,30");
        assert_eq!(decode(&bytes), ("이름,나이\n홍길동,30".into(), "EUC-KR"));
    }

    #[test]
    fn reads_sample_files() {
        let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file");

        let csv = read(&samples.join("sample.csv")).unwrap();
        assert_eq!(csv.encoding, "EUC-KR");
        assert!(csv.text.starts_with("월,지역,제품"));

        let md = read(&samples.join("sample.md")).unwrap();
        assert_eq!(md.encoding, "UTF-8");
        assert!(md.text.starts_with("# 주간 회의록"));
    }

    #[test]
    fn decodes_utf16le_with_bom() {
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "한글".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode(&bytes), ("한글".into(), "UTF-16LE"));
    }
}
