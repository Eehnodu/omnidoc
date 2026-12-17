//! 열어 둔 문서의 원본 파일(바이트) 보관소.
//!
//! 저장할 때 고치지 않은 부분은 원본 XML을 그대로 옮기므로, 문서를 연 순간의 원본을 들고 있어야 한다.
//! (저장한 파일로 원본을 덮어써도 모델의 원본 위치(Src)는 처음 연 원본 기준이라 그대로 맞는다)

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

/// 원본을 들고 있을 최근 문서 수
const KEEP: usize = 6;

/// 전역 보관소의 한도. 시험은 여러 개가 한 보관소를 함께 쓰므로 서로의 원본을 밀어내지 않게 한다
#[cfg(not(test))]
const LIMIT: usize = KEEP;
#[cfg(test)]
const LIMIT: usize = usize::MAX;

#[derive(Default)]
struct Store {
    next: u64,
    files: HashMap<u64, Arc<Vec<u8>>>,
    order: VecDeque<u64>,
}

impl Store {
    fn keep(&mut self, bytes: Vec<u8>, limit: usize) -> u64 {
        self.next += 1;
        let id = self.next;
        self.files.insert(id, Arc::new(bytes));
        self.order.push_back(id);
        while self.order.len() > limit {
            if let Some(old) = self.order.pop_front() {
                self.files.remove(&old);
            }
        }
        id
    }

    fn release(&mut self, id: u64) {
        self.files.remove(&id);
        self.order.retain(|x| *x != id);
    }
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(Default::default)
}

/// 원본을 맡기고 번호를 받는다
pub fn keep(bytes: Vec<u8>) -> u64 {
    store().lock().unwrap_or_else(|e| e.into_inner()).keep(bytes, LIMIT)
}

pub fn get(id: u64) -> Option<Arc<Vec<u8>>> {
    store().lock().unwrap_or_else(|e| e.into_inner()).files.get(&id).cloned()
}

/// 다 쓴 원본을 바로 내린다 (여러 파일을 바꿀 때 열어 둔 문서의 원본이 밀려나지 않게)
pub fn release(id: u64) {
    store().lock().unwrap_or_else(|e| e.into_inner()).release(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_recent_files_only() {
        // 여러 파일을 바꾸는 동안 (읽고 바로 내린다) 열어 둔 문서의 원본은 남아 있어야 한다
        let mut s = Store::default();
        let first = s.keep(vec![1], KEEP);
        for _ in 0..KEEP * 3 {
            let id = s.keep(vec![9], KEEP);
            s.release(id);
        }
        assert_eq!(s.files.get(&first).map(|b| b.as_slice()), Some(&[1u8][..]));
        for i in 0..KEEP {
            s.keep(vec![i as u8], KEEP);
        }
        assert!(!s.files.contains_key(&first), "오래된 원본은 지운다");
    }
}
