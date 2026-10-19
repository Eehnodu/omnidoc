mod document;
mod formats;
mod images;
mod model;
mod text;

use std::path::PathBuf;

#[tauri::command]
fn inspect_document(path: PathBuf) -> Result<document::DocumentInfo, String> {
    document::inspect(&path)
}

#[tauri::command]
fn read_text_document(path: PathBuf) -> Result<text::TextContent, String> {
    text::read(&path)
}

/// 큰 문서도 창이 멈추지 않도록 별도 스레드에서 읽는다.
#[tauri::command]
async fn read_hwpx_document(path: PathBuf) -> Result<model::FlowDocument, String> {
    tauri::async_runtime::spawn_blocking(move || formats::hwpx::read(&path).map(with_image_urls))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_hwp_document(path: PathBuf) -> Result<model::FlowDocument, String> {
    tauri::async_runtime::spawn_blocking(move || formats::hwp::read(&path).map(with_image_urls))
        .await
        .map_err(|e| e.to_string())?
}

/// 그림은 JSON에 싣지 않고 omnidoc:// 주소로 따로 내준다 (그림 많은 문서도 빨리 열리게)
fn with_image_urls(mut doc: model::FlowDocument) -> model::FlowDocument {
    images::externalize(&mut doc);
    doc
}

fn serve_image(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let builder = tauri::http::Response::builder().header("Cache-Control", "max-age=31536000, immutable");
    match images::lookup(request.uri().path()) {
        Some((mime, bytes)) => builder.header("Content-Type", mime).body(bytes.to_vec()),
        None => builder.status(404).body(Vec::new()),
    }
    .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("omnidoc", |_ctx, request| serve_image(request))
        .invoke_handler(tauri::generate_handler![
            inspect_document,
            read_text_document,
            read_hwpx_document,
            read_hwp_document
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
