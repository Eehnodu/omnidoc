mod document;
mod formats;
mod images;
mod model;
mod packages;
pub mod print;
mod ocr;
mod spell;
mod text;
mod workbook;

use std::path::PathBuf;
use tauri::{Emitter, Manager};

#[tauri::command]
fn inspect_document(path: PathBuf) -> Result<document::DocumentInfo, String> {
    document::inspect(&path)
}

/// 탐색기에서 문서를 열어(연결 프로그램 · 더블클릭) 앱이 켜졌으면 그 문서 경로.
/// 실행 인자 중 처음으로 있는 파일을 쓴다.
#[tauri::command]
fn startup_path() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn read_text_document(path: PathBuf) -> Result<text::TextContent, String> {
    text::read(&path)
}

/// 문서 읽기 · 쓰기를 넉넉한 스택의 스레드에서 한다 (아주 깊이 겹친 XML · 표도 스택이 넘치지 않게)
fn with_big_stack<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    std::thread::Builder::new()
        .stack_size(64 * 1024 * 1024)
        .spawn(f)
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|_| "문서를 처리하다 멈췄습니다.".to_string())?
}

#[tauri::command]
async fn read_docx_document(path: PathBuf) -> Result<model::FlowDocument, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
        let keep = bytes.clone();
        let mut doc = with_big_stack(move || formats::docx::read_from(std::io::Cursor::new(bytes)))?;
        doc.source = Some(packages::keep(keep));
        Ok(with_image_urls(doc))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 고친 문서를 DOCX로 저장한다. 원본(처음 연 DOCX)에서 고치지 않은 부분은 그대로 옮긴다.
#[tauri::command]
async fn save_docx_document(doc: model::FlowDocument, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = doc.source.ok_or("이 문서는 저장할 수 없습니다.")?;
        let original = packages::get(id).ok_or("원본 문서를 다시 열어 주세요. (열어 둔 지 오래되어 원본을 비웠습니다)")?;
        let bytes = with_big_stack(move || formats::docx_write::write(&original, &doc, &images::bytes_of))?;
        write_atomically(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_xlsx_document(path: PathBuf) -> Result<workbook::Workbook, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
        let keep = bytes.clone();
        let mut wb = formats::xlsx::read_from(std::io::Cursor::new(bytes))?;
        wb.source = Some(packages::keep(keep));
        Ok(wb)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 새 통합 문서 (빈 시트 하나). 저장할 때는 이 빈 패키지 위에 쓴다.
#[tauri::command]
fn new_xlsx_document() -> Result<workbook::Workbook, String> {
    let bytes = formats::xlsx_write::blank_xlsx();
    let mut wb = formats::xlsx::read_from(std::io::Cursor::new(bytes.clone()))?;
    wb.source = Some(packages::keep(bytes));
    Ok(wb)
}

/// 고친 통합 문서를 XLSX로 저장한다. 원본에서 고치지 않은 부분은 그대로 옮긴다.
#[tauri::command]
async fn save_xlsx_document(workbook: workbook::Workbook, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = workbook.source.ok_or("이 문서는 저장할 수 없습니다.")?;
        let original = packages::get(id).ok_or("원본 문서를 다시 열어 주세요. (열어 둔 지 오래되어 원본을 비웠습니다)")?;
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("xlsx").to_string();
        let bytes = formats::xlsx_write::write_as(&original, &workbook, &ext)?;
        write_atomically(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 큰 문서도 창이 멈추지 않도록 별도 스레드에서 읽는다.
#[tauri::command]
async fn read_hwpx_document(path: PathBuf) -> Result<model::FlowDocument, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
        let copy = bytes.clone();
        let mut doc = with_big_stack(move || formats::hwpx::read_from(std::io::Cursor::new(copy)))?;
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
        let id = doc.source.ok_or("이 문서는 저장할 수 없습니다.")?;
        let original = packages::get(id).ok_or("원본 문서를 다시 열어 주세요. (열어 둔 지 오래되어 원본을 비웠습니다)")?;
        let bytes = formats::hwpx_write::write(&original, &doc, &images::bytes_of)?;
        write_atomically(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_hwp_document(path: PathBuf) -> Result<model::FlowDocument, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
        let mut doc = formats::hwp::read_from(std::io::Cursor::new(bytes.as_slice()))?;
        // 배포용 문서는 보기 전용이라 원본을 들고 있지 않는다
        if !doc.copy_protected {
            doc.source = Some(packages::keep(bytes));
        }
        Ok(with_image_urls(doc))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 고친 문서를 HWP로 저장한다. 원본(처음 연 HWP)에서 고치지 않은 레코드는 그대로 옮긴다.
#[tauri::command]
async fn save_hwp_document(doc: model::FlowDocument, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = doc.source.ok_or("이 문서는 저장할 수 없습니다. (배포용 문서)")?;
        let original = packages::get(id).ok_or("원본 문서를 다시 열어 주세요. (열어 둔 지 오래되어 원본을 비웠습니다)")?;
        let bytes = formats::hwp_write::write(&original, &doc, &images::bytes_of)?;
        write_atomically(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 같은 폴더에 임시 파일로 다 쓴 뒤 바꿔 넣는다 (쓰다가 실패해도 원래 파일이 깨지지 않게)
fn write_atomically(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".omnidoc-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, bytes).map_err(|e| format!("저장하지 못했습니다: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("저장하지 못했습니다: {e}")
    })
}

/// 화면 밖 인쇄 영역에 그려 둔 쪽들을 PDF 파일로 쓴다 (인쇄 창 없이). width · height 는 첫 용지 크기 (pt)
#[tauri::command]
async fn print_to_pdf(window: tauri::WebviewWindow, path: PathBuf, width: f64, height: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = print::to_pdf(&window, print::Paper { width, height })?;
        write_atomically(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 한글 · Word 문서를 다른 형식의 새 파일로 바꾼다. 돌려주는 값은 옮기지 못했거나 달라진 것의 설명
#[tauri::command]
async fn convert_document(doc: model::FlowDocument, target: formats::convert::Target, path: PathBuf) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, notes) = with_big_stack(move || formats::convert::convert(&doc, target, &images::bytes_of))?;
        write_atomically(&path, &bytes)?;
        Ok(notes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 다 쓴 문서의 원본 · 그림을 보관소에서 내린다 (여러 파일을 바꿀 때 열어 둔 문서의 것이 밀려나지 않게)
#[tauri::command]
fn release_document(source: Option<u64>, image: Option<String>) {
    if let Some(id) = source {
        packages::release(id);
    }
    if let Some(value) = image {
        images::release(&value);
    }
}

/// 이미 있는 파일을 덮지 않을 경로 ("보고서.pdf" 가 있으면 "보고서 (1).pdf")
#[tauri::command]
fn free_path(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (1..).map(|n| path.with_file_name(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap_or(path)
}

/// 폴더 안 문서들 (하위 폴더 · 숨김 파일 · Office 가 열어 둔 동안 만드는 ~$ 파일은 뺀다)
#[tauri::command]
fn list_documents(folder: PathBuf, extensions: Vec<String>) -> Result<Vec<String>, String> {
    let entries = std::fs::read_dir(&folder).map_err(|e| format!("폴더를 열 수 없습니다: {e}"))?;
    let mut out: Vec<String> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter(|p| !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(['~', '.'])))
        .filter(|p| p.extension().is_some_and(|e| extensions.iter().any(|x| e.eq_ignore_ascii_case(x))))
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    out.sort();
    Ok(out)
}

/// 글 파일로 저장한다 (CSV 내보내기 등). bom이면 UTF-8 BOM을 붙인다 (Excel이 한글을 바로 읽게).
#[tauri::command]
fn save_text_file(path: PathBuf, text: String, bom: bool) -> Result<(), String> {
    let mut bytes = if bom { vec![0xEF, 0xBB, 0xBF] } else { Vec::new() };
    bytes.extend_from_slice(text.as_bytes());
    write_atomically(&path, &bytes)
}

/// 문서에 넣을 그림 파일을 읽어 보관한다. 화면은 받은 열쇠로 그림을 그리고, 저장할 때 패키지에 넣는다.
#[derive(serde::Serialize)]
struct LoadedImage {
    /// 그림 열쇠 (문서 images 값으로 쓴다)
    image: String,
    /// 픽셀 크기
    width: u32,
    height: u32,
}

#[tauri::command]
async fn load_image(path: PathBuf) -> Result<LoadedImage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("그림을 열 수 없습니다: {e}"))?;
        let size = imagesize::blob_size(&bytes).map_err(|_| "그림 형식을 알 수 없습니다.".to_string())?;
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        let mime = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "bmp" => "image/bmp",
            "webp" => "image/webp",
            _ => return Err("PNG · JPG · GIF · BMP 그림만 넣을 수 있습니다.".into()),
        };
        Ok(LoadedImage { image: images::add(mime.into(), bytes), width: size.width as u32, height: size.height as u32 })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 맞춤법 검사 (Windows 맞춤법 검사기)
#[tauri::command]
async fn spell_check(texts: Vec<String>) -> Result<spell::SpellResult, String> {
    tauri::async_runtime::spawn_blocking(move || spell::check(&texts)).await.map_err(|e| e.to_string())
}

/// 사용자 사전에 낱말 더하기
#[tauri::command]
async fn spell_add(word: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || spell::add_word(&word)).await.map_err(|e| e.to_string())
}

/// 3D 모델 (GLB) 파일 → data URL (화면 쪽이 그리고, 저장할 때 그대로 넣는다)
#[tauri::command]
async fn load_model3d(path: PathBuf) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("3D 모델을 열 수 없습니다: {e}"))?;
        if bytes.len() < 12 || &bytes[..4] != b"glTF" {
            return Err("GLB (glTF 2.0 바이너리) 3D 모델만 넣을 수 있습니다.".into());
        }
        if bytes.len() > 64 * 1024 * 1024 {
            return Err("64MB 보다 큰 3D 모델은 넣을 수 없습니다.".into());
        }
        use base64::Engine;
        Ok(format!("data:model/gltf-binary;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// PDF 원본 바이트 (화면의 pdf.js 가 그린다). JSON 이 아닌 바이너리로 넘긴다.
#[tauri::command]
async fn read_pdf_bytes(path: PathBuf) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| format!("파일을 열 수 없습니다: {e}")))
        .await
        .map_err(|e| e.to_string())?
}

/// PDF 를 열 때 pdf.js 가 모르는 정보 (암호 · 권한 · 서명 · 글꼴 · 쪽 번호 매기기)
#[tauri::command]
async fn pdf_meta(path: PathBuf, password: String) -> Result<formats::pdf::PdfMeta, String> {
    tauri::async_runtime::spawn_blocking(move || formats::pdf::edit::meta(&path, &password)).await.map_err(|e| e.to_string())?
}

/// 고친 PDF 저장. base 가 없으면 새 문서 (다른 PDF · 그림으로 만들기)
#[tauri::command]
async fn save_pdf_document(base: Option<PathBuf>, password: String, edits: formats::pdf::PdfEdits, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = with_big_stack(move || formats::pdf::edit::save(base.as_deref(), &password, &edits))?;
        write_atomically(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 고친 내용을 적용한 PDF 바이트 (인쇄 · 그림 내보내기를 보이는 그대로 하려고)
#[tauri::command]
async fn pdf_preview_bytes(base: Option<PathBuf>, password: String, edits: formats::pdf::PdfEdits) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || with_big_stack(move || formats::pdf::edit::save(base.as_deref(), &password, &edits)).map(tauri::ipc::Response::new))
        .await
        .map_err(|e| e.to_string())?
}

/// 쪽 그림(PNG, base64)에서 글자 인식
#[tauri::command]
async fn pdf_ocr(image: String, lang: String) -> Result<ocr::OcrResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use base64::Engine;
        let png = base64::engine::general_purpose::STANDARD.decode(image.split(',').next_back().unwrap_or("")).map_err(|e| e.to_string())?;
        ocr::recognize(&png, &lang)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 글자 인식 언어
#[tauri::command]
fn ocr_languages() -> Vec<String> {
    ocr::languages()
}

/// PDF 글자 → Word 문서
#[tauri::command]
async fn pdf_export_docx(pages: Vec<formats::pdf::export::ExportPage>, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = formats::pdf::export::docx(&pages)?;
        write_atomically(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 글자를 넣을 때 고를 수 있는 글꼴
#[tauri::command]
fn pdf_fonts() -> Vec<String> {
    formats::pdf::font::available()
}

/// 바이너리 파일 저장 (쪽 그림 내보내기 등). data 는 base64.
#[tauri::command]
fn save_binary_file(path: PathBuf, data: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.split(',').next_back().unwrap_or("")).map_err(|e| e.to_string())?;
    write_atomically(&path, &bytes)
}

/// 아무 파일이나 base64 로 (첨부 파일 넣기 · 그림 도장)
#[tauri::command]
async fn read_file_base64(path: PathBuf) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use base64::Engine;
        std::fs::read(&path).map(|b| base64::engine::general_purpose::STANDARD.encode(b)).map_err(|e| format!("파일을 열 수 없습니다: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 그림은 JSON에 싣지 않고 omnidoc:// 주소로 따로 내준다 (그림 많은 문서도 빨리 열리게)
fn with_image_urls(mut doc: model::FlowDocument) -> model::FlowDocument {
    images::externalize(&mut doc);
    doc
}

fn serve_image(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let builder = tauri::http::Response::builder().header("Cache-Control", "max-age=31536000, immutable").header("Access-Control-Allow-Origin", "*");
    match images::lookup(request.uri().path()) {
        Some((mime, bytes)) => builder.header("Content-Type", mime).body(bytes.to_vec()),
        None => builder.status(404).body(Vec::new()),
    }
    .unwrap_or_default()
}

/// 앱 설정 (tauri.conf.json). 시험도 같은 것을 쓴다 — 매크로를 두 번 펼치면 macOS 에서 Info.plist 가 두 번 실린다
pub fn context() -> tauri::Context {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 앱이 이미 켜져 있을 때 탐색기에서 문서를 열면 새 창을 띄우지 않고 켜진 창에서 연다
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(path) = args.iter().skip(1).map(PathBuf::from).find(|p| p.is_file()) {
                let _ = app.emit("open-path", path.to_string_lossy().into_owned());
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // 앱 안 업데이트: GitHub 릴리스의 latest.json 을 보고 서명을 확인해 설치한 뒤 다시 켠다
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            let _ = app;
            Ok(())
        })
        .register_uri_scheme_protocol("omnidoc", |_ctx, request| serve_image(request))
        .invoke_handler(tauri::generate_handler![
            inspect_document,
            startup_path,
            read_text_document,
            read_hwpx_document,
            read_docx_document,
            save_docx_document,
            read_hwp_document,
            save_hwpx_document,
            save_hwp_document,
            read_xlsx_document,
            new_xlsx_document,
            save_xlsx_document,
            save_text_file,
            print_to_pdf,
            convert_document,
            release_document,
            free_path,
            list_documents,
            load_image,
            load_model3d,
            spell_check,
            spell_add,
            read_pdf_bytes,
            pdf_ocr,
            pdf_export_docx,
            ocr_languages,
            pdf_preview_bytes,
            pdf_meta,
            save_pdf_document,
            pdf_fonts,
            save_binary_file,
            read_file_base64
        ])
        .run(context())
        .expect("error while running tauri application");
}
