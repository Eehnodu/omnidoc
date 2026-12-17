//! 화면에 그려 둔 인쇄 영역(.print-root)을 인쇄 창 없이 PDF 파일로 쓴다.
//!
//! 브라우저 엔진의 인쇄를 그대로 쓰므로 글자는 글자로(찾기 · 복사가 된다), 선과 도형은 벡터로 남는다.
//! Windows 는 WebView2 의 Page.printToPDF, macOS 는 WKWebView 의 인쇄 작업을 "파일로 저장"으로 돌린다.

use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod win;

/// 쪽이 수백 장인 문서도 끝날 만큼 넉넉히 기다린다
const TIMEOUT: Duration = Duration::from_secs(600);

/// 파일이 생기기 시작할 때까지 기다리는 시간
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// 용지 크기 (pt). Windows 는 쪽마다 CSS @page 를 따르므로 쓰지 않는다.
#[derive(Debug, Clone, Copy)]
pub struct Paper {
    pub width: f64,
    pub height: f64,
}

/// 지금 창의 인쇄 영역을 PDF 바이트로. 끝날 때까지 막으므로 화면 스레드에서 부르면 안 된다.
pub fn to_pdf<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, paper: Paper) -> Result<Vec<u8>, String> {
    to_pdf_within(window, paper, TIMEOUT)
}

/// to_pdf 와 같되 기다릴 시간을 정한다
pub fn to_pdf_within<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, paper: Paper, timeout: Duration) -> Result<Vec<u8>, String> {
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    #[cfg(windows)]
    {
        let _ = paper;
        window.with_webview(move |w| win::start(&w.controller(), tx)).map_err(|e| e.to_string())?;
        rx.recv_timeout(timeout).map_err(|_| "PDF를 만들다 멈췄습니다.".to_string())?
    }
    #[cfg(target_os = "macos")]
    {
        // WKWebView 는 파일로만 쓰고 끝났다고 알려 주지 않는다 — 임시 파일이 다 써지기를 기다린다
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
        let tmp = std::env::temp_dir().join(format!("omnidoc-print-{}-{stamp}.pdf", std::process::id()));
        let target = tmp.clone();
        window
            .with_webview(move |w| {
                let _ = tx.send(mac::start(w.inner(), &target, paper).map(|_| Vec::new()));
            })
            .map_err(|e| e.to_string())?;
        let result = rx
            .recv_timeout(timeout)
            .map_err(|_| "PDF를 만들다 멈췄습니다.".to_string())?
            .and_then(|_| wait_for_pdf(&tmp, timeout));
        let _ = std::fs::remove_file(&tmp);
        result
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (window, paper, tx, rx, timeout);
        Err("이 운영체제에서는 PDF로 바로 저장할 수 없습니다. 인쇄 창에서 PDF를 고르세요.".into())
    }
}

/// 파일이 생기고, 크기가 더 늘지 않고, PDF 끝 표시까지 있으면 다 써진 것이다
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn wait_for_pdf(path: &Path, timeout: Duration) -> Result<Vec<u8>, String> {
    let begin = std::time::Instant::now();
    let mut last = 0;
    while begin.elapsed() < timeout {
        std::thread::sleep(Duration::from_millis(100));
        let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        // 인쇄 작업이 시작도 못 했으면 끝까지 기다리지 않는다
        if size == 0 && begin.elapsed() > START_TIMEOUT {
            return Err("PDF를 만들지 못했습니다.".into());
        }
        if size > 0 && size == last {
            let bytes = std::fs::read(path).map_err(|e| format!("PDF를 만들지 못했습니다: {e}"))?;
            if is_complete_pdf(&bytes) {
                return Ok(bytes);
            }
        }
        last = size;
    }
    Err("PDF를 만들다 멈췄습니다.".into())
}

/// 머리와 끝 표시가 있는 온전한 PDF 인가
fn is_complete_pdf(bytes: &[u8]) -> bool {
    let tail = &bytes[bytes.len().saturating_sub(64)..];
    bytes.starts_with(b"%PDF-") && tail.windows(5).any(|w| w == b"%%EOF")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_until_the_pdf_is_complete() {
        let path = std::env::temp_dir().join(format!("omnidoc-wait-{}.pdf", std::process::id()));
        std::fs::write(&path, b"%PDF-1.7\nhalf").unwrap();
        assert!(wait_for_pdf(&path, Duration::from_millis(450)).is_err(), "끝 표시가 없으면 아직 쓰는 중");
        std::fs::write(&path, b"%PDF-1.7\nall\n%%EOF\n").unwrap();
        assert!(wait_for_pdf(&path, Duration::from_secs(5)).unwrap().ends_with(b"%%EOF\n"));
        let _ = std::fs::remove_file(&path);
    }
}
