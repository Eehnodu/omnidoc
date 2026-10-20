//! 열어 둔 문서의 원본 파일(바이트) 보관소.
//!
//! 저장할 때 고치지 않은 부분은 원본 XML을 그대로 옮기므로, 문서를 연 순간의 원본을 들고 있어야 한다.
//! (저장한 파일로 원본을 덮어써도 모델의 원본 위치(Src)는 처음 연 원본 기준이라 그대로 맞는다)

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

/// 원본을 들고 있을 최근 문서 수
const KEEP: usize = 6;

#[derive(Default)]
struct Store {
    next: u64,
    files: HashMap<u64, Arc<Vec<u8>>>,
    order: VecDeque<u64>,
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(Default::default)
}

/// 원본을 맡기고 번호를 받는다
pub fn keep(bytes: Vec<u8>) -> u64 {
    let mut s = store().lock().unwrap_or_else(|e| e.into_inner());
    s.next += 1;
    let id = s.next;
    s.files.insert(id, Arc::new(bytes));
    s.order.push_back(id);
    while s.order.len() > KEEP {
        if let Some(old) = s.order.pop_front() {
            s.files.remove(&old);
        }
    }
    id
}

pub fn get(id: u64) -> Option<Arc<Vec<u8>>> {
    store().lock().unwrap_or_else(|e| e.into_inner()).files.get(&id).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_recent_files_only() {
        let first = keep(vec![1]);
        assert_eq!(get(first).as_deref(), Some(&vec![1]));
        for i in 0..KEEP {
            keep(vec![i as u8]);
        }
        assert!(get(first).is_none(), "오래된 원본은 지운다");
    }
}
