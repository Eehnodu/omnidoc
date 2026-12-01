use serde::Serialize;
use std::fs::File;
use std::io::Read;
use std::path::Path;

/// 문서 종류. 같은 종류끼리 공통 문서 모델 · 렌더러를 공유한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentKind {
    Text,
    Sheet,
    Slide,
    Pdf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Hwp,
    Hwpx,
    Docx,
    Doc,
    Xlsx,
    Xls,
    Pptx,
    Ppt,
    Pdf,
    Csv,
    Txt,
    Md,
}

/// 파일 앞부분 시그니처로 구분되는 컨테이너 형식.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Container {
    /// OLE 복합 파일 (HWP, DOC, XLS, PPT)
    Cfb,
    /// ZIP (HWPX, DOCX, XLSX, PPTX)
    Zip,
    Pdf,
    /// 시그니처 없는 텍스트 (CSV, TXT, MD)
    Plain,
}

const CFB_MAGIC: &[u8] = &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ZIP_MAGIC: &[u8] = b"PK\x03\x04";
const PDF_MAGIC: &[u8] = b"%PDF-";

impl Format {
    pub fn from_extension(ext: &str) -> Option<Self> {
        Some(match ext.to_ascii_lowercase().as_str() {
            "hwp" => Self::Hwp,
            "hwpx" => Self::Hwpx,
            "docx" => Self::Docx,
            "doc" => Self::Doc,
            // 매크로 사용 통합 문서 · 서식 파일도 같은 SpreadsheetML 패키지
            "xlsx" | "xlsm" | "xltx" | "xltm" => Self::Xlsx,
            "xls" => Self::Xls,
            // 매크로 사용 · 쇼 · 서식 파일도 같은 PresentationML 패키지
            "pptx" | "pptm" | "ppsx" | "ppsm" | "potx" | "potm" => Self::Pptx,
            "ppt" => Self::Ppt,
            "pdf" => Self::Pdf,
            "csv" => Self::Csv,
            "txt" => Self::Txt,
            "md" | "markdown" => Self::Md,
            _ => return None,
        })
    }

    pub fn kind(self) -> DocumentKind {
        match self {
            Self::Hwp | Self::Hwpx | Self::Docx | Self::Doc | Self::Txt | Self::Md => {
                DocumentKind::Text
            }
            Self::Xlsx | Self::Xls | Self::Csv => DocumentKind::Sheet,
            Self::Pptx | Self::Ppt => DocumentKind::Slide,
            Self::Pdf => DocumentKind::Pdf,
        }
    }

    /// 같은 프로그램의 다른 저장 형식 중 실제 내용(container)에 맞는 것
    fn counterpart(self, actual: Container) -> Option<Self> {
        let swapped = match self {
            Self::Hwp => Self::Hwpx,
            Self::Hwpx => Self::Hwp,
            Self::Doc => Self::Docx,
            Self::Docx => Self::Doc,
            Self::Xls => Self::Xlsx,
            Self::Xlsx => Self::Xls,
            Self::Ppt => Self::Pptx,
            Self::Pptx => Self::Ppt,
            _ => return None,
        };
        (swapped.container() == actual).then_some(swapped)
    }

    fn container(self) -> Container {
        match self {
            Self::Hwp | Self::Doc | Self::Xls | Self::Ppt => Container::Cfb,
            Self::Hwpx | Self::Docx | Self::Xlsx | Self::Pptx => Container::Zip,
            Self::Pdf => Container::Pdf,
            Self::Csv | Self::Txt | Self::Md => Container::Plain,
        }
    }
}

fn sniff_container(head: &[u8]) -> Option<Container> {
    if head.starts_with(CFB_MAGIC) {
        Some(Container::Cfb)
    } else if head.starts_with(ZIP_MAGIC) {
        Some(Container::Zip)
    } else if head.starts_with(PDF_MAGIC) {
        Some(Container::Pdf)
    } else {
        None
    }
}

#[derive(Debug, Serialize)]
pub struct DocumentInfo {
    pub path: String,
    pub name: String,
    pub format: Format,
    pub kind: DocumentKind,
    pub size: u64,
}

/// 확장자로 포맷을 정하고, 파일 시그니처가 그 포맷의 컨테이너와 맞는지 확인한다.
pub fn inspect(path: &Path) -> Result<DocumentInfo, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .ok_or("확장자가 없는 파일입니다.")?;
    let format =
        Format::from_extension(ext).ok_or_else(|| format!("지원하지 않는 포맷입니다: .{ext}"))?;

    let mut file = File::open(path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut head = [0u8; 8];
    let read = file.read(&mut head).map_err(|e| e.to_string())?;

    let expected = format.container();
    let format = match (expected, sniff_container(&head[..read])) {
        (Container::Plain, None) => format,
        (Container::Plain, Some(_)) => {
            return Err(format!(".{ext} 파일인데 내용이 텍스트가 아닙니다."));
        }
        (want, Some(got)) if want == got => format,
        // 한글 97 이전 (HWP 3.x) 은 OLE 그릇이 아니라 "HWP Document File V3.00" 으로 시작한다 — 화면 쪽에서 HWPX 로 바꿔 연다
        (Container::Cfb, None) if format == Format::Hwp && head[..read].starts_with(b"HWP Docu") => format,
        // 확장자만 신 · 구 형식이 바뀐 파일(예: 내용은 HWP인데 이름이 .hwpx)은 내용대로 연다
        (_, Some(got)) => format.counterpart(got).ok_or_else(|| format!(".{ext} 파일의 실제 내용이 확장자와 다릅니다."))?,
        _ => return Err(format!(".{ext} 파일의 실제 내용이 확장자와 다릅니다.")),
    };

    Ok(DocumentInfo {
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        format,
        kind: format.kind(),
        size,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_is_case_insensitive() {
        assert_eq!(Format::from_extension("HWPX"), Some(Format::Hwpx));
        assert_eq!(Format::from_extension("markdown"), Some(Format::Md));
        assert_eq!(Format::from_extension("exe"), None);
    }

    #[test]
    fn sniffs_containers() {
        assert_eq!(sniff_container(CFB_MAGIC), Some(Container::Cfb));
        assert_eq!(sniff_container(b"PK\x03\x04rest"), Some(Container::Zip));
        assert_eq!(sniff_container(b"%PDF-1.7"), Some(Container::Pdf));
        assert_eq!(sniff_container(b"hello"), None);
    }

    #[test]
    fn rejects_mismatched_signature() {
        let dir = std::env::temp_dir().join("omnidoc-test");
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("fake.docx");
        std::fs::write(&fake, b"%PDF-1.7 not a docx").unwrap();
        assert!(inspect(&fake).is_err());

        // 이름은 .hwpx인데 내용은 HWP(OLE)면 HWP로 연다
        let swapped = dir.join("mislabeled.hwpx");
        std::fs::write(&swapped, CFB_MAGIC).unwrap();
        assert_eq!(inspect(&swapped).unwrap().format, Format::Hwp);

        let note = dir.join("note.md");
        std::fs::write(&note, b"# title").unwrap();
        let info = inspect(&note).unwrap();
        assert_eq!(info.format, Format::Md);
        assert_eq!(info.kind, DocumentKind::Text);
    }
}
