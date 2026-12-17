//! 문서 속 그림을 IPC로 보내지 않고 앱 안 주소(omnidoc://)로 내준다.
//!
//! 파서는 그림을 data: URL로 넣어 두는데, 그림이 많은 문서는 수십 MB의 JSON이 되어
//! 여는 데 오래 걸린다. 그래서 문서를 넘기기 전에 그림 바이트를 여기 보관하고
//! 문서에는 열쇠("omnidoc-image:번호/이름")만 남긴다. 화면은 그 열쇠를 omnidoc:// 주소로 바꿔 읽는다.

use base64::Engine;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

use crate::model::FlowDocument;

/// 문서 열쇠 앞에 붙는 표시. 화면은 이것으로 data: URL과 구분한다.
pub const KEY_PREFIX: &str = "omnidoc-image:";
/// 그림을 보관해 둘 최근 문서 수 (이보다 오래된 문서의 그림은 지운다)
const KEEP_DOCUMENTS: usize = 4;

struct Image {
    mime: String,
    bytes: Arc<Vec<u8>>,
}

#[derive(Default)]
struct Store {
    next: u64,
    images: HashMap<String, Image>,
    /// 문서 번호 순서 (오래된 것부터)
    documents: VecDeque<u64>,
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(Default::default)
}

/// data: URL 그림을 보관소로 옮기고 문서에는 열쇠만 남긴다.
pub fn externalize(doc: &mut FlowDocument) {
    if doc.images.is_empty() {
        return;
    }
    let mut store = store().lock().unwrap_or_else(|e| e.into_inner());
    let id = store.next;
    store.next += 1;
    store.documents.push_back(id);
    while store.documents.len() > KEEP_DOCUMENTS {
        let old = store.documents.pop_front().unwrap_or_default();
        let prefix = format!("{old}/");
        store.images.retain(|key, _| !key.starts_with(&prefix));
    }

    for (name, value) in doc.images.iter_mut() {
        let Some((mime, bytes)) = decode_data_url(value) else { continue };
        let key = format!("{id}/{}", encode_name(name));
        store.images.insert(key.clone(), Image { mime, bytes: Arc::new(bytes) });
        *value = format!("{KEY_PREFIX}{key}");
    }
}

/// 편집으로 넣은 그림을 보관하고 열쇠를 돌려준다 (문서를 닫아도 지우지 않는 "new" 칸에 둔다)
pub fn add(mime: String, bytes: Vec<u8>) -> String {
    let mut store = store().lock().unwrap_or_else(|e| e.into_inner());
    store.next += 1;
    let key = format!("new/{}", store.next);
    store.images.insert(key.clone(), Image { mime, bytes: Arc::new(bytes) });
    format!("{KEY_PREFIX}{key}")
}

/// 다 쓴 문서의 그림을 모두 내린다. value 는 그 문서의 그림 값 아무거나 하나
pub fn release(value: &str) {
    let Some((id, _)) = value.strip_prefix(KEY_PREFIX).and_then(|k| k.split_once('/')) else { return };
    let Ok(number) = id.parse::<u64>() else { return };
    let mut store = store().lock().unwrap_or_else(|e| e.into_inner());
    store.documents.retain(|d| *d != number);
    let prefix = format!("{id}/");
    store.images.retain(|key, _| !key.starts_with(&prefix));
}

/// 문서의 그림 값(열쇠 또는 data: URL)에서 바이트 꺼내기 (저장할 때 새 그림을 패키지에 넣는다)
pub fn bytes_of(value: &str) -> Option<(String, Vec<u8>)> {
    if let Some(key) = value.strip_prefix(KEY_PREFIX) {
        return lookup(key).map(|(mime, bytes)| (mime, bytes.to_vec()));
    }
    decode_data_url(value)
}

/// omnidoc:// 요청 경로("/번호/이름", 이름은 %XX로 바꾼 그대로)에 맞는 그림
pub fn lookup(path: &str) -> Option<(String, Arc<Vec<u8>>)> {
    let key = path.trim_start_matches('/');
    let store = store().lock().unwrap_or_else(|e| e.into_inner());
    store.images.get(key).map(|img| (img.mime.clone(), img.bytes.clone()))
}

fn decode_data_url(url: &str) -> Option<(String, Vec<u8>)> {
    let rest = url.strip_prefix("data:")?;
    let (meta, data) = rest.split_once(',')?;
    let mime = meta.strip_suffix(";base64")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).ok()?;
    Some((mime.to_string(), bytes))
}

/// 주소에 그대로 넣을 수 있게 영문 · 숫자 · -_. 외 글자는 %XX로 바꾼다
fn encode_name(name: &str) -> String {
    name.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_images_out_and_serves_them() {
        let mut doc = FlowDocument::default();
        doc.images.insert("그림 1".into(), "data:image/png;base64,AAEC".into());
        doc.images.insert("bad".into(), "not a data url".into());
        externalize(&mut doc);

        let key = doc.images["그림 1"].strip_prefix(KEY_PREFIX).expect("열쇠로 바뀜").to_string();
        assert_eq!(doc.images["bad"], "not a data url", "data: URL이 아니면 그대로");
        // 열쇠는 주소에 그대로 쓰는 글자뿐이라, 요청 경로와 바로 맞춰 본다
        assert!(key.is_ascii());
        let (mime, bytes) = lookup(&format!("/{key}")).expect("보관됨");
        assert_eq!(mime, "image/png");
        assert_eq!(bytes.as_slice(), &[0, 1, 2]);

        // 여러 파일을 바꾸는 동안 (읽고 바로 내린다) 열어 둔 문서의 그림은 남아 있어야 한다
        for _ in 0..KEEP_DOCUMENTS * 2 {
            let mut other = FlowDocument::default();
            other.images.insert("a".into(), "data:image/png;base64,AAEC".into());
            externalize(&mut other);
            let value = other.images["a"].clone();
            release(&value);
            assert!(bytes_of(&value).is_none(), "내린 그림은 없다");
        }
        assert!(lookup(&key).is_some(), "열어 둔 문서의 그림은 그대로");
    }
}
