/**
 * 한글 '문서 암호' 가 걸린 HWP 5.0 풀기 — 사용자가 넣은 암호로 암호 없는 HWP 5.0 바이트를 만든다.
 * 앱은 그 바이트를 임시 파일로 써서 Rust 리더 (read_hwp_document) 로 연다.
 *
 * 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
 *
 * 형식 (한컴이 공개하지 않은 부분 — 역공학한 공개 구현 둘이 같다:
 *   volexity/hwp-extract encrypt.py · hwp.py (BSD-3), dumoknam/hwp-crypto key-derivation.ts · cipher.ts · hwp-crypto.ts (MIT).
 *   여기는 그 알고리즘을 다시 구현한 것이다):
 * - FileHeader 속성 (오프셋 36) bit1 = 암호, bit2 = 배포용, bit0 = 압축. 오프셋 44 = EncryptVersion (4 = 한글 7.0 이후).
 * - 키: 암호 바이트마다 [앞 바이트를 왼쪽으로 1비트 돌린 값, 그 바이트] 를 160 바이트 버퍼에 늘어놓고 (첫 '앞 바이트' 는 0xEC,
 *   80 바이트까지), 0 바이트를 빼고 SHA-1 → 앞 16 바이트가 AES-128 키.
 * - 암호화: AES-128 블록으로 1비트 CFB (IV 0, 바이트 안은 높은 비트부터, 레지스터에는 암호문 비트가 들어가고
 *   스트림 하나 안에서 이어진다). 바이트 수는 그대로다.
 * - 대상 스트림: DocInfo · BodyText/* · ViewText/* · BinData/* · Scripts/*. 암호를 벗긴 뒤의 압축 (속성 bit0) 은 그대로 둔다.
 *   단 압축 문서의 NoCompress BinData 는 한컴이 압축해 두므로 풀어 둔다 (unpackNoCompressBinData).
 *
 * 2026-12-01 edwardkim/rhwp (MIT) crates/rhwp-password-crypto/src/lib.rs · src/parser/mod.rs (커밋 981ce66b) 와 한 줄씩 대조했다 —
 * 키 유도 · 1비트 CFB · 대상 스트림 · 암호 확인 방식이 같고, rhwp 의 실제 한컴 표본 (hwp3-sample16-hwp5-2024-password-123456.hwp,
 * 암호 123456) 이 이 구현으로 풀린다 (hwpcrypt.test.ts). 다른 점: 여기는 암호를 80 바이트에서 자르고 0 바이트를 빼며
 * (hwp-extract · hwp-crypto 를 따름 — rhwp 는 자르지도 빼지도 않는다. 보통 암호는 결과가 같다) 글자 → 바이트 후보를 셋 맞춰 본다
 * (rhwp 는 받은 바이트 하나 = UTF-8). 암호 확인에 ID 대응표 레코드 조건과 BinData 압축 처리는 rhwp 를 따라 더했다.
 */
import { readCfbForRewrite, writeCfb, type CfbWriteEntry } from "../cfbWrite";
import { Cfb, isCfb } from "../cfb";
import { crc32 } from "../../component/viewer/slide/zip";

export const WRONG_PASSWORD = "암호가 맞지 않습니다";
export const UNSUPPORTED = "이 판의 한글 문서 암호는 열 수 없습니다";
const NOT_HWP = "HWP 5.0 문서가 아닙니다";

// ───────── FileHeader ─────────

const SIGNATURE = "HWP Document File";
const ATTR_COMPRESSED = 0x1;
const ATTR_PASSWORD = 0x2;
const ATTR_DISTRIBUTION = 0x4;
/** DRM 보안 (bit4) · 공인 인증서 암호화 (bit8) · 공인 인증서 DRM (bit10) — 문서 암호와 다른 보호라 풀 수 없다 */
const ATTR_OTHER_PROTECTION = 0x10 | 0x100 | 0x400;

function readHeader(bytes: Uint8Array): { header: Uint8Array; attr: number; version: number } | undefined {
  if (!isCfb(bytes)) return undefined;
  let cfb: Cfb;
  try {
    cfb = Cfb.open(bytes);
  } catch {
    return undefined;
  }
  const header = cfb.stream("FileHeader");
  if (!header || header.length < 48) return undefined;
  for (let i = 0; i < SIGNATURE.length; i++) if (header[i] !== SIGNATURE.charCodeAt(i)) return undefined;
  const dv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return { header, attr: dv.getUint32(36, true), version: dv.getUint32(44, true) };
}

/** HWP 5.0 의 암호 상태. HWP 5.0 이 아니거나 망가진 파일은 모두 false · 0 */
export function hwpEncryption(bytes: Uint8Array): { encrypted: boolean; distribution: boolean; version: number } {
  const h = readHeader(bytes);
  if (!h) return { encrypted: false, distribution: false, version: 0 };
  return { encrypted: (h.attr & ATTR_PASSWORD) !== 0, distribution: (h.attr & ATTR_DISTRIBUTION) !== 0, version: h.version };
}

// ───────── AES-128 (FIPS-197, 32비트 표 방식) ─────────

const SBOX = new Uint8Array(256);
const TE0 = new Uint32Array(256);
const TE1 = new Uint32Array(256);
const TE2 = new Uint32Array(256);
const TE3 = new Uint32Array(256);
{
  // S 상자: GF(2^8) 역원 + 아핀 변환 (p 는 3 의 거듭제곱, q 는 그 역원)
  const rotl8 = (x: number, s: number) => ((x << s) | (x >>> (8 - s))) & 0xff;
  let p = 1;
  let q = 1;
  SBOX[0] = 0x63;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    SBOX[p] = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63;
  } while (p !== 1);
  for (let i = 0; i < 256; i++) {
    const s = SBOX[i];
    const s2 = ((s << 1) ^ (s & 0x80 ? 0x1b : 0)) & 0xff;
    const w = ((s2 << 24) | (s << 16) | (s << 8) | (s2 ^ s)) >>> 0;
    TE0[i] = w;
    TE1[i] = ((w >>> 8) | (w << 24)) >>> 0;
    TE2[i] = ((w >>> 16) | (w << 16)) >>> 0;
    TE3[i] = ((w >>> 24) | (w << 8)) >>> 0;
  }
}

/** AES-128 키 확장 → 라운드 키 44 워드 (큰 끝) */
export function aes128KeySchedule(key: Uint8Array): Uint32Array {
  if (key.length !== 16) throw new Error("AES-128 키는 16 바이트여야 합니다");
  const w = new Uint32Array(44);
  for (let i = 0; i < 4; i++) w[i] = ((key[i * 4] << 24) | (key[i * 4 + 1] << 16) | (key[i * 4 + 2] << 8) | key[i * 4 + 3]) >>> 0;
  let rcon = 1;
  for (let i = 4; i < 44; i++) {
    let t = w[i - 1];
    if (i % 4 === 0) {
      t = ((SBOX[(t >>> 16) & 255] << 24) | (SBOX[(t >>> 8) & 255] << 16) | (SBOX[t & 255] << 8) | SBOX[t >>> 24]) ^ (rcon << 24);
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
    }
    w[i] = (w[i - 4] ^ t) >>> 0;
  }
  return w;
}

/** 블록 하나 암호화 (FIPS-197 시험용 · 일반용) */
export function aes128EncryptBlock(rk: Uint32Array, input: Uint8Array): Uint8Array {
  const word = (o: number) => (input[o] << 24) | (input[o + 1] << 16) | (input[o + 2] << 8) | input[o + 3];
  let s0 = word(0) ^ rk[0];
  let s1 = word(4) ^ rk[1];
  let s2 = word(8) ^ rk[2];
  let s3 = word(12) ^ rk[3];
  for (let k = 4; k < 40; k += 4) {
    const t0 = TE0[s0 >>> 24] ^ TE1[(s1 >>> 16) & 255] ^ TE2[(s2 >>> 8) & 255] ^ TE3[s3 & 255] ^ rk[k];
    const t1 = TE0[s1 >>> 24] ^ TE1[(s2 >>> 16) & 255] ^ TE2[(s3 >>> 8) & 255] ^ TE3[s0 & 255] ^ rk[k + 1];
    const t2 = TE0[s2 >>> 24] ^ TE1[(s3 >>> 16) & 255] ^ TE2[(s0 >>> 8) & 255] ^ TE3[s1 & 255] ^ rk[k + 2];
    const t3 = TE0[s3 >>> 24] ^ TE1[(s0 >>> 16) & 255] ^ TE2[(s1 >>> 8) & 255] ^ TE3[s2 & 255] ^ rk[k + 3];
    s0 = t0;
    s1 = t1;
    s2 = t2;
    s3 = t3;
  }
  const out = new Uint8Array(16);
  const last = (a: number, b: number, c: number, d: number, r: number, o: number) => {
    const v = ((SBOX[a >>> 24] << 24) | (SBOX[(b >>> 16) & 255] << 16) | (SBOX[(c >>> 8) & 255] << 8) | SBOX[d & 255]) ^ r;
    out[o] = v >>> 24;
    out[o + 1] = v >>> 16;
    out[o + 2] = v >>> 8;
    out[o + 3] = v;
  };
  last(s0, s1, s2, s3, rk[40], 0);
  last(s1, s2, s3, s0, rk[41], 4);
  last(s2, s3, s0, s1, rk[42], 8);
  last(s3, s0, s1, s2, rk[43], 12);
  return out;
}

/**
 * AES-128 1비트 CFB (IV 0). 레지스터는 호출 사이에 이어지므로 큰 스트림을 조각으로 나눠 넣어도 결과가 같다.
 * 비트마다 AES 를 한 번 돌리되 쓰는 것은 첫 바이트의 높은 비트뿐이라, 9 라운드는 첫 워드만 · 마지막 라운드는 S 상자 하나만 계산한다.
 */
export class HwpCfb1 {
  private readonly rk: Uint32Array;
  private r0 = 0;
  private r1 = 0;
  private r2 = 0;
  private r3 = 0;

  constructor(key: Uint8Array) {
    this.rk = aes128KeySchedule(key);
  }

  update(data: Uint8Array, decrypt: boolean): Uint8Array {
    const rk = this.rk;
    const out = new Uint8Array(data.length);
    let r0 = this.r0;
    let r1 = this.r1;
    let r2 = this.r2;
    let r3 = this.r3;
    const k0 = rk[0], k1 = rk[1], k2 = rk[2], k3 = rk[3];
    const last = rk[40] >>> 24;
    for (let i = 0; i < data.length; i++) {
      const inb = data[i];
      let outb = 0;
      for (let b = 7; b >= 0; b--) {
        let s0 = r0 ^ k0;
        let s1 = r1 ^ k1;
        let s2 = r2 ^ k2;
        let s3 = r3 ^ k3;
        for (let k = 4; k < 36; k += 4) {
          const t0 = TE0[s0 >>> 24] ^ TE1[(s1 >>> 16) & 255] ^ TE2[(s2 >>> 8) & 255] ^ TE3[s3 & 255] ^ rk[k];
          const t1 = TE0[s1 >>> 24] ^ TE1[(s2 >>> 16) & 255] ^ TE2[(s3 >>> 8) & 255] ^ TE3[s0 & 255] ^ rk[k + 1];
          const t2 = TE0[s2 >>> 24] ^ TE1[(s3 >>> 16) & 255] ^ TE2[(s0 >>> 8) & 255] ^ TE3[s1 & 255] ^ rk[k + 2];
          const t3 = TE0[s3 >>> 24] ^ TE1[(s0 >>> 16) & 255] ^ TE2[(s1 >>> 8) & 255] ^ TE3[s2 & 255] ^ rk[k + 3];
          s0 = t0;
          s1 = t1;
          s2 = t2;
          s3 = t3;
        }
        const u0 = TE0[s0 >>> 24] ^ TE1[(s1 >>> 16) & 255] ^ TE2[(s2 >>> 8) & 255] ^ TE3[s3 & 255] ^ rk[36];
        const ks = (SBOX[u0 >>> 24] ^ last) >>> 7;
        const inBit = (inb >>> b) & 1;
        const cBit = decrypt ? inBit : inBit ^ ks;
        outb |= (inBit ^ ks) << b;
        r0 = (r0 << 1) | (r1 >>> 31);
        r1 = (r1 << 1) | (r2 >>> 31);
        r2 = (r2 << 1) | (r3 >>> 31);
        r3 = (r3 << 1) | cBit;
      }
      out[i] = outb;
    }
    this.r0 = r0;
    this.r1 = r1;
    this.r2 = r2;
    this.r3 = r3;
    return out;
  }
}

// ───────── 키 유도 ─────────

/** 암호 바이트 → AES-128 키 (SHA-1 앞 16 바이트) */
export async function deriveHwpKey(password: Uint8Array): Promise<Uint8Array> {
  const p = password.subarray(0, 80); // 160 바이트 버퍼에 두 바이트씩
  const buf: number[] = [];
  for (let i = 0; i < p.length; i++) {
    const prev = i ? p[i - 1] : 0xec;
    buf.push(((prev << 1) | (prev >>> 7)) & 0xff, p[i]);
  }
  const digest = await crypto.subtle.digest("SHA-1", new Uint8Array(buf.filter((b) => b !== 0)));
  return new Uint8Array(digest).slice(0, 16);
}

/**
 * 암호 글자 → 바이트 후보. 원본 구현 둘이 갈린다 — hwp-extract 는 UTF-8 (str.encode()),
 * hwp-crypto 는 UTF-16 코드 단위의 낮은 바이트 (Buffer latin1). ASCII 암호는 둘이 같다.
 * 한컴이 실제로 무엇을 쓰는지 확인할 표본이 없어 둘 다 (+ 한국어 윈도우 기본 코드 페이지 CP949) 를 차례로 맞춰 본다.
 */
export function passwordCandidates(password: string): Uint8Array[] {
  // 낮은 바이트는 UTF-16 코드 단위마다 (Node Buffer latin1 과 같게 — 문자열 반복자는 코드 포인트라 쓰지 않는다)
  const low = new Uint8Array(password.length);
  for (let i = 0; i < password.length; i++) low[i] = password.charCodeAt(i) & 0xff;
  const list: Uint8Array[] = [new TextEncoder().encode(password), low];
  const cp = encodeCp949(password);
  if (cp) list.push(cp);
  const seen = new Set<string>();
  return list.filter((b) => {
    const k = Array.from(b).join(",");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

let cp949Table: Map<number, number> | null | undefined;

/** CP949 (WHATWG euc-kr = 윈도우 949) 로 바꾼다. 못 바꾸는 글자가 있거나 해독기가 없으면 undefined */
function encodeCp949(s: string): Uint8Array | undefined {
  if (!/[^\x00-\x7f]/.test(s)) return undefined; // ASCII 는 UTF-8 후보와 같다
  if (cp949Table === undefined) {
    cp949Table = null;
    try {
      const dec = new TextDecoder("euc-kr", { fatal: true });
      const table = new Map<number, number>();
      const pair = new Uint8Array(2);
      for (let a = 0x81; a <= 0xfe; a++) {
        for (let b = 0x41; b <= 0xfe; b++) {
          pair[0] = a;
          pair[1] = b;
          let ch: string;
          try {
            ch = dec.decode(pair);
          } catch {
            continue;
          }
          if (ch.length === 1 && !table.has(ch.charCodeAt(0))) table.set(ch.charCodeAt(0), (a << 8) | b);
        }
      }
      cp949Table = table;
    } catch {
      cp949Table = null;
    }
  }
  if (!cp949Table) return undefined;
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else {
      const v = cp949Table.get(c);
      if (v === undefined) return undefined;
      out.push(v >> 8, v & 0xff);
    }
  }
  return new Uint8Array(out);
}

// ───────── 암호 확인 (DocInfo) ─────────

const VERIFY_PREFIX = 64 * 1024;
const INFLATE_LIMIT = 64 * 1024 * 1024;

/**
 * 풀어 본 DocInfo 가 진짜인지. 원본 구현은 raw deflate 가 풀리는지만 보지만, 아무 바이트나 풀리는 경우가
 * 드물지 않아 (고정 허프만 블록이 금방 끝나는 경우 — 추산 수백 분의 1) 레코드 모양까지 본다:
 * 압축이면 raw deflate 로 풀리고, 풀린 것 (비압축이면 그대로) 이 Rust 리더처럼 레코드로 나뉘며 첫 레코드가
 * 문서 속성 (HWPTAG_DOCUMENT_PROPERTIES = 0x10, 수준 0) 이어야 한다.
 * partial 이면 스트림 앞부분만 받은 것이라 입력 · 마지막 레코드가 끊겨도 된다.
 */
export function looksLikeDocInfo(plain: Uint8Array, compressed: boolean, partial: boolean): boolean {
  const data = compressed ? inflateRaw(plain, partial) : plain;
  if (!data || data.length < 4) return false;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = 0;
  let count = 0;
  // rhwp (parse_doc_info_stream) 처럼 ID 대응표 (HWPTAG_ID_MAPPINGS = 0x11) 레코드도 있어야 한다. 늘 둘째 레코드다
  let idMappings = false;
  const cut = () => partial && (idMappings || count <= 1);
  while (pos + 4 <= data.length) {
    const head = dv.getUint32(pos, true);
    pos += 4;
    let size = head >>> 20;
    if (count === 0 && ((head & 0x3ff) !== 0x10 || ((head >>> 10) & 0x3ff) !== 0)) return false;
    if ((head & 0x3ff) === 0x11) idMappings = true;
    count++;
    if (size === 0xfff) {
      if (pos + 4 > data.length) return cut();
      size = dv.getUint32(pos, true);
      pos += 4;
    }
    if (pos + size > data.length) return cut();
    pos += size;
  }
  return idMappings || cut();
}

// ───────── raw deflate 풀기 (RFC 1951 — 확인용 · 작은 구현) ─────────

interface Huffman {
  count: Uint16Array;
  symbol: Uint16Array;
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

class InflateError extends Error {}
/** 입력이 끝남 (partial 이면 여기까지 풀린 것을 쓴다) */
class InflateEof extends Error {}

/**
 * 허프만 표. 넘치는 부호는 오류. 모자란 부호는 zlib 과 같게 — "codes" (부호 길이 부호) 는 언제나 오류,
 * "dynamic" (블록의 리터럴 · 거리 부호) 은 길이 1 부호 하나뿐이거나 아예 없을 때만 허용,
 * "fixed" (고정 부호) 는 검사하지 않는다 (고정 거리 부호는 32 칸 중 30 칸만 써서 원래 모자란다).
 */
function huffman(lengths: ArrayLike<number>, n: number, mode: "codes" | "dynamic" | "fixed" = "dynamic"): Huffman {
  const count = new Uint16Array(16);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left = left * 2 - count[len];
    if (left < 0) throw new InflateError("over-subscribed");
  }
  const used = n - count[0];
  if (left > 0 && mode !== "fixed" && (mode === "codes" || used > 1 || (used === 1 && count[1] !== 1))) throw new InflateError("incomplete");
  const offs = new Uint16Array(16);
  for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
  const symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
  return { count, symbol };
}

let fixedLit: Huffman | undefined;
let fixedDist: Huffman | undefined;

export function inflateRaw(input: Uint8Array, partial = false): Uint8Array | undefined {
  let out = new Uint8Array(Math.max(1024, input.length * 4));
  let outLen = 0;
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;
  const bits = (n: number): number => {
    while (bitCnt < n) {
      if (pos >= input.length) throw new InflateEof();
      bitBuf |= input[pos++] << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  };
  const put = (b: number) => {
    if (outLen === out.length) {
      if (out.length >= INFLATE_LIMIT) throw new InflateError("too big");
      const bigger = new Uint8Array(Math.min(out.length * 2, INFLATE_LIMIT));
      bigger.set(out);
      out = bigger;
    }
    out[outLen++] = b;
  };
  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = h.count[len];
      if (code - c < first) return h.symbol[index + (code - first)];
      index += c;
      first += c;
      first <<= 1;
      code <<= 1;
    }
    throw new InflateError("bad code");
  };
  try {
    let final = 0;
    do {
      final = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitBuf = 0;
        bitCnt = 0;
        if (pos + 4 > input.length) throw new InflateEof();
        const len = input[pos] | (input[pos + 1] << 8);
        const nlen = input[pos + 2] | (input[pos + 3] << 8);
        if (len !== (~nlen & 0xffff)) throw new InflateError("stored length");
        pos += 4;
        for (let i = 0; i < len; i++) {
          if (pos >= input.length) throw new InflateEof();
          put(input[pos++]);
        }
        continue;
      }
      let lit: Huffman;
      let dist: Huffman;
      if (type === 1) {
        if (!fixedLit || !fixedDist) {
          const l = new Uint8Array(288);
          l.fill(8, 0, 144);
          l.fill(9, 144, 256);
          l.fill(7, 256, 280);
          l.fill(8, 280, 288);
          fixedLit = huffman(l, 288, "fixed");
          fixedDist = huffman(new Uint8Array(30).fill(5), 30, "fixed");
        }
        lit = fixedLit;
        dist = fixedDist;
      } else if (type === 2) {
        const nlen = bits(5) + 257;
        const ndist = bits(5) + 1;
        const ncode = bits(4) + 4;
        if (nlen > 286 || ndist > 30) throw new InflateError("bad counts");
        const lengths = new Uint8Array(320);
        for (let i = 0; i < ncode; i++) lengths[CL_ORDER[i]] = bits(3);
        const lencode = huffman(lengths, 19, "codes");
        lengths.fill(0);
        let i = 0;
        while (i < nlen + ndist) {
          const sym = decode(lencode);
          if (sym < 16) lengths[i++] = sym;
          else {
            let v = 0;
            let rep: number;
            if (sym === 16) {
              if (i === 0) throw new InflateError("repeat without previous");
              v = lengths[i - 1];
              rep = 3 + bits(2);
            } else if (sym === 17) rep = 3 + bits(3);
            else rep = 11 + bits(7);
            if (i + rep > nlen + ndist) throw new InflateError("too many lengths");
            while (rep--) lengths[i++] = v;
          }
        }
        if (lengths[256] === 0) throw new InflateError("no end code");
        lit = huffman(lengths, nlen);
        dist = huffman(lengths.subarray(nlen), ndist);
      } else throw new InflateError("bad block type");
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) put(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          if (li >= 29) throw new InflateError("bad length");
          const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
          const di = decode(dist);
          if (di >= 30) throw new InflateError("bad distance");
          const d = DIST_BASE[di] + bits(DIST_EXTRA[di]);
          if (d > outLen) throw new InflateError("too far back");
          for (let k = 0; k < len; k++) put(out[outLen - d]);
        }
      }
    } while (!final);
  } catch (e) {
    if (e instanceof InflateEof && partial) return out.subarray(0, outLen);
    if (e instanceof InflateError || e instanceof InflateEof) return undefined;
    throw e;
  }
  return out.subarray(0, outLen); // 끝 블록 뒤의 남은 바이트는 Rust (flate2) 처럼 무시
}

// ───────── 풀기 ─────────

/** 암호가 걸리는 스트림인가 (DocInfo · BodyText · ViewText · BinData · Scripts 아래) */
export function isEncryptedStream(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  if (parts.length === 1) return parts[0] === "docinfo";
  return parts.length === 2 && ["bodytext", "viewtext", "bindata", "scripts"].includes(parts[0]);
}

const CHUNK = 64 * 1024;

/** 큰 스트림은 조각마다 한 번씩 쉬어 화면이 멈춰 보이지 않게 한다 (레지스터는 이어진다) */
async function runCipher(key: Uint8Array, data: Uint8Array, decrypt: boolean): Promise<Uint8Array> {
  const c = new HwpCfb1(key);
  if (data.length <= CHUNK) return c.update(data, decrypt);
  const out = new Uint8Array(data.length);
  for (let o = 0; o < data.length; o += CHUNK) {
    out.set(c.update(data.subarray(o, o + CHUNK), decrypt), o);
    await new Promise((r) => setTimeout(r, 0));
  }
  return out;
}

/**
 * 한글 문서 암호를 풀어 암호 없는 HWP 5.0 바이트를 돌려준다.
 * 암호가 없는 파일은 받은 바이트를 그대로 돌려준다. 틀린 암호는 WRONG_PASSWORD, 풀 수 없는 판 · 보호는 UNSUPPORTED 오류.
 */
/** 암호는 걸렸지만 풀 수 없는 판 (EncryptVersion ≠ 4 · 배포용 · 다른 보호와 함께) — 암호를 묻기 전에 거절하려고 (검토 지적) */
export function hwpCryptUnsupported(bytes: Uint8Array): boolean {
  const h = readHeader(bytes);
  return !!h && (h.attr & ATTR_PASSWORD) !== 0 && (h.version !== 4 || (h.attr & ATTR_DISTRIBUTION) !== 0 || (h.attr & ATTR_OTHER_PROTECTION) !== 0);
}

export async function decryptHwp(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  const h = readHeader(bytes);
  if (!h) throw new Error(NOT_HWP);
  if (!(h.attr & ATTR_PASSWORD)) return bytes;
  if (h.version !== 4 || h.attr & ATTR_DISTRIBUTION || h.attr & ATTR_OTHER_PROTECTION) throw new Error(UNSUPPORTED);

  const { entries, root } = readCfbForRewrite(bytes);
  const docInfo = entries.find((e) => e.data && e.path.toLowerCase() === "docinfo")?.data;
  if (!docInfo) throw new Error(NOT_HWP);
  const compressed = (h.attr & ATTR_COMPRESSED) !== 0;

  // 암호 확인: 바이트 후보마다 DocInfo 앞부분을 풀어 본다
  const prefix = docInfo.subarray(0, VERIFY_PREFIX);
  const partial = prefix.length < docInfo.length;
  let key: Uint8Array | undefined;
  for (const candidate of passwordCandidates(password)) {
    const k = await deriveHwpKey(candidate);
    if (looksLikeDocInfo(new HwpCfb1(k).update(prefix, true), compressed, partial)) {
      key = k;
      break;
    }
  }
  if (!key) throw new Error(WRONG_PASSWORD);

  for (const e of entries) {
    if (e.data && isEncryptedStream(e.path)) e.data = await runCipher(key, e.data, true);
    else if (e.data && e.path.toLowerCase() === "fileheader") {
      const fh = e.data.slice();
      const dv = new DataView(fh.buffer);
      // 암호 비트만 끈다. EncryptVersion 은 그대로 (4) — 암호 없는 진짜 한글 파일도 4 였다 (표본 11개)
      dv.setUint32(36, h.attr & ~ATTR_PASSWORD, true);
      e.data = fh;
    }
  }
  if (compressed) unpackNoCompressBinData(entries);
  return writeCfb(entries, { root });
}

/**
 * 한컴은 압축 문서에 암호를 걸 때 BinData 를 레코드의 압축 속성 (NoCompress = 2) 과 상관없이 문서 전역 압축대로 압축한 뒤
 * 암호화한다 (rhwp src/parser/mod.rs bin_data_stream_is_compressed 의 설명 · 실제 표본 hwp3-sample16-hwp5-2024-password-123456.hwp
 * 의 BIN0001.gif · BIN0002.gif 가 NoCompress 인데 풀린 스트림이 raw deflate 였다). 암호를 벗긴 파일을 읽는 쪽 (Rust 리더) 은
 * 속성대로 NoCompress 를 압축 안 된 것으로 읽으므로, 그런 스트림은 여기서 압축을 풀어 속성과 맞춘다.
 * 같은 표본의 암호 스트림 11개는 모두 raw deflate 뒤에 40 바이트 꼬리가 붙어 있었다: 끝에서 40 바이트 자리에 풀린 내용의
 * CRC32, 24 바이트 자리에 풀린 길이 (u32), 나머지 0 과 끝 8 바이트 (뜻 모름). 그 둘이 맞을 때만 바꾼다
 * (진짜 압축 안 된 그림 · 한컴이 아닌 프로그램이 건 파일은 그대로).
 */
function unpackNoCompressBinData(entries: CfbWriteEntry[]): void {
  const docInfo = entries.find((e) => e.data && e.path.toLowerCase() === "docinfo")?.data;
  const plain = docInfo && inflateRaw(docInfo);
  if (!plain) return;
  const noCompress = new Set<number>();
  const dv = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
  for (let pos = 0; pos + 4 <= plain.length; ) {
    const head = dv.getUint32(pos, true);
    pos += 4;
    let size = head >>> 20;
    if (size === 0xfff) {
      if (pos + 4 > plain.length) break;
      size = dv.getUint32(pos, true);
      pos += 4;
    }
    // HWPTAG_BIN_DATA: 속성 (u16 — 0~3 비트 종류: 1 포함 · 2 스토리지, 4~5 비트 압축) · 저장 id (u16)
    if ((head & 0x3ff) === 0x12 && size >= 4 && pos + 4 <= plain.length) {
      const attr = dv.getUint16(pos, true);
      const type = attr & 0xf;
      if ((type === 1 || type === 2) && ((attr >> 4) & 3) === 2) noCompress.add(dv.getUint16(pos + 2, true));
    }
    pos += size;
  }
  if (!noCompress.size) return;
  for (const e of entries) {
    const m = /^bindata\/bin([0-9a-f]{4})\./i.exec(e.path);
    if (!e.data || !m || !noCompress.has(parseInt(m[1], 16))) continue;
    const d = e.data;
    if (d.length < 40) continue;
    const out = inflateRaw(d);
    const tail = new DataView(d.buffer, d.byteOffset + d.length - 40, 40);
    if (out && tail.getUint32(16, true) === out.length && tail.getUint32(0, true) === crc32(out)) e.data = out.slice();
  }
}
