mod document;
mod formats;
mod images;
mod model;
mod packages;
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
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
        let mut doc = formats::hwpx::read_from(std::io::Cursor::new(bytes.as_slice()))?;
        // 저장할 때 고치지 않은 부분을 그대로 옮기려고 원본을 들고 있는다
        doc.source = Some(packages::keep(bytes));
        Ok(with_image_urls(doc))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 고친 문서를 HWPX로 저장한다. 원본(처음 연 HWPX)에서 고치지 않은 부분은 그대로 옮긴다.
/// 같은 폴더에 임시 파일로 다 쓴 뒤 바꿔 넣어서, 쓰다가 실패해도 원래 파일이 깨지지 않는다.
#[tauri::command]
async fn save_hwpx_document(doc: model::FlowDocument, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = doc.source.ok_or("이 문서는 아직 HWPX로 저장할 수 없습니다. (HWP 문서 저장은 준비 중)")?;
        let original = packages::get(id).ok_or("원본 문서를 다시 열어 주세요. (열어 둔 지 오래되어 원본을 비웠습니다)")?;
        let bytes = formats::hwpx_write::write(&original, &doc)?;
        let tmp = path.with_extension("hwpx.omnidoc-tmp");
        std::fs::write(&tmp, &bytes).map_err(|e| format!("저장하지 못했습니다: {e}"))?;
        std::fs::rename(&tmp, &path).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            format!("저장하지 못했습니다: {e}")
        })
    })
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
            read_hwp_document,
            save_hwpx_document
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
