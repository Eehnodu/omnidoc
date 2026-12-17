//! 진짜 창(WebView2 · WKWebView)을 띄워 인쇄 영역을 PDF 로 써 본다.
//! 앱의 인쇄 스타일(src/styles/print.css)을 그대로 쓰므로, 나머지 화면이 함께 찍히거나 빈 종이가 나오면 실패한다.

use omnidoc_lib::print::{Paper, to_pdf_within};
use tauri::{WebviewUrl, WebviewWindowBuilder};

const CSS: &str = include_str!("../../src/styles/print.css");

fn page() -> String {
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><style>{CSS}</style></head>
<body><div id="root" style="height:5000px;background:#f00">화면</div>
<div class="print-root"><style>@page {{ size: 210mm 297mm; margin: 0 }} @page a {{ size: 210mm 297mm; margin: 0 }}</style>
<div class="print-page" style="page:a;width:210mm;height:296.5mm;background:#def"><h1>첫째 쪽</h1><p style="position:absolute;right:0;bottom:0;margin:0">끝</p></div>
<div class="print-page" style="page:a;width:210mm;height:296.5mm"><h1>둘째 쪽</h1></div>
</div></body></html>"#
    )
}

/// PDF 에 적힌 쪽 수: "/Type /Page" (뒤에 s 가 붙지 않은 것)
fn pages(pdf: &[u8]) -> usize {
    let text: String = pdf.iter().map(|b| *b as char).filter(|c| !c.is_whitespace()).collect();
    text.match_indices("/Type/Page").filter(|(i, m)| !text[i + m.len()..].starts_with('s')).count()
}

fn main() {
    // 창을 만드는 데서 멈춰도 끝나게 한다
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(300));
        eprintln!("실패: 5분 안에 끝나지 않았습니다");
        std::process::exit(2);
    });
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("printtest", |_, _| tauri::http::Response::builder().header("Content-Type", "text/html; charset=utf-8").body(page().into_bytes()).unwrap())
        .build(omnidoc_lib::context())
        .expect("앱을 만들지 못했습니다");

    let address = if cfg!(windows) { "http://printtest.localhost/" } else { "printtest://localhost/" };
    let (loaded, ready) = std::sync::mpsc::channel();
    let window = WebviewWindowBuilder::new(&app, "print-test", WebviewUrl::CustomProtocol(address.parse().unwrap()))
        .on_page_load(move |_, e| {
            if matches!(e.event(), tauri::webview::PageLoadEvent::Finished) {
                let _ = loaded.send(());
            }
        })
        .build()
        .expect("창을 만들지 못했습니다");

    std::thread::spawn(move || {
        let run = || -> Result<(), String> {
            ready.recv_timeout(std::time::Duration::from_secs(60)).map_err(|_| "쪽을 열지 못했습니다".to_string())?;
            std::thread::sleep(std::time::Duration::from_millis(500));
            let pdf = to_pdf_within(&window, Paper { width: 595.276, height: 841.89 }, std::time::Duration::from_secs(90))?;
            let out = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("print_pdf.pdf");
            std::fs::write(&out, &pdf).map_err(|e| e.to_string())?;
            println!("{} 바이트, {}쪽 → {}", pdf.len(), pages(&pdf), out.display());
            if pages(&pdf) != 2 {
                return Err(format!("2쪽이어야 하는데 {}쪽", pages(&pdf)));
            }
            Ok(())
        };
        // 창을 닫는 순서에 기대지 않고 바로 끝낸다
        match run() {
            Ok(()) => std::process::exit(0),
            Err(e) => {
                eprintln!("실패: {e}");
                std::process::exit(1)
            }
        }
    });
    app.run(|_, _| {});
}
