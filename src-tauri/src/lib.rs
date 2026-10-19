mod document;
mod formats;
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
    tauri::async_runtime::spawn_blocking(move || formats::hwpx::read(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_hwp_document(path: PathBuf) -> Result<model::FlowDocument, String> {
    tauri::async_runtime::spawn_blocking(move || formats::hwp::read(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            inspect_document,
            read_text_document,
            read_hwpx_document,
            read_hwp_document
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
