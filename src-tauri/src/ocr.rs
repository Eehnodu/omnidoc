//! 글자 인식 (Windows OCR): 쪽 그림(PNG) → 낱말과 위치

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct OcrWord {
    pub text: String,
    /// 그림 픽셀 좌표 (왼쪽 위 원점): x, y, 너비, 높이
    pub rect: [f64; 4],
}

#[derive(Debug, Serialize)]
pub struct OcrLine {
    pub text: String,
    pub words: Vec<OcrWord>,
}

#[derive(Debug, Serialize)]
pub struct OcrResult {
    pub lines: Vec<OcrLine>,
    /// 글자 줄 기울기 (도)
    pub angle: f64,
    pub language: String,
}

/// 쓸 수 있는 인식 언어 (ko · en-US …)
#[cfg(windows)]
pub fn languages() -> Vec<String> {
    use windows::Media::Ocr::OcrEngine;
    OcrEngine::AvailableRecognizerLanguages().map(|v| v.into_iter().filter_map(|l| l.LanguageTag().ok()).map(|t| t.to_string()).collect()).unwrap_or_default()
}

#[cfg(windows)]
pub fn recognize(png: &[u8], lang: &str) -> Result<OcrResult, String> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::BitmapDecoder;
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
    let err = |e: windows::core::Error| format!("글자 인식을 하지 못했습니다: {}", e.message());
    let stream = InMemoryRandomAccessStream::new().map_err(err)?;
    let writer = DataWriter::CreateDataWriter(&stream).map_err(err)?;
    writer.WriteBytes(png).map_err(err)?;
    writer.StoreAsync().map_err(err)?.join().map_err(err)?;
    writer.FlushAsync().map_err(err)?.join().map_err(err)?;
    writer.DetachStream().map_err(err)?;
    stream.Seek(0).map_err(err)?;
    let decoder = BitmapDecoder::CreateAsync(&stream).map_err(err)?.join().map_err(err)?;
    let bitmap = decoder.GetSoftwareBitmapAsync().map_err(err)?.join().map_err(err)?;
    let engine = if lang.is_empty() {
        OcrEngine::TryCreateFromUserProfileLanguages().map_err(err)?
    } else {
        let l = Language::CreateLanguage(&HSTRING::from(lang)).map_err(err)?;
        OcrEngine::TryCreateFromLanguage(&l).map_err(|_| format!("'{lang}' 글자 인식 언어가 설치되어 있지 않습니다."))?
    };
    let result = engine.RecognizeAsync(&bitmap).map_err(err)?.join().map_err(err)?;
    let angle = result.TextAngle().ok().and_then(|a| a.Value().ok()).unwrap_or(0.0);
    let mut lines = Vec::new();
    for line in result.Lines().map_err(err)? {
        let mut words = Vec::new();
        for w in line.Words().map_err(err)? {
            let r = w.BoundingRect().map_err(err)?;
            words.push(OcrWord { text: w.Text().map_err(err)?.to_string(), rect: [r.X as f64, r.Y as f64, r.Width as f64, r.Height as f64] });
        }
        lines.push(OcrLine { text: line.Text().map_err(err)?.to_string(), words });
    }
    let language = engine.RecognizerLanguage().and_then(|l| l.LanguageTag()).map(|t| t.to_string()).unwrap_or_default();
    Ok(OcrResult { lines, angle, language })
}

#[cfg(not(windows))]
pub fn languages() -> Vec<String> {
    Vec::new()
}

#[cfg(not(windows))]
pub fn recognize(_png: &[u8], _lang: &str) -> Result<OcrResult, String> {
    Err("글자 인식은 Windows 에서만 됩니다.".into())
}

#[cfg(all(test, windows))]
mod tests {
    /// OMNIDOC_OCR_PNG=... cargo test ocr_png -- --ignored --nocapture
    #[test]
    #[ignore]
    fn ocr_png() {
        let png = std::fs::read(std::env::var("OMNIDOC_OCR_PNG").unwrap()).unwrap();
        println!("{:?}", super::languages());
        let r = super::recognize(&png, "ko").unwrap();
        for l in r.lines.iter().take(8) {
            println!("{} {:?}", l.text, l.words.first().map(|w| w.rect));
        }
        assert!(!r.lines.is_empty());
    }
}
