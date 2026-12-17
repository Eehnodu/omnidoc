//! macOS: WKWebView 의 인쇄 작업을 인쇄 창 없이 "파일로 저장"으로 돌린다 (macOS 11 이상).

use super::Paper;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{msg_send, sel};
use objc2_app_kit::{NSPrintInfo, NSPrintJobSavingURL, NSPrintSaveJob};
use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSSize, NSString, NSURL};
use objc2_web_kit::WKWebView;
use std::ffi::c_void;
use std::path::Path;

/// 화면 스레드에서 부른다. 쓰기는 이 함수가 돌아온 뒤에 이어지므로 파일이 다 써지기를 따로 기다려야 한다.
pub fn start(webview: *mut c_void, path: &Path, paper: Paper) -> Result<(), String> {
    // Safety: tauri 가 화면 스레드에서 넘겨준 살아 있는 WKWebView 다
    unsafe {
        let view: &WKWebView = webview.cast::<WKWebView>().as_ref().ok_or("창을 찾지 못했습니다.")?;
        if !view.respondsToSelector(sel!(printOperationWithPrintInfo:)) {
            return Err("이 macOS 판에서는 PDF로 바로 저장할 수 없습니다.".into());
        }
        let window = view.window().ok_or("창을 찾지 못했습니다.")?;
        let path = NSString::from_str(path.to_str().ok_or("임시 폴더 경로를 쓸 수 없습니다.")?);
        let url = NSURL::fileURLWithPath(&path);

        let info = NSPrintInfo::new();
        info.setPaperSize(NSSize::new(paper.width, paper.height));
        info.setTopMargin(0.0);
        info.setRightMargin(0.0);
        info.setBottomMargin(0.0);
        info.setLeftMargin(0.0);
        info.setHorizontallyCentered(false);
        info.setVerticallyCentered(false);
        info.setJobDisposition(NSPrintSaveJob);
        let dictionary: Retained<AnyObject> = msg_send![&info, dictionary];
        let _: () = msg_send![&dictionary, setObject: &*url, forKey: NSPrintJobSavingURL];

        let operation = view.printOperationWithPrintInfo(&info);
        operation.setShowsPrintPanel(false);
        operation.setShowsProgressPanel(false);
        // 크기가 0 인 채로 두면 빈 쪽이 나온다
        if let Some(page) = operation.view() {
            page.setFrame(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(paper.width, paper.height)));
        }
        // runOperation() 은 WKWebView 의 응답을 기다리다 멈추므로 창에 붙여 돌린다
        operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(&window, None, None, std::ptr::null_mut());
    }
    Ok(())
}
