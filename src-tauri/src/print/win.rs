//! Windows: WebView2 의 개발자 도구 명령 Page.printToPDF. 인쇄 창과 같은 엔진이고 쪽마다 CSS 용지 크기를 따른다.

use base64::Engine;
use std::sync::mpsc::Sender;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
use windows::core::w;

pub type Done = Sender<Result<Vec<u8>, String>>;

/// 화면 스레드에서 부른다. 결과는 done 으로 온다.
pub fn start(controller: &ICoreWebView2Controller, done: Done) {
    let finish = done.clone();
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |error: windows::core::Result<()>, json: String| {
        // 큰 문서의 base64 를 푸는 동안 화면이 멈추지 않게 다른 스레드에서
        std::thread::spawn(move || {
            let _ = finish.send(error.map_err(|e| e.to_string()).and_then(|_| decode(&json)));
        });
        Ok(())
    }));
    let call = || unsafe {
        controller.CoreWebView2()?.CallDevToolsProtocolMethod(
            w!("Page.printToPDF"),
            w!(r#"{"printBackground":true,"preferCSSPageSize":true,"displayHeaderFooter":false,"marginTop":0,"marginBottom":0,"marginLeft":0,"marginRight":0}"#),
            &handler,
        )
    };
    if let Err(e) = call() {
        let _ = done.send(Err(format!("PDF를 만들지 못했습니다: {e}")));
    }
}

fn decode(json: &str) -> Result<Vec<u8>, String> {
    #[derive(serde::Deserialize)]
    struct Printed<'a> {
        #[serde(borrow)]
        data: std::borrow::Cow<'a, str>,
    }
    let printed: Printed = serde_json::from_str(json).map_err(|e| format!("PDF를 만들지 못했습니다: {e}"))?;
    base64::engine::general_purpose::STANDARD.decode(printed.data.as_bytes()).map_err(|e| format!("PDF를 만들지 못했습니다: {e}"))
}

#[cfg(test)]
mod tests {
    use super::decode;

    #[test]
    fn reads_the_printed_bytes() {
        assert_eq!(decode(r#"{"data":"JVBERi0=","stream":""}"#).unwrap(), b"%PDF-");
        assert!(decode("{}").is_err());
    }
}
