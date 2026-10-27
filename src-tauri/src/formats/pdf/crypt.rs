//! 표준 보안 처리기 (ISO 32000-2 7.6.4): RC4 · AES-128 · AES-256 암호 풀기 · 걸기

use super::object::{Dict, Obj};
use aes::cipher::{generic_array::GenericArray, BlockDecrypt, BlockEncrypt, KeyInit};
use sha2::{Digest, Sha256, Sha384, Sha512};

const PAD: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08, 0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Method {
    None,
    Rc4,
    Aes128,
    Aes256,
}

#[derive(Clone, Debug)]
pub struct Crypt {
    pub key: Vec<u8>,
    pub string: Method,
    pub stream: Method,
    pub revision: i64,
    /// 열 때 쓴 권한 (P)
    pub permissions: i32,
    /// 주인 암호로 열었는지 (권한 제한 없이)
    pub owner: bool,
    pub encrypt_metadata: bool,
}

#[derive(Debug, PartialEq)]
pub enum CryptError {
    /// 암호가 필요하거나 틀림
    Password,
    Unsupported(String),
}

impl Crypt {
    /// /Encrypt 사전과 문서 ID 로 열쇠를 구한다. 빈 암호부터 해 본다.
    pub fn open(enc: &Dict, id0: &[u8], password: &str) -> Result<Crypt, CryptError> {
        if enc.name("Filter") != Some(b"Standard") {
            return Err(CryptError::Unsupported(format!("{} 보안 처리기", String::from_utf8_lossy(enc.name("Filter").unwrap_or(b"?")))));
        }
        let v = enc.get("V").and_then(Obj::as_int).unwrap_or(0);
        let r = enc.get("R").and_then(Obj::as_int).unwrap_or(2);
        let o = enc.get("O").and_then(Obj::as_str).unwrap_or(&[]).to_vec();
        let u = enc.get("U").and_then(Obj::as_str).unwrap_or(&[]).to_vec();
        let p = enc.get("P").and_then(Obj::as_int).unwrap_or(-1) as i32;
        let encrypt_metadata = !matches!(enc.get("EncryptMetadata"), Some(Obj::Bool(false)));
        let (string, stream) = methods(enc, v);
        if r >= 5 {
            let oe = enc.get("OE").and_then(Obj::as_str).unwrap_or(&[]).to_vec();
            let ue = enc.get("UE").and_then(Obj::as_str).unwrap_or(&[]).to_vec();
            if o.len() < 48 || u.len() < 48 {
                return Err(CryptError::Unsupported("암호 사전이 깨졌습니다".into()));
            }
            let pw = saslprep(password);
            // 주인 암호
            let h = hash_r6(r, &pw, &o[32..40], &u[..48]);
            if h[..] == o[..32] {
                let ik = hash_r6(r, &pw, &o[40..48], &u[..48]);
                let key = aes256_nopad_decrypt(&ik, &oe);
                return Ok(Crypt { key, string, stream, revision: r, permissions: p, owner: true, encrypt_metadata });
            }
            let h = hash_r6(r, &pw, &u[32..40], &[]);
            if h[..] == u[..32] {
                let ik = hash_r6(r, &pw, &u[40..48], &[]);
                let key = aes256_nopad_decrypt(&ik, &ue);
                return Ok(Crypt { key, string, stream, revision: r, permissions: p, owner: false, encrypt_metadata });
            }
            return Err(CryptError::Password);
        }
        let len = if v == 1 || r == 2 { 5 } else { (enc.get("Length").and_then(Obj::as_int).unwrap_or(40) / 8).clamp(5, 16) as usize };
        let pw = password.as_bytes();
        // 사용자 암호로
        let key = key_r4(pw, &o, p, id0, r, len, encrypt_metadata);
        if check_user(&key, &u, id0, r) {
            return Ok(Crypt { key, string, stream, revision: r, permissions: p, owner: false, encrypt_metadata });
        }
        // 주인 암호 → 사용자 암호
        let user = owner_to_user(pw, &o, r, len);
        let key = key_r4(&user, &o, p, id0, r, len, encrypt_metadata);
        if check_user(&key, &u, id0, r) {
            return Ok(Crypt { key, string, stream, revision: r, permissions: p, owner: true, encrypt_metadata });
        }
        Err(CryptError::Password)
    }

    fn object_key(&self, num: u32, gn: u16, aes: bool) -> Vec<u8> {
        if self.revision >= 5 {
            return self.key.clone();
        }
        let mut h = Md5::new();
        h.update(&self.key);
        h.update(&num.to_le_bytes()[..3]);
        h.update(&gn.to_le_bytes());
        if aes {
            h.update(b"sAlT");
        }
        let d = h.finish();
        d[..(self.key.len() + 5).min(16)].to_vec()
    }

    pub fn decrypt(&self, num: u32, gn: u16, data: &[u8], is_stream: bool) -> Vec<u8> {
        let m = if is_stream { self.stream } else { self.string };
        match m {
            Method::None => data.to_vec(),
            Method::Rc4 => rc4(&self.object_key(num, gn, false), data),
            Method::Aes128 | Method::Aes256 => aes_cbc_decrypt(&self.object_key(num, gn, true), data),
        }
    }

    pub fn encrypt(&self, num: u32, gn: u16, data: &[u8], is_stream: bool) -> Vec<u8> {
        let m = if is_stream { self.stream } else { self.string };
        match m {
            Method::None => data.to_vec(),
            Method::Rc4 => rc4(&self.object_key(num, gn, false), data),
            Method::Aes128 | Method::Aes256 => {
                let iv: [u8; 16] = random_bytes(16).try_into().unwrap();
                aes_cbc_encrypt(&self.object_key(num, gn, true), &iv, data)
            }
        }
    }

    /// 새 AES-256 (R6) 암호. 돌려주는 사전을 트레일러 /Encrypt 로 쓴다.
    pub fn new_r6(user: &str, owner: &str, permissions: i32) -> (Crypt, Dict) {
        let key = random_bytes(32);
        let up = saslprep(user);
        let op = saslprep(if owner.is_empty() { user } else { owner });
        let (uvs, uks) = (random_bytes(8), random_bytes(8));
        let mut u = hash_r6(6, &up, &uvs, &[]);
        u.extend_from_slice(&uvs);
        u.extend_from_slice(&uks);
        let ue = aes256_nopad_encrypt(&hash_r6(6, &up, &uks, &[]), &key);
        let (ovs, oks) = (random_bytes(8), random_bytes(8));
        let mut o = hash_r6(6, &op, &ovs, &u);
        o.extend_from_slice(&ovs);
        o.extend_from_slice(&oks);
        let oe = aes256_nopad_encrypt(&hash_r6(6, &op, &oks, &u), &key);
        let mut perms = Vec::new();
        perms.extend_from_slice(&permissions.to_le_bytes());
        perms.extend_from_slice(&[0xFF; 4]);
        perms.extend_from_slice(b"Tadb");
        perms.extend_from_slice(&random_bytes(4));
        let perms = aes256_ecb(&key, &perms);
        let cf = Dict::new().with("StdCF", Dict::new().with("AuthEvent", Obj::name("DocOpen")).with("CFM", Obj::name("AESV3")).with("Length", 32));
        let dict = Dict::new()
            .with("Filter", Obj::name("Standard"))
            .with("V", 5)
            .with("R", 6)
            .with("Length", 256)
            .with("CF", cf)
            .with("StmF", Obj::name("StdCF"))
            .with("StrF", Obj::name("StdCF"))
            .with("O", Obj::Str(o))
            .with("U", Obj::Str(u))
            .with("OE", Obj::Str(oe))
            .with("UE", Obj::Str(ue))
            .with("P", permissions as i64)
            .with("Perms", Obj::Str(perms))
            .with("EncryptMetadata", true);
        (Crypt { key, string: Method::Aes256, stream: Method::Aes256, revision: 6, permissions, owner: true, encrypt_metadata: true }, dict)
    }
}

impl Crypt {
    /// 새 AES-128 (R4) 암호: 오래된 보기 프로그램 (Acrobat 7 이상 · Windows 내장) 과도 맞는다
    pub fn new_r4(user: &str, owner: &str, permissions: i32, id0: &[u8]) -> (Crypt, Dict) {
        let owner = if owner.is_empty() { user } else { owner };
        // O (알고리즘 3)
        let mut d = md5(&padded(owner.as_bytes())).to_vec();
        for _ in 0..50 {
            d = md5(&d).to_vec();
        }
        let okey = &d[..16];
        let mut o = rc4(okey, &padded(user.as_bytes()));
        for i in 1..=19u8 {
            let k: Vec<u8> = okey.iter().map(|b| b ^ i).collect();
            o = rc4(&k, &o);
        }
        // 열쇠 (알고리즘 2) · U (알고리즘 5)
        let key = key_r4(user.as_bytes(), &o, permissions, id0, 4, 16, true);
        let mut h = Md5::new();
        h.update(&PAD);
        h.update(id0);
        let mut u = rc4(&key, &h.finish());
        for i in 1..=19u8 {
            let k: Vec<u8> = key.iter().map(|b| b ^ i).collect();
            u = rc4(&k, &u);
        }
        u.extend_from_slice(&random_bytes(16));
        let cf = Dict::new().with("StdCF", Dict::new().with("AuthEvent", Obj::name("DocOpen")).with("CFM", Obj::name("AESV2")).with("Length", 16));
        let dict = Dict::new()
            .with("Filter", Obj::name("Standard"))
            .with("V", 4)
            .with("R", 4)
            .with("Length", 128)
            .with("CF", cf)
            .with("StmF", Obj::name("StdCF"))
            .with("StrF", Obj::name("StdCF"))
            .with("O", Obj::Str(o))
            .with("U", Obj::Str(u))
            .with("P", permissions as i64)
            .with("EncryptMetadata", true);
        (Crypt { key, string: Method::Aes128, stream: Method::Aes128, revision: 4, permissions, owner: true, encrypt_metadata: true }, dict)
    }
}

fn methods(enc: &Dict, v: i64) -> (Method, Method) {
    if v < 4 {
        return (Method::Rc4, Method::Rc4);
    }
    let cf = enc.get("CF").and_then(Obj::as_dict);
    let pick = |key: &str| -> Method {
        let name = enc.name(key).unwrap_or(b"Identity");
        if name == b"Identity" {
            return Method::None;
        }
        let cfm = cf.and_then(|c| c.get(std::str::from_utf8(name).unwrap_or(""))).and_then(Obj::as_dict).and_then(|d| d.name("CFM")).unwrap_or(b"None");
        match cfm {
            b"V2" => Method::Rc4,
            b"AESV2" => Method::Aes128,
            b"AESV3" => Method::Aes256,
            _ => Method::None,
        }
    };
    (pick("StrF"), pick("StmF"))
}

fn padded(pw: &[u8]) -> [u8; 32] {
    let mut out = PAD;
    let n = pw.len().min(32);
    out[..n].copy_from_slice(&pw[..n]);
    out[n..].copy_from_slice(&PAD[..32 - n]);
    out
}

fn key_r4(pw: &[u8], o: &[u8], p: i32, id0: &[u8], r: i64, len: usize, encrypt_metadata: bool) -> Vec<u8> {
    let mut h = Md5::new();
    h.update(&padded(pw));
    h.update(&o[..o.len().min(32)]);
    h.update(&p.to_le_bytes());
    h.update(id0);
    if r >= 4 && !encrypt_metadata {
        h.update(&[0xFF; 4]);
    }
    let mut d = h.finish().to_vec();
    if r >= 3 {
        for _ in 0..50 {
            d = md5(&d[..len]).to_vec();
        }
    }
    d.truncate(len);
    d
}

fn check_user(key: &[u8], u: &[u8], id0: &[u8], r: i64) -> bool {
    if u.len() < 16 {
        return false;
    }
    if r == 2 {
        return rc4(key, &PAD) == u[..32.min(u.len())];
    }
    let mut h = Md5::new();
    h.update(&PAD);
    h.update(id0);
    let mut x = rc4(key, &h.finish());
    for i in 1..=19u8 {
        let k: Vec<u8> = key.iter().map(|b| b ^ i).collect();
        x = rc4(&k, &x);
    }
    x[..16] == u[..16]
}

fn owner_to_user(pw: &[u8], o: &[u8], r: i64, len: usize) -> Vec<u8> {
    let mut d = md5(&padded(pw)).to_vec();
    if r >= 3 {
        for _ in 0..50 {
            d = md5(&d).to_vec();
        }
    }
    let key = &d[..len];
    if r == 2 {
        return rc4(key, o);
    }
    let mut x = o[..o.len().min(32)].to_vec();
    for i in (0..=19u8).rev() {
        let k: Vec<u8> = key.iter().map(|b| b ^ i).collect();
        x = rc4(&k, &x);
    }
    x
}

/// R6 해시 (알고리즘 2.B). R5 는 SHA-256 한 번.
fn hash_r6(r: i64, pw: &[u8], salt: &[u8], udata: &[u8]) -> Vec<u8> {
    let mut h = Sha256::new();
    h.update(pw);
    h.update(salt);
    h.update(udata);
    let mut k = h.finalize().to_vec();
    if r < 6 {
        return k;
    }
    let mut i = 0;
    loop {
        let mut k1 = Vec::with_capacity((pw.len() + k.len() + udata.len()) * 64);
        for _ in 0..64 {
            k1.extend_from_slice(pw);
            k1.extend_from_slice(&k);
            k1.extend_from_slice(udata);
        }
        let iv: [u8; 16] = k[16..32].try_into().unwrap();
        let e = aes128_cbc_nopad(&k[..16], &iv, &k1);
        let m = e[..16].iter().map(|&b| b as u32).sum::<u32>() % 3;
        k = match m {
            0 => Sha256::digest(&e).to_vec(),
            1 => Sha384::digest(&e).to_vec(),
            _ => Sha512::digest(&e).to_vec(),
        };
        i += 1;
        if i >= 64 && (*e.last().unwrap() as u32) <= i - 32 {
            break;
        }
    }
    k.truncate(32);
    k
}

fn saslprep(pw: &str) -> Vec<u8> {
    let mut b = pw.as_bytes().to_vec();
    b.truncate(127);
    b
}

// ───── 암호 기본 연산 ─────

pub fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    if key.is_empty() {
        return data.to_vec();
    }
    let mut s: [u8; 256] = std::array::from_fn(|i| i as u8);
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let (mut i, mut j) = (0u8, 0u8);
    data.iter()
        .map(|&b| {
            i = i.wrapping_add(1);
            j = j.wrapping_add(s[i as usize]);
            s.swap(i as usize, j as usize);
            b ^ s[s[i as usize].wrapping_add(s[j as usize]) as usize]
        })
        .collect()
}

enum AesKey {
    K128(aes::Aes128),
    K256(aes::Aes256),
}

impl AesKey {
    fn new(key: &[u8]) -> Option<AesKey> {
        match key.len() {
            16 => aes::Aes128::new_from_slice(key).ok().map(AesKey::K128),
            32 => aes::Aes256::new_from_slice(key).ok().map(AesKey::K256),
            _ => None,
        }
    }
    fn enc(&self, block: &mut [u8; 16]) {
        let b = GenericArray::from_mut_slice(block);
        match self {
            AesKey::K128(c) => c.encrypt_block(b),
            AesKey::K256(c) => c.encrypt_block(b),
        }
    }
    fn dec(&self, block: &mut [u8; 16]) {
        let b = GenericArray::from_mut_slice(block);
        match self {
            AesKey::K128(c) => c.decrypt_block(b),
            AesKey::K256(c) => c.decrypt_block(b),
        }
    }
}

/// 앞 16바이트 IV + CBC + PKCS#7
pub fn aes_cbc_decrypt(key: &[u8], data: &[u8]) -> Vec<u8> {
    let Some(k) = AesKey::new(key) else { return data.to_vec() };
    if data.len() < 32 {
        return Vec::new();
    }
    let mut prev: [u8; 16] = data[..16].try_into().unwrap();
    let mut out = Vec::with_capacity(data.len());
    for chunk in data[16..].chunks(16) {
        if chunk.len() < 16 {
            break;
        }
        let mut b: [u8; 16] = chunk.try_into().unwrap();
        let c = b;
        k.dec(&mut b);
        for i in 0..16 {
            b[i] ^= prev[i];
        }
        out.extend_from_slice(&b);
        prev = c;
    }
    if let Some(&p) = out.last() {
        if (1..=16).contains(&p) && out.len() >= p as usize && out[out.len() - p as usize..].iter().all(|&x| x == p) {
            out.truncate(out.len() - p as usize);
        }
    }
    out
}

pub fn aes_cbc_encrypt(key: &[u8], iv: &[u8; 16], data: &[u8]) -> Vec<u8> {
    let Some(k) = AesKey::new(key) else { return data.to_vec() };
    let pad = 16 - data.len() % 16;
    let mut buf = data.to_vec();
    buf.extend(std::iter::repeat_n(pad as u8, pad));
    let mut out = iv.to_vec();
    let mut prev = *iv;
    for chunk in buf.chunks(16) {
        let mut b: [u8; 16] = chunk.try_into().unwrap();
        for i in 0..16 {
            b[i] ^= prev[i];
        }
        k.enc(&mut b);
        out.extend_from_slice(&b);
        prev = b;
    }
    out
}

fn aes128_cbc_nopad(key: &[u8], iv: &[u8; 16], data: &[u8]) -> Vec<u8> {
    let k = AesKey::new(key).unwrap();
    let mut prev = *iv;
    let mut out = Vec::with_capacity(data.len());
    for chunk in data.chunks(16) {
        let mut b = [0u8; 16];
        b[..chunk.len()].copy_from_slice(chunk);
        for i in 0..16 {
            b[i] ^= prev[i];
        }
        k.enc(&mut b);
        out.extend_from_slice(&b);
        prev = b;
    }
    out
}

fn aes256_nopad_decrypt(key: &[u8], data: &[u8]) -> Vec<u8> {
    let Some(k) = AesKey::new(key) else { return Vec::new() };
    let mut prev = [0u8; 16];
    let mut out = Vec::new();
    for chunk in data.chunks(16) {
        if chunk.len() < 16 {
            break;
        }
        let mut b: [u8; 16] = chunk.try_into().unwrap();
        let c = b;
        k.dec(&mut b);
        for i in 0..16 {
            b[i] ^= prev[i];
        }
        out.extend_from_slice(&b);
        prev = c;
    }
    out
}

fn aes256_nopad_encrypt(key: &[u8], data: &[u8]) -> Vec<u8> {
    let k = AesKey::new(key).unwrap();
    let mut prev = [0u8; 16];
    let mut out = Vec::new();
    for chunk in data.chunks(16) {
        let mut b = [0u8; 16];
        b[..chunk.len()].copy_from_slice(chunk);
        for i in 0..16 {
            b[i] ^= prev[i];
        }
        k.enc(&mut b);
        out.extend_from_slice(&b);
        prev = b;
    }
    out
}

fn aes256_ecb(key: &[u8], data: &[u8]) -> Vec<u8> {
    let k = AesKey::new(key).unwrap();
    let mut b: [u8; 16] = data[..16].try_into().unwrap();
    k.enc(&mut b);
    b.to_vec()
}

/// 운영체제 난수 (안 되면 시각 · 주소 해시)
pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut out = vec![0u8; n];
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        unsafe extern "system" {
            fn BCryptGenRandom(alg: *mut std::ffi::c_void, buf: *mut u8, len: u32, flags: u32) -> i32;
        }
        // BCRYPT_USE_SYSTEM_PREFERRED_RNG
        if unsafe { BCryptGenRandom(std::ptr::null_mut(), out.as_mut_ptr(), n as u32, 2) } == 0 {
            return out;
        }
    }
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut seed = Vec::new();
    seed.extend_from_slice(&std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0).to_le_bytes());
    seed.extend_from_slice(&COUNTER.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    seed.extend_from_slice(&(out.as_ptr() as usize).to_le_bytes());
    let mut i = 0;
    while i < n {
        seed.push(i as u8);
        let h = Sha256::digest(&seed);
        let m = (n - i).min(32);
        out[i..i + m].copy_from_slice(&h[..m]);
        i += m;
    }
    out
}

// ───── MD5 (RFC 1321) ─────

pub fn md5(data: &[u8]) -> [u8; 16] {
    let mut h = Md5::new();
    h.update(data);
    h.finish()
}

pub struct Md5 {
    state: [u32; 4],
    buf: Vec<u8>,
    len: u64,
}

impl Md5 {
    pub fn new() -> Self {
        Md5 { state: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476], buf: Vec::new(), len: 0 }
    }
    pub fn update(&mut self, data: &[u8]) {
        self.len += data.len() as u64;
        self.buf.extend_from_slice(data);
        let full = self.buf.len() / 64 * 64;
        let blocks: Vec<u8> = self.buf.drain(..full).collect();
        for b in blocks.chunks(64) {
            self.block(b);
        }
    }
    pub fn finish(mut self) -> [u8; 16] {
        let bits = self.len.wrapping_mul(8);
        let mut tail = vec![0x80u8];
        while (self.buf.len() + tail.len()) % 64 != 56 {
            tail.push(0);
        }
        tail.extend_from_slice(&bits.to_le_bytes());
        let len = self.len;
        self.update(&tail);
        self.len = len;
        let mut out = [0u8; 16];
        for (i, s) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&s.to_le_bytes());
        }
        out
    }
    fn block(&mut self, b: &[u8]) {
        const S: [u32; 64] = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
        let k: [u32; 64] = std::array::from_fn(|i| ((i as f64 + 1.0).sin().abs() * 4294967296.0) as u32);
        let m: [u32; 16] = std::array::from_fn(|i| u32::from_le_bytes(b[i * 4..i * 4 + 4].try_into().unwrap()));
        let [mut a, mut bb, mut c, mut d] = self.state;
        for i in 0..64 {
            let (f, g) = match i / 16 {
                0 => ((bb & c) | (!bb & d), i),
                1 => ((d & bb) | (!d & c), (5 * i + 1) % 16),
                2 => (bb ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (bb | !d), (7 * i) % 16),
            };
            let t = d;
            d = c;
            c = bb;
            bb = bb.wrapping_add(a.wrapping_add(f).wrapping_add(k[i]).wrapping_add(m[g]).rotate_left(S[i]));
            a = t;
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(bb);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hexs(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn md5_and_rc4_vectors() {
        assert_eq!(hexs(&md5(b"")), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(hexs(&md5(b"The quick brown fox jumps over the lazy dog")), "9e107d9d372bb6826bd81d3542a419d6");
        assert_eq!(hexs(&rc4(b"Key", b"Plaintext")), "bbf316e8d940af0ad3");
    }

    #[test]
    fn aes_round_trip() {
        let key = random_bytes(32);
        let iv = [7u8; 16];
        let enc = aes_cbc_encrypt(&key, &iv, b"hello pdf");
        assert_eq!(aes_cbc_decrypt(&key, &enc), b"hello pdf");
    }

    #[test]
    fn r4_password_round_trip() {
        let (c, dict) = Crypt::new_r4("user", "owner", -4, b"0123456789abcdef");
        let u = Crypt::open(&dict, b"0123456789abcdef", "user").unwrap();
        assert_eq!(u.key, c.key);
        assert!(Crypt::open(&dict, b"0123456789abcdef", "owner").unwrap().owner);
    }

    #[test]
    fn r6_password_round_trip() {
        let (c, dict) = Crypt::new_r6("user", "owner", -4);
        let u = Crypt::open(&dict, b"id", "user").unwrap();
        assert_eq!(u.key, c.key);
        assert!(!u.owner);
        let o = Crypt::open(&dict, b"id", "owner").unwrap();
        assert!(o.owner);
        assert_eq!(Crypt::open(&dict, b"id", "nope").unwrap_err(), CryptError::Password);
    }
}
