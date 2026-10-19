mod document;
mod formats;

use std::path::PathBuf;

#[tauri::command]
fn inspect_document(path: PathBuf) -> Result<document::DocumentInfo, String> {
    document::inspect(&path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![inspect_document])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
