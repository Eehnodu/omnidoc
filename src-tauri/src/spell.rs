//! 맞춤법 검사: Windows 맞춤법 검사기 (ISpellChecker, Windows 8 이상) 를 COM 으로 직접 부른다.
//! 언어 팩에 맞춤법 사전이 있는 언어만 된다 (한국어가 없으면 영어만).

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellIssue {
    /// 글 안 위치 (UTF-16 단위가 아니라 글자 단위)
    pub start: usize,
    pub len: usize,
    pub word: String,
    pub suggestions: Vec<String>,
    /// 1 제안 보기 · 2 바꾸기 · 3 지우기
    pub action: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellResult {
    /// 쓴 언어들 (ko-KR · en-US)
    pub languages: Vec<String>,
    /// 글마다 틀린 곳
    pub issues: Vec<Vec<SpellIssue>>,
}

#[cfg(windows)]
mod win {
    use super::SpellIssue;
    use std::ffi::c_void;

    type Hresult = i32;
    type Ptr = *mut c_void;

    #[repr(C)]
    pub struct Guid(u32, u16, u16, [u8; 8]);

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: Ptr, coinit: u32) -> Hresult;
        fn CoCreateInstance(clsid: *const Guid, outer: Ptr, ctx: u32, iid: *const Guid, out: *mut Ptr) -> Hresult;
        fn CoTaskMemFree(p: Ptr);
    }

    const CLSID_FACTORY: Guid = Guid(0x7AB36653, 0x1796, 0x484B, [0xBD, 0xFA, 0xE7, 0x4F, 0x1D, 0xB7, 0xC1, 0xDC]);
    const IID_FACTORY: Guid = Guid(0x8E018A9D, 0x2415, 0x4677, [0xBF, 0x08, 0x79, 0x4E, 0xA6, 0x1F, 0x94, 0xBB]);

    #[repr(C)]
    struct Unknown {
        query: usize,
        add_ref: usize,
        release: unsafe extern "system" fn(Ptr) -> u32,
    }
    #[repr(C)]
    struct FactoryVtbl {
        base: Unknown,
        supported_languages: usize,
        is_supported: unsafe extern "system" fn(Ptr, *const u16, *mut i32) -> Hresult,
        create: unsafe extern "system" fn(Ptr, *const u16, *mut Ptr) -> Hresult,
    }
    #[repr(C)]
    struct CheckerVtbl {
        base: Unknown,
        language_tag: usize,
        check: unsafe extern "system" fn(Ptr, *const u16, *mut Ptr) -> Hresult,
        suggest: unsafe extern "system" fn(Ptr, *const u16, *mut Ptr) -> Hresult,
        add: unsafe extern "system" fn(Ptr, *const u16) -> Hresult,
        ignore: unsafe extern "system" fn(Ptr, *const u16) -> Hresult,
    }
    #[repr(C)]
    struct EnumErrorVtbl {
        base: Unknown,
        next: unsafe extern "system" fn(Ptr, *mut Ptr) -> Hresult,
    }
    #[repr(C)]
    struct ErrorVtbl {
        base: Unknown,
        start: unsafe extern "system" fn(Ptr, *mut u32) -> Hresult,
        length: unsafe extern "system" fn(Ptr, *mut u32) -> Hresult,
        action: unsafe extern "system" fn(Ptr, *mut i32) -> Hresult,
        replacement: unsafe extern "system" fn(Ptr, *mut *mut u16) -> Hresult,
    }
    #[repr(C)]
    struct EnumStringVtbl {
        base: Unknown,
        next: unsafe extern "system" fn(Ptr, u32, *mut *mut u16, *mut u32) -> Hresult,
    }

    unsafe fn vt<T>(p: Ptr) -> &'static T {
        unsafe { &**(p as *const *const T) }
    }
    unsafe fn release(p: Ptr) {
        if !p.is_null() {
            unsafe { (vt::<Unknown>(p).release)(p) };
        }
    }
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    unsafe fn take_string(p: *mut u16) -> String {
        if p.is_null() {
            return String::new();
        }
        unsafe {
            let mut n = 0;
            while *p.add(n) != 0 {
                n += 1;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, n));
            CoTaskMemFree(p as Ptr);
            s
        }
    }

    pub struct Checker {
        ptr: Ptr,
        pub lang: String,
    }

    impl Drop for Checker {
        fn drop(&mut self) {
            unsafe { release(self.ptr) }
        }
    }

    /// 지원하는 언어의 검사기들 (원하는 차례대로)
    pub fn checkers(langs: &[&str]) -> Vec<Checker> {
        let mut out = Vec::new();
        unsafe {
            // 이미 다른 방식으로 초기화된 스레드면 그대로 쓴다
            let _ = CoInitializeEx(std::ptr::null_mut(), 0);
            let mut factory: Ptr = std::ptr::null_mut();
            let hr = CoCreateInstance(&CLSID_FACTORY, std::ptr::null_mut(), 0x17, &IID_FACTORY, &mut factory);
            if hr < 0 || factory.is_null() {
                return out;
            }
            let f = vt::<FactoryVtbl>(factory);
            for lang in langs {
                let w = wide(lang);
                let mut ok = 0i32;
                let hr = (f.is_supported)(factory, w.as_ptr(), &mut ok);
                if hr < 0 || ok == 0 {
                    continue;
                }
                let mut c: Ptr = std::ptr::null_mut();
                if (f.create)(factory, w.as_ptr(), &mut c) >= 0 && !c.is_null() {
                    out.push(Checker { ptr: c, lang: lang.to_string() });
                }
            }
            release(factory);
        }
        out
    }

    impl Checker {
        pub fn check(&self, text: &str) -> Vec<SpellIssue> {
            let mut out = Vec::new();
            let units: Vec<u16> = text.encode_utf16().collect();
            // UTF-16 위치 → 글자 위치
            let mut char_at = Vec::with_capacity(units.len() + 1);
            let mut k = 0;
            for ch in text.chars() {
                for _ in 0..ch.len_utf16() {
                    char_at.push(k);
                }
                k += 1;
            }
            char_at.push(k);
            unsafe {
                let w = wide(text);
                let mut errs: Ptr = std::ptr::null_mut();
                let c = vt::<CheckerVtbl>(self.ptr);
                if (c.check)(self.ptr, w.as_ptr(), &mut errs) < 0 || errs.is_null() {
                    return out;
                }
                let en = vt::<EnumErrorVtbl>(errs);
                for _ in 0..1000 {
                    let mut e: Ptr = std::ptr::null_mut();
                    if (en.next)(errs, &mut e) != 0 || e.is_null() {
                        break;
                    }
                    let ev = vt::<ErrorVtbl>(e);
                    let (mut start, mut len, mut action) = (0u32, 0u32, 0i32);
                    (ev.start)(e, &mut start);
                    (ev.length)(e, &mut len);
                    (ev.action)(e, &mut action);
                    let mut rep: *mut u16 = std::ptr::null_mut();
                    (ev.replacement)(e, &mut rep);
                    let replacement = take_string(rep);
                    release(e);
                    let (s, l) = (start as usize, len as usize);
                    if s + l > units.len() {
                        continue;
                    }
                    let word = String::from_utf16_lossy(&units[s..s + l]);
                    let suggestions = match action {
                        2 => vec![replacement],
                        3 => vec![String::new()],
                        _ => self.suggest(&word),
                    };
                    out.push(SpellIssue { start: char_at[s], len: char_at[s + l] - char_at[s], word, suggestions, action });
                }
                release(errs);
            }
            out
        }

        pub fn suggest(&self, word: &str) -> Vec<String> {
            let mut out = Vec::new();
            unsafe {
                let w = wide(word);
                let mut list: Ptr = std::ptr::null_mut();
                let c = vt::<CheckerVtbl>(self.ptr);
                if (c.suggest)(self.ptr, w.as_ptr(), &mut list) < 0 || list.is_null() {
                    return out;
                }
                let en = vt::<EnumStringVtbl>(list);
                for _ in 0..8 {
                    let mut s: *mut u16 = std::ptr::null_mut();
                    let mut got = 0u32;
                    if (en.next)(list, 1, &mut s, &mut got) != 0 || got == 0 {
                        break;
                    }
                    out.push(take_string(s));
                }
                release(list);
            }
            out
        }

        pub fn add(&self, word: &str) {
            unsafe {
                let w = wide(word);
                (vt::<CheckerVtbl>(self.ptr).add)(self.ptr, w.as_ptr());
            }
        }
    }
}

const LANGS: [&str; 2] = ["ko-KR", "en-US"];

fn has_hangul(s: &str) -> bool {
    s.chars().any(|c| ('\u{AC00}'..='\u{D7A3}').contains(&c) || ('\u{3131}'..='\u{318E}').contains(&c))
}

/// 글들 검사 (한국어 검사기가 있으면 한국어 · 영어 둘 다, 영어 검사기는 한글 낱말을 건너뛴다)
#[cfg(windows)]
pub fn check(texts: &[String]) -> SpellResult {
    let checkers = win::checkers(&LANGS);
    let languages = checkers.iter().map(|c| c.lang.clone()).collect();
    let issues = texts
        .iter()
        .map(|t| {
            let mut all: Vec<SpellIssue> = Vec::new();
            for c in &checkers {
                for e in c.check(t) {
                    if c.lang == "en-US" && (has_hangul(&e.word) || checkers.len() > 1 && e.word.chars().all(|ch| !ch.is_ascii_alphabetic())) {
                        continue;
                    }
                    if c.lang == "ko-KR" && !has_hangul(&e.word) && checkers.iter().any(|x| x.lang == "en-US") {
                        continue;
                    }
                    if !all.iter().any(|x| x.start < e.start + e.len && e.start < x.start + x.len) {
                        all.push(e);
                    }
                }
            }
            all.sort_by_key(|e| e.start);
            all
        })
        .collect();
    SpellResult { languages, issues }
}

#[cfg(not(windows))]
pub fn check(texts: &[String]) -> SpellResult {
    SpellResult { languages: vec![], issues: texts.iter().map(|_| vec![]).collect() }
}

/// 사용자 사전에 더하기
#[cfg(windows)]
pub fn add_word(word: &str) {
    let lang = if has_hangul(word) { "ko-KR" } else { "en-US" };
    for c in win::checkers(&[lang]) {
        c.add(word);
    }
}

#[cfg(not(windows))]
pub fn add_word(_word: &str) {}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore]
    fn checks_english() {
        let r = super::check(&["This is a smple sentence with teh errors.".into(), "맞춤법 검사기 시험입니다".into()]);
        println!("{:?}", r.languages);
        for i in &r.issues {
            println!("{i:?}");
        }
        // 맞춤법 사전이 깔린 PC 에서만 (언어 팩의 맞춤법 기능)
        if r.languages.iter().any(|l| l == "en-US") {
            assert!(r.issues[0].iter().any(|e| e.word == "smple"));
        }
    }
}
