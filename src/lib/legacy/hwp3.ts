/**
 * 한글 97 이전 형식 (HWP 3.0, 파일 머리 "HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05") → HWPX (OWPML) 변환.
 *
 * 근거: 한컴 '한글 문서 파일 구조 3.0 / HWPML revision 1.2' I장, LibreOffice hwpfilter (구조 확인용 — 코드는 다시 구현,
 * 문자 표만 hwp3code.ts 에 옮김).
 * 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
 *
 * 옮기는 것: 문서 정보 (용지 크기 · 방향 · 여백 · 쪽 테두리 · 시작 쪽 번호), 문서 요약 (제목 등 → content.hpf),
 * 글꼴 (7개 언어), 스타일, 문단 모양 (정렬 · 여백 · 들여쓰기 · 줄 간격 · 문단 위아래 간격 · 탭 · 다단 · 문단 테두리/음영),
 * 글자 모양 (크기 · 글꼴 · 장평 · 자간 · 색 · 음영 · 기울임 · 굵게 · 밑줄 · 외곽선 · 그림자 · 위/아래첨자),
 * 쪽 · 단 나눔, 특수 문자 (탭 · 묶음/고정폭 빈칸 · 하이픈 · 날짜 · 개요 번호 · 글자 겹침의 글자 · 책갈피 ·
 * 자동 번호 · 새 번호 · 쪽 번호 위치 · 감추기), 표 (칸 · 병합 · 테두리 · 음영 · 대각선 · 칸 안 문단 · 캡션),
 * 글상자 · 버튼 (글이 든 사각형으로), 수식 (스크립트), 삽입 그림 (추가 정보 블록 #1 → BinData), 머리말 · 꼬리말, 각주 · 미주,
 * 그리기 개체 (선 · 사각형 · 타원 · 호 · 다각형 · 곡선 · 글상자 — 묶음은 한 묶음으로 펼침, 회전은 다각형으로), 선 (특수 문자 14).
 * 빼는 것: OLE 개체 · 연결 그림 (파일 밖 그림) · 숨은 설명 · 하이퍼텍스트 연결 · 메일 머지 · 차례 · 찾아보기 표시 · 상호 참조 ·
 * 그리기 개체의 무늬 · 비트맵 채우기 · 배경 그림 · 미리보기 (추가 정보 블록 #2).
 * 한컴오피스가 같은 HWP 3.0 파일을 HWPX 로 바꾼 결과 (rhwp 표본) 와 대조해 글 · 표 격자 · 칸 · 용지 · 모양을 맞췄다 (hwp3.test.ts).
 *
 * 문서 암호 (문서 정보 오프셋 96 ≠ 0) 풀기는 edwardkim/rhwp 의 crates/rhwp-password-crypto/src/lib.rs
 * (커밋 981ce66b4183b13c1a3b5907e04a8969c8c42034 — derive_hwp3_legacy_des_key · decrypt_hwp3_password_document ·
 * inflate_hwp3_raw_deflate) 를 TypeScript 로 옮긴 것이다 (DES 블록 암호 자체는 FIPS 46-3 표로 따로 구현). 그 부분의 고지:
 *
 *   MIT License
 *
 *   Copyright (c) 2025-2026 Edward Kim
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 */
import { makeEntry, writeZip, crc32, type ZipEntry } from "../../component/viewer/slide/zip";
import { CHOSEONG, EXTRA, EXTRA_RANGES, HHTG_KS, JAMO, JAMO_COMP, JONGSEONG, JOONGSEONG, OUTLINE_BULLETS, OUTLINE_NUMBER_TYPES } from "./hwp3code";

type Bytes = Uint8Array;

/** 옛 한글 바이너리 머리 앞부분 (3.0 은 "HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05") */
const SIGNATURE = "HWP Document File V";
/** 압축을 푼 본문이 이보다 크면 멈춘다 (망가진 파일 · 압축 폭탄) */
const MAX_INFLATED = 256 * 1024 * 1024;
/** 문단 리스트 겹침 한도 (표 안 표 …) */
const MAX_DEPTH = 64;

/**
 * 옛 한글 바이너리 (단일 파일, "HWP Document File V…") 인가.
 * 3.0 만이 아니라 1.x · 2.x 머리도 참이다 — hwp3ToHwpx 가 2.x 이하를 알맞은 말로 거절하게 하려고.
 * (HWP 5.0 은 OLE 복합 파일이라 여기에 걸리지 않는다.)
 */
/** 배열의 최댓값 · 최솟값 (Math.max(...a) 는 점이 아주 많으면 호출 인자 한도를 넘는다 — 검토 지적) */
function maxOf(a: readonly number[], init: number): number {
  let m = init;
  for (const v of a) if (v > m) m = v;
  return m;
}
function minOf(a: readonly number[], init: number): number {
  let m = init;
  for (const v of a) if (v < m) m = v;
  return m;
}

export function isHwp3(bytes: Uint8Array): boolean {
  if (bytes.length < 30) return false;
  for (let i = 0; i < SIGNATURE.length; i++) if (bytes[i] !== SIGNATURE.charCodeAt(i)) return false;
  const major = bytes[SIGNATURE.length];
  return major >= 0x30 && major <= 0x39;
}

// ───────────────────────── 바이트 읽기 ─────────────────────────

class Reader {
  constructor(
    readonly b: Bytes,
    public p = 0,
  ) {}
  need(n: number): void {
    if (n < 0 || this.p + n > this.b.length) throw new Error("HWP 3.0 문서가 잘렸거나 망가졌습니다.");
  }
  u8(): number {
    this.need(1);
    return this.b[this.p++];
  }
  i8(): number {
    return (this.u8() << 24) >> 24;
  }
  u16(): number {
    this.need(2);
    const v = this.b[this.p] | (this.b[this.p + 1] << 8);
    this.p += 2;
    return v;
  }
  i16(): number {
    return (this.u16() << 16) >> 16;
  }
  u32(): number {
    this.need(4);
    const b = this.b;
    const v = (b[this.p] | (b[this.p + 1] << 8) | (b[this.p + 2] << 16) | (b[this.p + 3] << 24)) >>> 0;
    this.p += 4;
    return v;
  }
  bytes(n: number): Bytes {
    this.need(n);
    const out = this.b.subarray(this.p, this.p + n);
    this.p += n;
    return out;
  }
  skip(n: number): void {
    this.need(n);
    this.p += n;
  }
  get left(): number {
    return this.b.length - this.p;
  }
}

const u16at = (b: Bytes, o: number): number => (o + 1 < b.length ? b[o] | (b[o + 1] << 8) : 0);
const u32at = (b: Bytes, o: number): number => (o + 3 < b.length ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : 0);

// ───────────────────────── raw deflate 풀기 ─────────────────────────
// 압축 영역 뒤에 CRC · 길이와 압축하지 않은 블록 #2 가 이어지므로, 압축 스트림이 끝난 자리를 알아야 해서 직접 푼다.

interface Huffman {
  count: Uint16Array;
  symbol: Uint16Array;
}

function huffman(lengths: ArrayLike<number>, n: number): Huffman {
  const count = new Uint16Array(16);
  const symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  const offs = new Uint16Array(16);
  for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
  for (let i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
  return { count, symbol };
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

let fixedTables: [Huffman, Huffman] | null = null;
function fixed(): [Huffman, Huffman] {
  if (!fixedTables) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144);
    l.fill(9, 144, 256);
    l.fill(7, 256, 280);
    l.fill(8, 280, 288);
    fixedTables = [huffman(l, 288), huffman(new Uint8Array(30).fill(5), 30)];
  }
  return fixedTables;
}

/** src[start..] 의 raw deflate 를 푼다. end = 압축 스트림 다음 바이트 자리 */
export function inflateRaw(src: Bytes, start: number, maxOut = MAX_INFLATED): { data: Bytes; end: number; ok: boolean } {
  let pos = start;
  let bitbuf = 0;
  let bitcnt = 0;
  let out = new Uint8Array(Math.min(maxOut, Math.max(4096, (src.length - start) * 4)));
  let len = 0;
  const bad = (): never => {
    throw new Error("압축된 본문을 풀 수 없습니다 (망가진 파일).");
  };
  const bits = (n: number): number => {
    while (bitcnt < n) {
      if (pos >= src.length) bad();
      bitbuf |= src[pos++] << bitcnt;
      bitcnt += 8;
    }
    const v = bitbuf & ((1 << n) - 1);
    bitbuf >>>= n;
    bitcnt -= n;
    return v;
  };
  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let l = 1; l < 16; l++) {
      if (bitcnt === 0) {
        if (pos >= src.length) bad();
        bitbuf = src[pos++];
        bitcnt = 8;
      }
      code |= bitbuf & 1;
      bitbuf >>>= 1;
      bitcnt--;
      const count = h.count[l];
      if (code - count < first) return h.symbol[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    return bad();
  };
  const room = (n: number) => {
    if (len + n <= out.length) return;
    if (len + n > maxOut) throw new Error("압축을 푼 본문이 너무 큽니다.");
    let size = out.length * 2;
    while (size < len + n) size *= 2;
    const next = new Uint8Array(Math.min(size, maxOut));
    next.set(out.subarray(0, len));
    out = next;
  };

  try {
    let last = 0;
    while (!last) {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitbuf = 0;
        bitcnt = 0;
        if (pos + 4 > src.length) bad();
        const n = src[pos] | (src[pos + 1] << 8);
        if ((n ^ 0xffff) !== (src[pos + 2] | (src[pos + 3] << 8))) bad();
        pos += 4;
        if (pos + n > src.length) bad();
        room(n);
        out.set(src.subarray(pos, pos + n), len);
        len += n;
        pos += n;
        continue;
      }
      let lit: Huffman;
      let dist: Huffman;
      if (type === 1) [lit, dist] = fixed();
      else if (type === 2) {
        const nlen = bits(5) + 257;
        const ndist = bits(5) + 1;
        const ncode = bits(4) + 4;
        if (nlen > 286 || ndist > 30) bad();
        const lengths = new Uint8Array(320);
        for (let i = 0; i < ncode; i++) lengths[CL_ORDER[i]] = bits(3);
        for (let i = ncode; i < 19; i++) lengths[CL_ORDER[i]] = 0;
        const lencode = huffman(lengths, 19);
        let i = 0;
        const all = new Uint8Array(nlen + ndist);
        while (i < nlen + ndist) {
          const sym = decode(lencode);
          if (sym < 16) all[i++] = sym;
          else {
            let v = 0;
            let rep: number;
            if (sym === 16) {
              if (i === 0) bad();
              v = all[i - 1];
              rep = 3 + bits(2);
            } else if (sym === 17) rep = 3 + bits(3);
            else rep = 11 + bits(7);
            if (i + rep > nlen + ndist) bad();
            while (rep--) all[i++] = v;
          }
        }
        if (all[256] === 0) bad();
        lit = huffman(all.subarray(0, nlen), nlen);
        dist = huffman(all.subarray(nlen), ndist);
      } else return bad();

      for (;;) {
        let sym = decode(lit);
        if (sym < 256) {
          room(1);
          out[len++] = sym;
        } else if (sym === 256) break;
        else {
          sym -= 257;
          if (sym >= 29) bad();
          const n = LEN_BASE[sym] + bits(LEN_EXTRA[sym]);
          const ds = decode(dist);
          if (ds >= 30) bad();
          const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
          if (d > len) bad();
          room(n);
          for (let k = 0; k < n; k++, len++) out[len] = out[len - d];
        }
      }
    }
  } catch {
    // 망가진 스트림: 그때까지 푼 만큼 돌려준다 (LibreOffice 도 앞부분은 읽는다)
    return { data: out.subarray(0, len), end: pos, ok: false };
  }
  return { data: out.subarray(0, len), end: pos, ok: true };
}

// ───────────────────────── 문자 변환 ─────────────────────────

const ksDecoder = new TextDecoder("euc-kr");
const ksCache = new Map<number, string | null>();

/** KS X 1001 두 바이트 → 글자 (없으면 null) */
function ksChar(code: number): string | null {
  let s = ksCache.get(code);
  if (s === undefined) {
    const hi = code >> 8;
    const lo = code & 0xff;
    s = null;
    if (hi >= 0xa1 && hi <= 0xfe && lo >= 0xa1 && lo <= 0xfe) {
      const d = ksDecoder.decode(new Uint8Array([hi, lo]));
      if (d.length === 1 && d !== "�") s = d;
    }
    ksCache.set(code, s);
  }
  return s;
}

const NONE = "□"; // □ — 대응이 없는 글자

/** 현대 첫소리 (U+1100~1112) · 끝소리 (U+11A8~11C2) → 호환 자모 */
const COMPAT_CHO = [0x3131, 0x3132, 0x3134, 0x3137, 0x3138, 0x3139, 0x3141, 0x3142, 0x3143, 0x3145, 0x3146, 0x3147, 0x3148, 0x3149, 0x314a, 0x314b, 0x314c, 0x314d, 0x314e];
const COMPAT_JONG = [
  0x3131, 0x3132, 0x3133, 0x3134, 0x3135, 0x3136, 0x3137, 0x3139, 0x313a, 0x313b, 0x313c, 0x313d, 0x313e, 0x313f, 0x3140, 0x3141, 0x3142, 0x3144, 0x3145, 0x3146, 0x3147, 0x3148, 0x314a,
  0x314b, 0x314c, 0x314d, 0x314e,
];
function compat(c: number): number {
  if (c >= 0x1100 && c <= 0x1112) return COMPAT_CHO[c - 0x1100];
  if (c >= 0x1161 && c <= 0x1175) return 0x314f + c - 0x1161;
  if (c >= 0x11a8 && c <= 0x11c2) return COMPAT_JONG[c - 0x11a8];
  return c;
}

/** 조합형 한글 (최상위 비트 1) */
function hangul(ch: number): string | null {
  if (ch === 0xd3c5) return "한"; // 한컴 전용 '한'
  const cho = (ch >> 10) & 31;
  const jung = (ch >> 5) & 31;
  const jong = ch & 31;
  const str = (...codes: number[]) => String.fromCharCode(...codes.filter((c) => c > 0));
  if (jung < 2) {
    // 자모 · 옛한글 조합 영역
    if (jung === 0 && ch < 0xa414) return str(JAMO[cho * 32 + jong] ?? 0) || null;
    const k = cho * 32 + jong - 308;
    if (k >= 0 && k * 4 < JAMO_COMP.length) {
      const n = JAMO_COMP[k * 4];
      return str(...JAMO_COMP.slice(k * 4 + 1, k * 4 + 1 + n)) || null;
    }
    return null;
  }
  // 낱자 하나는 (한컴 변환처럼) 호환 자모로 — 첫가끝 자모는 혼자 놓이면 제대로 안 보인다
  if (cho === 1 && jong === 1) return str(compat(JOONGSEONG[jung])) || null; // 홀소리 하나
  if (jung === 2 && jong === 1) return str(compat(CHOSEONG[cho])) || null; // 닿소리 하나
  if (cho === 1 && jung === 2) return str(compat(JONGSEONG[jong])) || null; // 받침 하나
  const old =
    cho > 20 || cho === 0 || cho === 1 || jung === 2 || jung === 17 || jung === 24 || jung === 25 || jung > 29 || jong === 0 || jong === 18 || jong > 29;
  if (old) {
    // 현대 한글 음절로 못 만드는 조합 → 첫가끝 자모를 늘어놓는다
    return str(cho !== 1 ? CHOSEONG[cho] : 0, jung > 2 ? JOONGSEONG[jung] : 0, jong !== 1 ? JONGSEONG[jong] : 0) || null;
  }
  const c = cho - 2;
  const v = jung - (jung < 8 ? 3 : jung < 16 ? 5 : jung < 24 ? 7 : 9);
  const t = jong - (jong > 18 ? 2 : 1);
  return String.fromCharCode(0xac00 + c * 588 + v * 28 + t);
}

/**
 * 한컴 변환 (HWP 3.0 → HWPX) 이 KS X 1001 표준 대응과 다르게 바꾸는 기호 — 한컴 결과를 따른다.
 * 0xA1AD: U+223C 대신 전각 물결 U+FF5E (rhwp 표본 3개에서 17자), 0xA2C1: U+2299 대신 ◉ U+25C9 (표본 1개에서 2자)
 */
const KS_OVERRIDE = new Map<number, string>([
  [0xa1ad, "～"],
  [0xa2c1, "◉"],
]);

/** 선 그리기 글자 (0x3013 부터 11개씩 7벌) → 상자 그리기 글자 */
const LINE_CHARS = "┌┬┐├┼┤└┴┘─│";

/** 한글 내부 코드 (hchar) 한 글자 → 문자열 (옛한글은 여러 자모). 대응이 없으면 □ */
export function hwp3CharToString(ch: number): string {
  return charOrNull(ch) ?? NONE;
}

/** 대응이 없으면 null */
function charOrNull(ch: number): string | null {
  if (ch < 0x80) return String.fromCharCode(ch);
  const extra = EXTRA.get(ch);
  if (extra !== undefined) return String.fromCharCode(extra);
  for (const [from, to, base] of EXTRA_RANGES) if (ch >= from && ch <= to) return String.fromCharCode(base + ch - from);
  if (ch & 0x8000) return hangul(ch);
  if ((ch & 0x4000) === 0x4000) {
    // 한자: 0x4000 + KS X 1001 한자 순번 (4888자)
    const idx = ch - 0x4000;
    if (idx >= 4888) return null;
    return ksChar(((Math.floor(idx / 94) + 0xca) << 8) | ((idx % 94) + 0xa1));
  }
  if (ch >= 0x3013 && ch < 0x3013 + 77) return LINE_CHARS[(ch - 0x3013) % 11];
  if (ch >= 0x2f00 && ch <= 0x2f6f && (ch & 0x0f) < 9) {
    // 글머리표: 16개씩 묶음, 앞 6개는 빈 모양 · 뒤는 채운 모양
    const bases = [0xa1e0, 0xa1db, 0xa1de, 0xa1e2, 0xa1e4, 0xa2b7, 0xa2b9];
    const base = bases[Math.min(6, (ch - 0x2f00) >> 4)];
    return ksChar((ch & 0x0f) < 6 ? base : base + 1);
  }
  // 그 밖의 특수 문자 → KS X 1001 기호
  const row = ch >> 8;
  if (row === 0x1f) {
    // 일본 가나
    let lo = ch & 0xff;
    let hi = 0xaa;
    if (lo >= 0x60) {
      hi++;
      lo -= 0x60;
    }
    return ksChar((hi << 8) | (lo + 0xa0));
  }
  if (row < 0x34 || row >= 0x38) return null;
  if (ch >= 0x37c0) {
    if (ch <= 0x37c5) return "한글과컴퓨터"[ch - 0x37c0];
    const ks = HHTG_KS[ch - 0x37c0];
    return ks === 0xa1a1 ? null : ksChar(ks);
  }
  const k = ch - 0x3400;
  let hi = Math.floor(k / 0x60) + 0xa1;
  if (hi === 0xaa) hi += 2;
  const ks = (hi << 8) | ((k % 0x60) + 0xa0);
  return KS_OVERRIDE.get(ks) ?? ksChar(ks);
}

/** kchar 문자열 (상용 조합형 바이트, 0 으로 끝남) */
function kstr(b: Bytes): string {
  let s = "";
  for (let i = 0; i < b.length && b[i]; i++) {
    if (b[i] < 127) s += String.fromCharCode(b[i]);
    else {
      if (i + 1 >= b.length || !b[i + 1]) break;
      s += hwp3CharToString((b[i] << 8) | b[i + 1]);
      i++;
    }
  }
  return s;
}

/** hchar 문자열 (0 으로 끝남) */
function hstr(b: Bytes): string {
  let s = "";
  for (let i = 0; i + 1 < b.length; i += 2) {
    const ch = b[i] | (b[i + 1] << 8);
    if (!ch) break;
    s += ch < 32 ? " " : hwp3CharToString(ch);
  }
  return s;
}

// ───────────────────────── 문서 모델 ─────────────────────────

interface CharShape {
  size: number;
  font: number[];
  ratio: number[];
  space: number[];
  shadeColor: number;
  color: number;
  shade: number;
  attr: number;
}

interface Tab {
  type: number;
  dot: number;
  pos: number;
}

interface ParaShape {
  left: number;
  right: number;
  indent: number;
  lineSpacing: number;
  after: number;
  align: number;
  tabs: Tab[];
  cols: number;
  colSep: number;
  colGap: number;
  shade: number;
  border: number;
  connect: number;
  before: number;
}

interface Cell {
  color: number;
  x: number;
  y: number;
  w: number;
  h: number;
  vcenter: number;
  lines: number[];
  shade: number;
  diagonal: number;
  paras: Para[];
}

interface Box {
  anchor: number;
  flow: number;
  xpos: number;
  ypos: number;
  margin: number[];
  width: number;
  height: number;
  capPos: number;
  kind: number;
  cells: Cell[];
  caption: Para[];
}

interface Picture {
  anchor: number;
  flow: number;
  xpos: number;
  ypos: number;
  option: number;
  margin: number[];
  width: number;
  height: number;
  capPos: number;
  type: number;
  name: Bytes;
  effect: number[];
  caption: Para[];
  /** 그리기 개체 (그림 종류 3) — 묶음을 풀어 틀 기준 위치로 늘어놓은 것 */
  draw: DrawShape[];
}

/** 그리기 개체 하나 (단위 hunit, 틀 원점 기준) */
interface DrawShape {
  type: number;
  x: number;
  y: number;
  w: number;
  h: number;
  flip: number;
  lineStyle: number;
  endArrow: number;
  startArrow: number;
  lineColor: number;
  lineWidth: number;
  fillColor: number;
  flag: number;
  /** 그러데이션 [시작색, 끝색, 종류, 각도] */
  gradation: number[] | null;
  /** 회전된 개체의 평행사변형 세 점 (개체 원점 기준) */
  parall: number[] | null;
  /** 다각형 · 곡선 점 (개체 원점 기준, x y 차례) */
  points: number[];
  paras: Para[];
  hmargin: number;
  vmargin: number;
  /** 채우기 색을 바로 줄 때 (#RRGGBB) */
  fill?: string;
  /** 선 색을 바로 줄 때 (#RRGGBB) */
  lineHex?: string;
}

type Item = { cs: CharShape } & (
  | { k: "text"; s: string }
  | { k: "tab"; width: number; dot: number }
  | { k: "nbsp" }
  | { k: "fwsp" }
  | { k: "hyphen" }
  | { k: "box"; box: Box }
  | { k: "pic"; pic: Picture }
  | { k: "line"; anchor: number; xpos: number; ypos: number; pts: number[]; width: number; color: number }
  | { k: "hf"; footer: boolean; apply: number; paras: Para[] }
  | { k: "note"; endnote: boolean; number: number; paras: Para[] }
  | { k: "autonum"; type: number; number: number }
  | { k: "newnum"; type: number; number: number }
  | { k: "pagenum"; where: number; shape: number }
  | { k: "hide"; what: number }
  | { k: "bookmark"; name: string }
);

interface Para {
  shape: ParaShape;
  cs: CharShape;
  style: number;
  /** 0 = 없음, 1 = 단 나눔, 2 = 쪽 나눔 (앞에서) */
  breakBefore: number;
  items: Item[];
}

interface Hwp3Doc {
  paperWidth: number;
  paperHeight: number;
  landscape: boolean;
  margin: { top: number; bottom: number; left: number; right: number; header: number; footer: number; gutter: number };
  startPage: number;
  footnoteStart: number;
  borderMargin: number[];
  borderLine: number;
  hideEmptyLine: boolean;
  summary: { title: string; subject: string; author: string; date: string; keywords: string; etc: string };
  fonts: string[][];
  styles: { name: string; cs: CharShape; ps: ParaShape }[];
  paras: Para[];
  pictures: Map<string, { format: string; data: Bytes }>;
  pictureOrder: string[];
  compressed: boolean;
  crcOk: boolean | null;
  unmapped: Map<number, number>;
  /** 본문을 끝까지 읽었나 (아니면 앞부분만) */
  complete: boolean;
}

// ───────────────────────── 읽기 ─────────────────────────

function readCharShape(r: Reader): CharShape {
  const size = r.u16();
  const font = Array.from(r.bytes(7));
  const ratio = Array.from(r.bytes(7));
  const space = Array.from(r.bytes(7), (v) => (v << 24) >> 24);
  const shadeColor = r.u8();
  const color = r.u8();
  const shade = r.u8();
  const attr = r.u8();
  r.skip(4);
  return { size, font, ratio, space, shadeColor, color, shade, attr };
}

function readParaShape(r: Reader): ParaShape {
  const left = r.u16();
  const right = r.u16();
  const indent = r.i16();
  const lineSpacing = r.u16();
  const after = r.u16();
  r.u8(); // 낱말 간격
  const align = r.u8();
  const raw: Tab[] = [];
  for (let i = 0; i < 40; i++) raw.push({ type: r.u8(), dot: r.u8(), pos: r.u16() });
  const cols = r.u8();
  const colSep = r.u8();
  const colGap = r.u16();
  r.skip(4);
  const shade = r.u8();
  const border = r.u8();
  const connect = r.u8();
  const before = r.u16();
  r.skip(2);
  // 마지막 탭 칸의 종류가 0 이 아니면 탭이 설정된 것 (LibreOffice 와 같은 해석)
  const tabs: Tab[] = [];
  if (raw[39].type) {
    for (let i = 0; i < 39; i++) {
      if (i > 0 && raw[i].pos === 0) break;
      tabs.push(raw[i]);
    }
  }
  return { left, right, indent, lineSpacing, after, align, tabs, cols, colSep, colGap, shade, border, connect, before };
}

const DEFAULT_CS: CharShape = { size: 250, font: [0, 0, 0, 0, 0, 0, 0], ratio: [100, 100, 100, 100, 100, 100, 100], space: [0, 0, 0, 0, 0, 0, 0], shadeColor: 0, color: 0, shade: 0, attr: 0 };
const DEFAULT_PS: ParaShape = { left: 0, right: 0, indent: 0, lineSpacing: 160, after: 0, align: 0, tabs: [], cols: 1, colSep: 0, colGap: 0, shade: 0, border: 0, connect: 0, before: 0 };

/** 특수 문자 한 글자의 hchar 칸 수 (글자 모양 위치 세기용) */
const WSIZE = [1, 4, 4, 4, 4, 4, 4, 42, 48, 4, 4, 4, 4, 1, 4, 4, 4, 4, 4, 4, 4, 4, 12, 5, 3, 3, 123, 4, 32, 4, 2, 2];

const WEEK_KO = "일월화수목금토";
const WEEK_HANJA = "日月火水木金土";
const MONTH_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEK_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** 날짜 형식 문자열 + [년, 월, 요일, 일, 시, 분] → 글 */
function formatDate(fmt: string, d: number[]): string {
  const [year, month, week, day, hour, min] = d;
  const f = fmt || "1년 2월 3일";
  let out = "";
  let pad = false;
  for (let i = 0; i < f.length && out.length < 80; i++) {
    const c = f[i];
    const num = (n: number, width = 0) => String(n).padStart(pad ? 2 : width, "0");
    const zero = c === "0";
    switch (c) {
      case "0":
        break;
      case "1":
        out += num(year, 4);
        break;
      case "!":
        out += num(year % 100);
        break;
      case "2":
        out += num(month);
        break;
      case "@":
        out += MONTH_EN[(month + 11) % 12].slice(0, 3) + ".";
        break;
      case "*":
        out += MONTH_EN[(month + 11) % 12];
        break;
      case "3":
        out += num(day);
        break;
      case "#":
        out += day + (["th", "st", "nd", "rd"][day % 10] ?? "th");
        break;
      case "4":
        out += num(hour > 12 ? hour - 12 : hour);
        break;
      case "$":
        out += num(hour);
        break;
      case "5":
      case "%":
        out += num(min);
        break;
      case "6":
        out += WEEK_KO[((week % 7) + 7) % 7];
        break;
      case "^":
        out += WEEK_EN[((week % 7) + 7) % 7].slice(0, 3) + ".";
        break;
      case "_":
        out += WEEK_EN[((week % 7) + 7) % 7];
        break;
      case "7":
        out += hour >= 12 ? "오후" : "오전";
        break;
      case "&":
        out += hour >= 12 ? "p.m." : "a.m.";
        break;
      case "+":
        out += hour >= 12 ? "P.M." : "A.M.";
        break;
      case "8":
      case "9":
        break;
      case "~":
        if (f[i + 1] === "6") out += WEEK_HANJA[((week % 7) + 7) % 7];
        else if (f[i + 1] === "7") out += hour >= 12 ? "午後" : "午前";
        if (i + 1 < f.length) i++;
        break;
      case "\\":
        if (i + 1 < f.length) out += f[++i];
        break;
      default:
        out += c;
    }
    pad = zero;
  }
  return out;
}

function roman(n: number): string {
  if (n < 1 || n > 3999) return String(n);
  const t: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let s = "";
  for (const [v, r] of t) while (n >= v) (s += r), (n -= v);
  return s;
}

/** 개요 번호의 한글 (가나다 · ㄱㄴㄷ) — 조합형 코드를 만든다 */
function outlineHangul(num: number, jaso: boolean): string {
  const init = [0x88, 0x90, 0x94, 0x9c, 0xa0, 0xa4, 0xac, 0xb4, 0xb8, 0xc0, 0xc4, 0xc8, 0xcc, 0xd0];
  const jung = [3, 5, 7, 11, 13, 19, 20, 26, 27, 29, 30];
  const jung2 = [3, 7, 13, 20, 27, 29, 30];
  if (num < 0) num = 0;
  if (jaso) {
    num %= 14 + jung.length;
    return hwp3CharToString(num < 14 ? (init[num] << 8) | 0x41 : (jung[num - 14] << 5) | 0x8401);
  }
  if (num < 14) return hwp3CharToString((init[num] << 8) | 0x61);
  const j = Math.floor(num / 14) % jung2.length;
  return hwp3CharToString((init[num % 14] << 8) | (jung2[j] << 5) | 1);
}

/** 개요 모양/번호 (특수 문자 28) → 글 */
function outlineText(kind: number, shape: number, level: number, numbers: number[], user: number[], deco: number[][]): string {
  if (kind !== 1 || level > 6) return "";
  const n = (i: number) => Math.max(1, numbers[i] ?? 1);
  const seq = (upTo: number, dropLastDot: boolean) => {
    let s = "";
    for (let i = 0; i <= upTo; i++) s += n(i) + (dropLastDot && i && i === upTo ? "" : ".");
    return s;
  };
  if (shape === 1 || shape === 2) return seq(level, shape === 2);
  if (shape >= 3 && shape <= 5) {
    const fmt = OUTLINE_NUMBER_TYPES[shape - 3][level];
    const num = n(level);
    let s = fmt & 0x40 ? "(" : "";
    if (fmt & 0x20) s += num;
    else if (fmt & 0x03) s += fmt & 0x01 ? roman(num).toUpperCase() : roman(num);
    else if (fmt & 0x04) s += String.fromCharCode(65 + ((num - 1) % 26));
    else if (fmt & 0x08) s += String.fromCharCode(97 + ((num - 1) % 26));
    else if (fmt & 0x10) s += outlineHangul((num - 1) % 26, false);
    return s + (fmt & 0x80 ? ")" : ".");
  }
  if (shape >= 129 && shape <= 133) {
    const c = OUTLINE_BULLETS[shape - 129][level];
    return c ? hwp3CharToString(c) : "";
  }
  if (shape === 0 || shape === 128) {
    const ch = (c: number) => (c ? hwp3CharToString(c) : "");
    const num = numbers[level] ?? 1;
    let s = ch(deco[level]?.[0] ?? 0);
    const u = user[level] ?? 0;
    switch (u) {
      case 0:
      case 7:
        s += num;
        break;
      case 1:
        s += roman(num).toUpperCase();
        break;
      case 2:
        s += roman(num);
        break;
      case 3:
        s += String.fromCharCode(64 + Math.max(1, num));
        break;
      case 4:
        s += String.fromCharCode(96 + Math.max(1, num));
        break;
      case 5:
        s += outlineHangul(num - 1, false);
        break;
      case 6:
        s += outlineHangul(num - 1, true);
        break;
      case 8:
        s += hwp3CharToString(0x2e00 + num);
        break;
      case 9:
        s += hwp3CharToString(0x2c20 + num);
        break;
      case 10:
        s += hwp3CharToString(0x2c50 + num - 1);
        break;
      case 11:
        s += hwp3CharToString(0x2c40 + num - 1);
        break;
      case 12:
        for (let i = 0; i <= level; i++) s += n(i) + ((i && i === level) || (i === level && deco[level]?.[1]) ? "" : ".");
        break;
      case 128:
        break;
      default:
        s += ch(u);
    }
    return s + ch(deco[level]?.[1] ?? 0);
  }
  return "";
}

class Parser {
  depth = 0;
  inHeader = false;
  lastShape: ParaShape = DEFAULT_PS;
  readonly today = new Date();
  /** 최상위 문단 리스트 (망가진 파일에서 읽다 멈춰도 앞부분을 쓰려고 바로 여기에 쌓는다) */
  top: Para[] = [];
  /** 유니코드로 못 바꾼 글자 코드 → 개수 (진단용) */
  unmapped = new Map<number, number>();

  constructor(readonly r: Reader) {}

  /** 문단 리스트 (빈 문단까지) */
  paraList(): Para[] {
    if (++this.depth > MAX_DEPTH) throw new Error("HWP 3.0 문서의 겹친 구조가 너무 깊습니다.");
    const list: Para[] = [];
    if (this.depth === 1) this.top = list;
    let prevFlag = 0;
    for (;;) {
      const p = this.para(list.length ? list[list.length - 1].shape : null);
      if (!p) break;
      // 쪽 · 단 나눔 표시는 앞 문단에 저장돼 있다 (LibreOffice 와 같은 해석)
      let flag = p.flag;
      if (!(flag & 0x04)) [flag, prevFlag] = [prevFlag, flag];
      p.para.breakBefore = flag & 0x06 ? 2 : flag & 0x01 ? 1 : 0;
      list.push(p.para);
    }
    this.depth--;
    return list;
  }

  para(prev: ParaShape | null): { para: Para; flag: number } | null {
    const r = this.r;
    const reuse = r.u8();
    const nch = r.u16();
    const nline = r.u16();
    const containCs = r.u8();
    const flag = r.u8();
    r.u32(); // 특수 문자 플래그
    const style = r.u8();
    const cs = readCharShape(r);
    let shape = prev ?? this.lastShape;
    if (nch && !reuse) shape = readParaShape(r);
    if (nch) this.lastShape = shape;
    r.skip(nline * 14);
    if (!nch) return null;
    const shapes: CharShape[] = [];
    if (containCs) {
      for (let i = 0; i < nch; i++) {
        const same = r.u8();
        shapes.push(!same ? readCharShape(r) : i ? shapes[i - 1] : cs);
      }
    }
    const items: Item[] = [];
    const para: Para = { shape, cs, style, breakBefore: 0, items };
    let pos = 0;
    while (pos < nch) {
      const at = containCs ? (shapes[pos] ?? cs) : cs;
      const ch = r.u16();
      if (ch === 13) {
        para.cs = at;
        break;
      }
      if (ch >= 32) {
        let s = charOrNull(ch);
        if (s === null) {
          this.unmapped.set(ch, (this.unmapped.get(ch) ?? 0) + 1);
          s = NONE;
        }
        items.push({ cs: at, k: "text", s });
        pos++;
        continue;
      }
      const item = this.special(ch, at);
      if (item) items.push(item);
      pos += WSIZE[ch];
    }
    return { para, flag };
  }

  /** 끝에 같은 코드가 한 번 더 오는지 */
  close(ch: number): void {
    if (this.r.u16() !== ch) throw new Error("HWP 3.0 문서의 특수 문자 구조가 맞지 않습니다.");
  }

  /** 식별 정보 (hchar · dword · hchar) 의 나머지 */
  ident(ch: number): void {
    this.r.u32();
    this.close(ch);
  }

  special(ch: number, cs: CharShape): Item | null {
    const r = this.r;
    switch (ch) {
      case 5: {
        // 필드 코드: 둘러싼 글이 결과라서 코드만 건너뛴다
        const n = r.u32();
        this.close(ch);
        r.skip(n);
        return null;
      }
      case 6: {
        const n = r.u32();
        this.close(ch);
        const body = r.bytes(n);
        return { cs, k: "bookmark", name: hstr(body.subarray(0, 32)) };
      }
      case 7: {
        const fmt = hstr(r.bytes(80));
        this.close(ch);
        const t = this.today;
        return { cs, k: "text", s: formatDate(fmt, [t.getFullYear(), t.getMonth() + 1, t.getDay(), t.getDate(), t.getHours(), t.getMinutes()]) };
      }
      case 8: {
        const fmt = hstr(r.bytes(80));
        const d = [r.u16(), r.u16(), r.u16(), r.u16(), r.u16(), r.u16()];
        this.close(ch);
        return { cs, k: "text", s: formatDate(fmt, d) };
      }
      case 9: {
        const width = r.u16();
        const dot = r.u16();
        this.close(ch);
        return { cs, k: "tab", width, dot };
      }
      case 10:
        return this.textBox(cs);
      case 11:
        return this.picture(cs);
      case 14: {
        // 선: 기준 위치 · 가로 · 세로 위치 · 시작 · 끝 좌표 · 굵기 · 색
        this.ident(ch);
        const info = r.bytes(84);
        if (u16at(info, 16) !== 14) throw new Error("HWP 3.0 문서의 특수 문자 구조가 맞지 않습니다.");
        const pts = [70, 72, 74, 76].map((o) => u16at(info, o));
        return { cs, k: "line", anchor: info[8], xpos: u16at(info, 10), ypos: u16at(info, 12), pts, width: u16at(info, 78), color: u16at(info, 82) };
      }
      case 15:
        this.ident(ch);
        r.skip(8);
        this.paraList();
        return null;
      case 16: {
        this.ident(ch);
        r.skip(8);
        const footer = r.u8() === 1;
        const apply = r.u8();
        const nested = this.inHeader;
        this.inHeader = true;
        try {
          const paras = this.paraList();
          // 머리말 안 머리말은 버린다
          return nested ? null : { cs, k: "hf", footer, apply, paras };
        } finally {
          this.inHeader = nested;
        }
      }
      case 17: {
        this.ident(ch);
        r.skip(8);
        const number = r.u16();
        const endnote = r.u16() === 1;
        r.u16();
        return { cs, k: "note", endnote, number, paras: this.paraList() };
      }
      case 18:
      case 19:
      case 20:
      case 21: {
        const a = r.u16();
        const b = r.u16();
        this.close(ch);
        if (ch === 18) return { cs, k: "autonum", type: a, number: b };
        if (ch === 19) return { cs, k: "newnum", type: a, number: b };
        if (ch === 20) return { cs, k: "pagenum", where: a, shape: b };
        return a === 1 ? { cs, k: "hide", what: b } : null;
      }
      case 22:
        r.skip(20);
        this.close(ch);
        return null;
      case 23: {
        const s = [r.u16(), r.u16(), r.u16()].filter((c) => c >= 32).map(hwp3CharToString).join("");
        this.close(ch);
        return s ? { cs, k: "text", s } : null;
      }
      case 24:
        r.u16();
        this.close(ch);
        return { cs, k: "hyphen" };
      case 25:
        r.u16();
        this.close(ch);
        return null;
      case 26:
        r.skip(242);
        this.close(ch);
        return null;
      case 28: {
        const kind = r.u16();
        const shape = r.u8();
        const level = r.u8();
        const numbers = Array.from({ length: 7 }, () => r.u16());
        const user = Array.from({ length: 7 }, () => r.u16());
        const deco = Array.from({ length: 7 }, () => [r.u16(), r.u16()]);
        this.close(ch);
        const s = outlineText(kind, shape, level, numbers, user, deco);
        return s ? { cs, k: "text", s: s + " " } : null;
      }
      case 30:
        this.close(ch);
        return { cs, k: "nbsp" };
      case 31:
        this.close(ch);
        return { cs, k: "fwsp" };
      default: {
        // 예약 · 모르는 특수 문자: 코드 · 길이 · 코드 · 자료 규약으로 건너뛴다
        const n = r.u32();
        this.close(ch);
        r.skip(n);
        return null;
      }
    }
  }

  textBox(cs: CharShape): Item | null {
    const r = this.r;
    this.ident(10);
    r.skip(8);
    const anchor = r.u8();
    const flow = r.u8();
    const xpos = r.i16();
    const ypos = r.i16();
    r.u16(); // 기타 옵션
    this.close(10);
    const margin = Array.from({ length: 12 }, () => r.u16());
    const width = r.u16();
    const height = r.u16();
    r.skip(4 + 2 + 4 + 2 + 4); // 캡션 크기 · 전체 크기 · 캡션 여백 · 위치 종류 등
    r.skip(8); // 박스 위치 · 쪽 번호 · 보이기
    const capPos = r.u16();
    r.skip(2 + 2 + 2); // 박스 번호 · 예약 · 표 ID
    const kind = r.u16();
    const ncell = r.u16();
    r.u16(); // 보호
    if (ncell === 0) throw new Error("HWP 3.0 문서의 표 구조가 맞지 않습니다.");
    r.need(ncell * 27);
    const cells: Cell[] = [];
    for (let i = 0; i < ncell; i++) {
      r.skip(2);
      const color = r.u16();
      const x = r.u16();
      const y = r.u16();
      const w = r.u16();
      const h = r.u16();
      r.skip(4 + 3);
      const vcenter = r.u8();
      const lines = Array.from(r.bytes(4));
      const shade = r.u8();
      const diagonal = r.u8();
      r.u8();
      cells.push({ color, x, y, w, h, vcenter, lines, shade, diagonal, paras: [] });
    }
    for (const c of cells) c.paras = this.paraList();
    const caption = this.paraList();
    return { cs, k: "box", box: { anchor, flow, xpos, ypos, margin, width, height, capPos, kind, cells, caption } };
  }

  picture(cs: CharShape): Item | null {
    const r = this.r;
    this.ident(11);
    const follow = r.u32();
    r.skip(4);
    const anchor = r.u8();
    const flow = r.u8();
    const xpos = r.i16();
    const ypos = r.i16();
    const option = r.u16();
    this.close(11);
    const margin = Array.from({ length: 12 }, () => r.u16());
    const width = r.u16();
    const height = r.u16();
    r.skip(6 + 4 + 2 + 4 + 8); // 캡션 크기 · 전체 크기 · 캡션 여백 · 위치 종류 · 박스 위치 · 쪽 · 보이기
    const capPos = r.u16();
    r.u16(); // 박스 번호
    const type = r.u8();
    r.skip(8); // 건너뜀 · 확대 비율
    const name = r.bytes(256);
    const effect = [r.i8(), r.i8(), r.u8()];
    r.skip(6);
    const extra = r.bytes(follow);
    const draw = type === 3 ? this.drawing(extra) : [];
    const caption = this.paraList();
    return { cs, k: "pic", pic: { anchor, flow, xpos, ypos, option, margin, width, height, capPos, type, name, effect, caption, draw } };
  }

  /** 안쪽 바이트의 문단 리스트 (그리기 글상자) */
  subParas(data: Bytes): Para[] {
    const sub = new Parser(new Reader(data));
    sub.depth = this.depth;
    sub.inHeader = this.inHeader;
    sub.lastShape = this.lastShape;
    sub.unmapped = this.unmapped;
    return sub.paraList();
  }

  /** 그리기 개체 블록: 틀 머리 → 개체들 (전위 순회) */
  drawing(data: Bytes): DrawShape[] {
    const out: DrawShape[] = [];
    try {
      const d = new Reader(data);
      const size = d.u32();
      if (size < 24) return out;
      d.skip(size); // zorder · 개체 수 · 차지 영역 (· 하이퍼텍스트)
      this.drawObjects(d, out, 0);
    } catch {
      // 망가진 개체부터는 버리고 앞에서 읽은 것만 쓴다
    }
    return out;
  }

  drawObjects(d: Reader, out: DrawShape[], depth: number): void {
    if (depth > MAX_DEPTH) throw new Error("그리기 개체가 너무 깊게 묶였습니다.");
    for (let guard = 0; guard < 100000; guard++) {
      const size = d.u32();
      if (size < 88) throw new Error("그리기 개체 머리가 맞지 않습니다.");
      const headStart = d.p;
      d.need(size);
      const type = d.u16();
      const link = d.u16();
      d.skip(8); // 묶음 기준 상대 위치 — 아래 틀 기준 절대 위치를 쓴다
      const w = d.u32() | 0;
      const h = d.u32() | 0;
      const x = d.u32() | 0;
      const y = d.u32() | 0;
      d.skip(16); // 차지 영역
      const lineStyle = d.u32();
      const endArrow = d.u32();
      const startArrow = d.u32();
      const lineColor = d.u32();
      const lineWidth = d.u32() | 0;
      const fillColor = d.u32();
      d.skip(8); // 무늬 종류 · 색
      const hmargin = d.u32() | 0;
      const vmargin = d.u32() | 0;
      const flag = d.u32();
      let used = 88;
      let parall: number[] | null = null;
      let gradation: number[] | null = null;
      if (size >= used + 32 && flag & 0x20000) {
        d.skip(8);
        parall = Array.from({ length: 6 }, () => d.u32() | 0);
        used += 32;
      }
      if (size >= used + 28 && flag & 0x10000) {
        gradation = [d.u32(), d.u32(), d.u32(), d.u32()];
        d.skip(12);
        used += 28;
      }
      if (size >= used + 278 && flag & 0x40000) {
        d.skip(278);
        used += 278;
      }
      let paras: Para[] = [];
      if (size > used && flag & 0x80000) {
        // 글상자로 만든 개체: 머리 안에 문단 리스트
        d.p = headStart + used + (size - used >= 8 ? 8 : 0);
        const sub = new Parser(d);
        sub.depth = this.depth;
        sub.unmapped = this.unmapped;
        sub.lastShape = this.lastShape;
        try {
          paras = sub.paraList();
        } catch {
          paras = [];
        }
        d.p = Math.max(d.p, headStart + size);
      } else d.p = headStart + size;
      // 세부 정보 1 · 2 (길이 + 내용)
      const info1 = d.bytes(d.u32());
      const info2 = d.bytes(d.u32());
      const flip = type === 1 || type === 4 ? u32at(info1, 0) : 0;
      let points: number[] = [];
      if (type === 5 || type === 7 || type === 10) {
        const n = Math.min(u32at(info1, 0), Math.floor(info2.length / 8));
        for (let i = 0; i < n * 2; i++) points.push(u32at(info2, i * 4) | 0);
      }
      if (type === 6) paras = [...paras, ...this.subParas(info2)];
      if (type !== 0) out.push({ type, x, y, w, h, flip, lineStyle, endArrow, startArrow, lineColor, lineWidth, fillColor, flag, gradation, parall, points, paras, hmargin, vmargin });
      if (link & 2) this.drawObjects(d, out, depth + 1);
      if (!(link & 1)) return;
    }
  }
}

// ───────────────────────── 문서 암호 (rhwp-password-crypto 를 옮김 — 파일 머리의 고지) ─────────────────────────
//
// 암호 문서는 문서 정보 오프셋 96 (u16) 이 0 이 아니고 (rhwp 가 쓸 때는 2), 압축 칸 (오프셋 124) 이 켜져 있다.
// 머리 (30) · 문서 정보 (128) · 문서 요약 (1008) · 정보 블록 (오프셋 126 의 길이) 은 평문이고, 그 뒤 끝까지가 DES-ECB 암호문이다.
// 풀면 raw deflate 스트림 + CRC32 (u32) + 풀린 길이 (u32) 가 나오고, 풀린 것의 앞 256 바이트는 암호 확인 블록,
// 나머지가 보통 문서의 본문 (글꼴 목록부터) 이다. 암호 확인은 deflate 가 끝까지 풀리고 CRC · 길이가 맞는 것으로 한다.
// 키: 암호 글자를 UTF-16LE 바이트로 늘어놓고 7 바이트 고리에 차례로 XOR 한 뒤 왼쪽으로 1비트 돌린다 (자리 = 순번 % 7).
// 그 56 비트를 7 비트씩 끊어 DES 키 8 바이트의 높은 7 비트에 넣는다 (낮은 비트 = 패리티는 0, DES 는 쓰지 않는다).

/** 암호가 걸린 한글 97 문서를 암호 없이 열려고 할 때의 오류 (호출자가 이 말로 알아보고 암호를 묻는다) */
export const HWP3_PASSWORD = "HWP3_PASSWORD";
/** 암호가 틀렸을 때의 오류 (HWP 5.0 의 hwpcrypt.WRONG_PASSWORD 와 같은 말) */
export const HWP3_WRONG_PASSWORD = "암호가 맞지 않습니다";
/** 압축 칸이 꺼진 암호 문서 — rhwp 도 열지 않는 (본 적 없는) 형태 */
const HWP3_UNSUPPORTED = "압축하지 않은 암호 한글 97 문서는 열 수 없습니다";
/** 풀린 본문 앞의 암호 확인 블록 */
const HWP3_PASSWORD_PREFIX = 256;

/** 암호가 걸린 HWP 3.0 문서인가 (문서 정보 오프셋 96 ≠ 0). HWP 3.0 이 아니거나 2.x 이하면 false */
export function hwp3Encrypted(bytes: Uint8Array): boolean {
  if (!isHwp3(bytes) || bytes[SIGNATURE.length] - 0x30 < 3) return false;
  return u16at(bytes, 30 + 96) !== 0;
}

/** 암호는 걸렸지만 풀 수 없는 꼴 (압축하지 않은 암호 문서) — 암호를 묻기 전에 거절하려고 (검토 지적) */
export function hwp3CryptUnsupported(bytes: Uint8Array): boolean {
  return hwp3Encrypted(bytes) && bytes.length > 30 + 124 && bytes[30 + 124] === 0;
}

// DES (FIPS 46-3). 비트 번호는 표준대로 1 = 첫 바이트의 높은 비트. 블록은 [높은 32비트, 낮은 32비트].
const DES_S = [
  [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
  [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
  [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
  [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
  [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
  [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
  [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
  [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
];
const DES_P = [16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25];
const DES_PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];
const DES_PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
  41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];
const DES_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

interface DesTables {
  /** S 상자 j 의 6 비트 입력 → S 상자 출력에 P 순열까지 한 32 비트 */
  sp: Uint32Array[];
  /** 64 비트 순열 (IP · IP⁻¹) 을 바이트마다 찾는 표: [바이트 자리 * 256 + 값] * 2 → [높은 워드, 낮은 워드] */
  ip: Uint32Array;
  fp: Uint32Array;
}
let desTables: DesTables | undefined;

function desInit(): DesTables {
  if (desTables) return desTables;
  // IP: 줄 r 은 58, 60, 62, 64, 57, 59, 61, 63 에서 8 씩 줄어든다. IP⁻¹ 은 그 역순열
  const ipTable: number[] = [];
  for (let r = 0; r < 8; r++) for (let k = 0; k < 8; k++) ipTable.push((r < 4 ? 58 + 2 * r : 57 + 2 * (r - 4)) - 8 * k);
  const fpTable = new Array<number>(64);
  ipTable.forEach((src, i) => (fpTable[src - 1] = i + 1));
  const lut = (table: number[]) => {
    const t = new Uint32Array(8 * 256 * 2);
    for (let i = 0; i < 64; i++) {
      const src = table[i] - 1;
      const byte = src >> 3;
      const mask = 0x80 >> (src & 7);
      for (let v = 0; v < 256; v++) if (v & mask) t[(byte * 256 + v) * 2 + (i >> 5)] |= 1 << (31 - (i & 31));
    }
    return t;
  };
  const sp = DES_S.map((box, j) => {
    const t = new Uint32Array(64);
    for (let x = 0; x < 64; x++) {
      const s = box[(((x >> 4) & 2) | (x & 1)) * 16 + ((x >> 1) & 15)];
      const before = s << (28 - 4 * j); // S 상자 j 의 출력은 32 비트 중 4j+1 … 4j+4 번째
      let after = 0;
      for (let i = 0; i < 32; i++) if (before & (1 << (32 - DES_P[i]))) after |= 1 << (31 - i);
      t[x] = after >>> 0;
    }
    return t;
  });
  desTables = { sp, ip: lut(ipTable), fp: lut(fpTable) };
  return desTables;
}

/** 키 8 바이트 → 라운드 키 16 개 (각 8 조각 × 6 비트) */
function desKeySchedule(key: Uint8Array): Uint8Array[] {
  const bit = (n: number) => (key[(n - 1) >> 3] >> (7 - ((n - 1) & 7))) & 1;
  let c = DES_PC1.slice(0, 28).map(bit);
  let d = DES_PC1.slice(28).map(bit);
  return DES_SHIFTS.map((s) => {
    c = [...c.slice(s), ...c.slice(0, s)];
    d = [...d.slice(s), ...d.slice(0, s)];
    const cd = [...c, ...d];
    const k = new Uint8Array(8);
    DES_PC2.forEach((src, i) => (k[(i / 6) | 0] |= cd[src - 1] << (5 - (i % 6))));
    return k;
  });
}

/** DES-ECB (8 바이트 블록마다). 길이가 8 의 배수가 아니면 끝 조각은 그대로 둔다 */
export function desEcb(key: Uint8Array, data: Uint8Array, decrypt: boolean): Uint8Array {
  if (key.length !== 8) throw new Error("DES 키는 8 바이트여야 합니다");
  const { sp, ip, fp } = desInit();
  const rounds = desKeySchedule(key);
  if (decrypt) rounds.reverse();
  const out = data.slice();
  const perm = (t: Uint32Array, src: Uint8Array, o: number): [number, number] => {
    let hi = 0;
    let lo = 0;
    for (let b = 0; b < 8; b++) {
      const k = (b * 256 + src[o + b]) * 2;
      hi |= t[k];
      lo |= t[k + 1];
    }
    return [hi, lo];
  };
  const tmp = new Uint8Array(8);
  for (let o = 0; o + 8 <= out.length; o += 8) {
    let [l, r] = perm(ip, out, o);
    for (const k of rounds) {
      let f = 0;
      for (let j = 0; j < 8; j++) {
        // E 확장: 조각 j 는 R 의 4j … 4j+5 번째 비트 (0 번째 = 32 번째, 33 번째 = 1 번째)
        const rot = (4 * j + 31) & 31;
        const chunk = (((r << rot) | (r >>> (32 - rot))) >>> 26) & 63;
        f ^= sp[j][chunk ^ k[j]];
      }
      const next = (l ^ f) >>> 0;
      l = r;
      r = next;
    }
    // 마지막 라운드 뒤에는 바꾸지 않으므로 [R16, L16] 에 IP⁻¹
    for (let i = 0; i < 4; i++) {
      tmp[i] = (r >>> (24 - 8 * i)) & 255;
      tmp[4 + i] = (l >>> (24 - 8 * i)) & 255;
    }
    const [hi, lo] = perm(fp, tmp, 0);
    for (let i = 0; i < 4; i++) {
      out[o + i] = (hi >>> (24 - 8 * i)) & 255;
      out[o + 4 + i] = (lo >>> (24 - 8 * i)) & 255;
    }
  }
  return out;
}

/** 암호 바이트 (UTF-16LE 등) → DES 키 (rhwp derive_hwp3_legacy_des_key) */
export function hwp3DesKey(passwordBytes: Uint8Array): Uint8Array {
  const rolling = new Uint8Array(7);
  passwordBytes.forEach((b, i) => {
    const v = rolling[i % 7] ^ b;
    rolling[i % 7] = ((v << 1) | (v >>> 7)) & 0xff;
  });
  const key = new Uint8Array(8);
  for (let n = 0; n < 56; n++) {
    const bit = (rolling[n >> 3] >> (7 - (n & 7))) & 1;
    key[(n / 7) | 0] |= bit << (7 - (n % 7));
  }
  return key;
}

/**
 * 암호 글자 → 키를 만들 바이트 후보.
 * 1) UTF-16LE (rhwp — 실제 표본 "123456" 으로 확인됨. ASCII 는 [글자, 0] 의 짝이다)
 * 2) 한글 내부 코드 (hchar, 16 비트 조합형) LE — 한글 97 이 글자를 hchar 로 다루므로 한글 암호는 이쪽일 수 있다는 추측.
 *    한글 암호 표본이 없어 확인하지 못했다. ASCII 만인 암호는 1) 과 같아 빠진다.
 * 틀린 후보는 CRC32 · 길이 확인에서 걸러지므로 차례로 맞춰 봐도 잘못 열리지 않는다.
 */
export function hwp3PasswordCandidates(password: string): Uint8Array[] {
  const le = (codes: number[]) => {
    const b = new Uint8Array(codes.length * 2);
    codes.forEach((c, i) => {
      b[i * 2] = c & 0xff;
      b[i * 2 + 1] = c >> 8;
    });
    return b;
  };
  const utf16 = Array.from({ length: password.length }, (_, i) => password.charCodeAt(i));
  const list = [le(utf16)];
  const johab: number[] = [];
  for (const c of utf16) {
    if (c < 0x80) johab.push(c);
    else if (c >= 0xac00 && c <= 0xd7a3) {
      // 현대 한글 음절 → 조합형 (hangul() 의 역)
      const s = c - 0xac00;
      const v = ((s % 588) / 28) | 0;
      const t = s % 28;
      const jung = v + (v < 5 ? 3 : v < 11 ? 5 : v < 17 ? 7 : 9);
      const jong = t === 0 ? 1 : t + (t < 17 ? 1 : 2);
      johab.push(0x8000 | (((s / 588) | 0) + 2) << 10 | (jung << 5) | jong);
    } else return list; // 그 밖의 글자는 조합형으로 옮기지 않는다
  }
  if (johab.some((c, i) => c !== utf16[i])) list.push(le(johab));
  return list;
}

/**
 * 암호문 (본문 자리부터 끝까지) 을 풀어 본문 (암호 확인 블록 뒤) 을 돌려준다.
 * 후보 바이트마다 DES 를 풀고 raw deflate · CRC32 · 길이가 모두 맞는 것을 쓴다. 하나도 안 맞으면 HWP3_WRONG_PASSWORD.
 */
function decryptHwp3Body(payload: Bytes, password: string): Bytes {
  if (payload.length === 0 || payload.length % 8 !== 0) throw new Error("HWP 3.0 문서가 잘렸거나 망가졌습니다.");
  for (const candidate of hwp3PasswordCandidates(password)) {
    const plain = desEcb(hwp3DesKey(candidate), payload, true);
    const { data, end, ok } = inflateRaw(plain, 0);
    if (!ok || end + 8 > plain.length) continue;
    if (u32at(plain, end) !== crc32(data) || u32at(plain, end + 4) !== data.length) continue;
    if (data.length <= HWP3_PASSWORD_PREFIX) throw new Error("HWP 3.0 문서가 잘렸거나 망가졌습니다.");
    return data.subarray(HWP3_PASSWORD_PREFIX);
  }
  throw new Error(HWP3_WRONG_PASSWORD);
}

function parse(bytes: Bytes, password?: string): Hwp3Doc {
  if (!isHwp3(bytes)) throw new Error("HWP 3.0 문서가 아닙니다.");
  const major = bytes[SIGNATURE.length] - 0x30;
  if (major < 3) throw new Error("한글 2.x 이하 형식은 열 수 없습니다");
  if (bytes.length < 30 + 128 + 1008) throw new Error("HWP 3.0 문서가 잘렸거나 망가졌습니다.");
  const info = 30;
  const encrypted = u16at(bytes, info + 96) !== 0;
  if (encrypted && password === undefined) throw new Error(HWP3_PASSWORD);

  const h = new Reader(bytes, info);
  h.skip(4);
  h.u8(); // 용지 종류
  const landscape = h.u8() === 1;
  const paperHeight = h.u16();
  const paperWidth = h.u16();
  const margin = { top: h.u16(), bottom: h.u16(), left: h.u16(), right: h.u16(), header: h.u16(), footer: h.u16(), gutter: h.u16() };
  h.p = info + 98;
  const startPage = h.u16();
  const footnoteStart = h.u16();
  h.p = info + 112;
  const borderMargin = [h.u16(), h.u16(), h.u16(), h.u16()];
  const borderLine = h.u16();
  const hideEmptyLine = h.u8() !== 0;
  h.u8();
  const compressed = h.u8() !== 0;
  h.u8();
  const infoLen = h.u16();

  const field = (i: number) => hstr(bytes.subarray(158 + i * 112, 158 + (i + 1) * 112));
  const summary = {
    title: field(0),
    subject: field(1),
    author: field(2),
    date: field(3),
    keywords: [field(4), field(5)].filter(Boolean).join(" "),
    etc: [field(6), field(7), field(8)].filter(Boolean).join("\n"),
  };

  const bodyStart = 30 + 128 + 1008 + infoLen;
  if (bodyStart > bytes.length) throw new Error("HWP 3.0 문서가 잘렸거나 망가졌습니다.");
  let body: Bytes;
  let crcOk: boolean | null = null;
  if (encrypted) {
    if (!compressed) throw new Error(HWP3_UNSUPPORTED);
    body = decryptHwp3Body(bytes.subarray(bodyStart), password ?? "");
    crcOk = true; // 암호 확인에서 CRC32 · 길이를 이미 맞췄다
  } else if (compressed) {
    const { data, end, ok } = inflateRaw(bytes, bodyStart);
    if (!data.length) throw new Error("압축된 본문을 풀 수 없습니다 (망가진 파일).");
    body = data;
    // 압축 스트림 뒤: CRC32 · 풀린 길이. 맞지 않아도 (LibreOffice 처럼) 풀린 내용은 쓴다
    crcOk = ok && end + 8 <= bytes.length && u32at(bytes, end) === crc32(data) && u32at(bytes, end + 4) === data.length;
  } else body = bytes.subarray(bodyStart);

  const r = new Reader(body);
  const fonts: string[][] = [];
  for (let lang = 0; lang < 7; lang++) {
    const n = r.u16();
    if (n > 1024) throw new Error("HWP 3.0 문서의 글꼴 목록이 맞지 않습니다.");
    const list: string[] = [];
    for (let i = 0; i < n; i++) list.push(kstr(r.bytes(40)));
    fonts.push(list);
  }
  const nstyles = r.u16();
  const styles: Hwp3Doc["styles"] = [];
  for (let i = 0; i < nstyles; i++) {
    const name = kstr(r.bytes(20));
    const cs = readCharShape(r);
    const ps = readParaShape(r);
    styles.push({ name, cs, ps });
  }

  const parser = new Parser(r);
  let paras: Para[] = [];
  let failed: unknown = null;
  try {
    paras = parser.paraList();
  } catch (e) {
    failed = e;
    // 끝까지 못 읽었어도 앞부분이 있으면 그만큼 연다
    paras = parser.top;
    if (!paras.length) throw e;
  }

  // 추가 정보 블록 #1: 삽입 그림
  const pictures = new Map<string, { format: string; data: Bytes }>();
  const pictureOrder: string[] = [];
  if (!failed) {
    while (r.left >= 8) {
      const id = r.u32();
      const size = r.u32();
      if (id === 0 || id === 0x80000000) break;
      if (size > r.left) break;
      const block = r.bytes(size);
      if (id === 1 && size > 32) {
        const name = embedKey(block.subarray(0, 16));
        pictures.set(name, { format: kstr(block.subarray(16, 32)).trim(), data: block.subarray(32) });
        pictureOrder.push(name);
      }
    }
  }
  return {
    paperWidth, paperHeight, landscape, margin, startPage, footnoteStart, borderMargin, borderLine, hideEmptyLine, summary, fonts, styles, paras, pictures, pictureOrder,
    compressed, crcOk, complete: !failed, unmapped: parser.unmapped,
  };
}

/** 삽입 그림 이름 비교 열쇠: 앞 세 글자는 무시 (LibreOffice 처럼 'HWP' 로 바꿔 비교) */
function embedKey(name: Bytes): string {
  let s = "";
  for (let i = 3; i < 16 && name[i]; i++) s += String.fromCharCode(name[i]);
  return s;
}

/** 읽은 결과 요약 (시험 · 진단용). 암호 문서는 password 가 있어야 한다 */
export function inspectHwp3(bytes: Uint8Array, password?: string): {
  compressed: boolean;
  crcOk: boolean | null;
  complete: boolean;
  paragraphs: number;
  pictures: number;
  fonts: string[][];
  styles: string[];
  title: string;
  /** 유니코드로 못 바꿔 □ 로 둔 글자 코드 → 개수 */
  unmapped: Map<number, number>;
} {
  const d = parse(bytes, password);
  return { compressed: d.compressed, crcOk: d.crcOk, complete: d.complete, paragraphs: d.paras.length, pictures: d.pictures.size, fonts: d.fonts, styles: d.styles.map((s) => s.name), title: d.summary.title, unmapped: d.unmapped };
}

// ───────────────────────── HWPX 쓰기 ─────────────────────────

const NS =
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';
const LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"];
const LANG_KEYS = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"];
const SUBLIST = 'id="" textDirection="HORIZONTAL" lineWrap="BREAK" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"';

/** XML 글 · 속성 이스케이프 (XML 에 못 쓰는 문자는 뺀다) */
function esc(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c === 0x26) out += "&amp;";
    else if (c === 0x3c) out += "&lt;";
    else if (c === 0x3e) out += "&gt;";
    else if (c === 0x22) out += "&quot;";
    else if ((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffe || c === 0xffff || (c >= 0xd800 && c <= 0xdfff)) continue;
    else out += ch;
  }
  return out;
}

const hex2 = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0").toUpperCase();
const rgb = (r: number, g: number, b: number) => "#" + hex2(r) + hex2(g) + hex2(b);

/** 글자색 · 음영색 번호 (0 검정 ~ 7 흰색) + 음영 비율 → 색 */
function hcolor(color: number, shade: number, isChar: boolean): string {
  // 한컴 변환처럼 버림 (255 × 85% = 216.75 → 216)
  const v = Math.floor((255 * (100 - Math.min(100, shade))) / 100);
  switch (color) {
    case 0:
      return rgb(v, v, v);
    case 1:
      return rgb(v, v, 255);
    case 2:
      return rgb(v, isChar ? 0x80 : 255, v);
    case 3:
      return rgb(v, 255, 255);
    case 4:
      return rgb(255, v, v);
    case 5:
      return rgb(255, v, 255);
    case 6:
      return rgb(255, 255, v);
    default:
      return "#FFFFFF";
  }
}

const ALIGN = ["JUSTIFY", "LEFT", "RIGHT", "CENTER", "DISTRIBUTE", "DISTRIBUTE_SPACE"];
const NUM_TYPE = ["PAGE", "FOOTNOTE", "ENDNOTE", "PICTURE", "TABLE", "EQUATION"];
const PAGE_NUM_POS = ["NONE", "TOP_LEFT", "TOP_CENTER", "TOP_RIGHT", "BOTTOM_LEFT", "BOTTOM_CENTER", "BOTTOM_RIGHT", "OUTSIDE_TOP", "OUTSIDE_BOTTOM"];
/** 그림 피함 (0 자리차지 · 1 투명 · 2 어울림). 글자처럼 놓인 개체는 한컴 변환처럼 늘 TOP_AND_BOTTOM */
const WRAP = ["TOP_AND_BOTTOM", "IN_FRONT_OF_TEXT", "SQUARE"];
const wrapOf = (anchor: number, flow: number) => (anchor === 0 ? "TOP_AND_BOTTOM" : (WRAP[flow] ?? "TOP_AND_BOTTOM"));
const REL = ["PARA", "PARA", "PAGE", "PAPER"];

interface Border {
  type: string;
  width: string;
}
const NO_BORDER: Border = { type: "NONE", width: "0.12 mm" };
/** 표 칸 선 종류: 0 없음, 1 실선, 2 굵은 실선, 3 점선, 4 2중 실선 */
function cellBorder(t: number): Border {
  switch (t) {
    case 1:
      return { type: "SOLID", width: "0.12 mm" };
    case 2:
      return { type: "SOLID", width: "0.4 mm" };
    case 3:
      return { type: "DOT", width: "0.12 mm" };
    case 4:
      return { type: "DOUBLE_SLIM", width: "0.5 mm" };
    default:
      return NO_BORDER;
  }
}

interface Image {
  id: string;
  path: string;
  mime: string;
  data: Bytes;
}

/** 그림 형식: 바이트를 먼저 보고, 모르면 저장된 형식 이름 */
function imageKind(data: Bytes, format: string): { ext: string; mime: string } {
  const b = data;
  if (b[0] === 0xff && b[1] === 0xd8) return { ext: "jpg", mime: "image/jpeg" };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: "png", mime: "image/png" };
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { ext: "gif", mime: "image/gif" };
  if (b[0] === 0x42 && b[1] === 0x4d) return { ext: "bmp", mime: "image/bmp" };
  // WMF: 자리 머리 (placeable) 가 있든 없든 (형식 1 · 2, 머리 9워드) — 한컴 변환처럼 image/wmf
  if ((b[0] === 0xd7 && b[1] === 0xcd && b[2] === 0xc6 && b[3] === 0x9a) || ((b[0] === 1 || b[0] === 2) && b[1] === 0 && b[2] === 9 && b[3] === 0)) return { ext: "wmf", mime: "image/wmf" };
  if (b[0] === 1 && b[1] === 0 && b[2] === 0 && b[3] === 0 && b[40] === 0x20 && b[41] === 0x45 && b[42] === 0x4d && b[43] === 0x46) return { ext: "emf", mime: "image/emf" };
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 0x2a)) return { ext: "tif", mime: "image/tiff" };
  if (b[0] === 0x0a && b[2] === 0x01) return { ext: "pcx", mime: "image/x-pcx" };
  const f = format.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (f === "jpg" || f === "jpeg") return { ext: "jpg", mime: "image/jpeg" };
  if (f === "wmf" || f === "emf") return { ext: f, mime: `image/${f}` };
  // 알 수 없는 형식도 그림으로 싣는다 (리더는 image/ 로 시작하는 것만 그림으로 읽는다)
  return { ext: f || "bin", mime: `image/${f || "unknown"}` };
}

class Writer {
  readonly charPrs: string[] = [];
  readonly charKeys = new Map<string, number>();
  readonly paraPrs: string[] = [];
  readonly paraKeys = new Map<string, number>();
  readonly fills: string[] = [];
  readonly fillKeys = new Map<string, number>();
  readonly tabPrs: string[] = ['<hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/>'];
  readonly tabKeys = new Map<string, number>([["", 0]]);
  readonly images: Image[] = [];
  readonly imageIds = new Map<string, string>();
  objectId = 1;
  zOrder = 0;
  noteId = 1;
  colCount = 1;

  constructor(readonly doc: Hwp3Doc) {
    this.fill(NO_BORDER, NO_BORDER, NO_BORDER, NO_BORDER, null, 0);
  }

  /** 테두리/배경 (id 1 = 없음) */
  fill(left: Border, right: Border, top: Border, bottom: Border, face: string | null, diagonal: number): number {
    const key = JSON.stringify([left, right, top, bottom, face, diagonal]);
    let id = this.fillKeys.get(key);
    if (id !== undefined) return id;
    id = this.fills.length + 1;
    const b = (name: string, v: Border) => `<hh:${name} type="${v.type}" width="${v.width}" color="#000000"/>`;
    const dir = diagonal & 3;
    this.fills.push(
      `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
        `<hh:slash type="${dir === 2 || dir === 3 ? "CENTER" : "NONE"}" Crooked="0" isCounter="0"/>` +
        `<hh:backSlash type="${dir === 1 || dir === 3 ? "CENTER" : "NONE"}" Crooked="0" isCounter="0"/>` +
        b("leftBorder", left) +
        b("rightBorder", right) +
        b("topBorder", top) +
        b("bottomBorder", bottom) +
        '<hh:diagonal type="SOLID" width="0.12 mm" color="#000000"/>' +
        `<hc:fillBrush><hc:winBrush faceColor="${face ?? "none"}" hatchColor="#999999" alpha="0"/></hc:fillBrush>` +
        "</hh:borderFill>",
    );
    this.fillKeys.set(key, id);
    return id;
  }

  fontIndex(lang: number, idx: number): number {
    const n = Math.max(1, this.doc.fonts[lang]?.length ?? 0);
    return idx < n ? idx : 0;
  }

  /** 같은 모양 객체는 다시 만들지 않는다 (글자마다 부른다) */
  readonly charCache = new Map<CharShape, number>();
  readonly paraCache = new Map<ParaShape, number>();

  charPr(cs: CharShape): number {
    let id = this.charCache.get(cs);
    if (id === undefined) {
      id = this.makeCharPr(cs);
      this.charCache.set(cs, id);
    }
    return id;
  }

  paraPr(ps: ParaShape): number {
    let id = this.paraCache.get(ps);
    if (id === undefined) {
      id = this.makeParaPr(ps);
      this.paraCache.set(ps, id);
    }
    return id;
  }

  makeCharPr(cs: CharShape): number {
    const height = Math.max(100, cs.size * 4);
    const color = hcolor(cs.color, 100, true);
    const shade = cs.shade ? hcolor(cs.shadeColor, cs.shade, false) : "none";
    const font = LANG_KEYS.map((k, i) => `${k}="${this.fontIndex(i, cs.font[i])}"`).join(" ");
    const pct = (v: number[], lo: number, hi: number, d: number) => LANG_KEYS.map((k, i) => `${k}="${v[i] >= lo && v[i] <= hi ? v[i] : d}"`).join(" ");
    const a = cs.attr;
    const xml =
      `height="${height}" textColor="${color}" shadeColor="${shade}" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">` +
      `<hh:fontRef ${font}/><hh:ratio ${pct(cs.ratio, 50, 200, 100)}/><hh:spacing ${pct(cs.space, -50, 50, 0)}/>` +
      `<hh:relSz ${LANG_KEYS.map((k) => `${k}="100"`).join(" ")}/><hh:offset ${LANG_KEYS.map((k) => `${k}="0"`).join(" ")}/>` +
      (a & 0x01 ? "<hh:italic/>" : "") +
      (a & 0x02 ? "<hh:bold/>" : "") +
      `<hh:underline type="${a & 0x04 ? "BOTTOM" : "NONE"}" shape="SOLID" color="#000000"/>` +
      '<hh:strikeout shape="NONE" color="#000000"/>' +
      `<hh:outline type="${a & 0x08 ? "SOLID" : "NONE"}"/>` +
      `<hh:shadow type="${a & 0x10 ? "DROP" : "NONE"}" color="#C0C0C0" offsetX="10" offsetY="10"/>` +
      (a & 0x20 ? "<hh:supscript/>" : "") +
      (a & 0x40 && !(a & 0x20) ? "<hh:subscript/>" : "");
    let id = this.charKeys.get(xml);
    if (id === undefined) {
      id = this.charPrs.length;
      this.charPrs.push(`<hh:charPr id="${id}" ${xml}</hh:charPr>`);
      this.charKeys.set(xml, id);
    }
    return id;
  }

  tabPr(ps: ParaShape): number {
    const items = ps.tabs
      .map((t) => ({ ...t, pos: (t.pos - ps.left) * 4 }))
      .filter((t) => t.pos > 0)
      .map((t) => `<hh:tabItem pos="${t.pos}" type="${["LEFT", "RIGHT", "CENTER", "DECIMAL"][t.type & 3]}" leader="${t.dot ? "DOT" : "NONE"}"/>`)
      .join("");
    let id = this.tabKeys.get(items);
    if (id === undefined) {
      id = this.tabPrs.length;
      this.tabPrs.push(`<hh:tabPr id="${id}" autoTabLeft="0" autoTabRight="0">${items}</hh:tabPr>`);
      this.tabKeys.set(items, id);
    }
    return id;
  }

  makeParaPr(ps: ParaShape): number {
    // 내어쓰기: HWP 3.0 의 왼쪽 여백은 둘째 줄부터의 자리, HWPX 는 첫 줄 자리 (한컴 변환과 같게)
    const left = ps.indent < 0 ? ps.left + ps.indent : ps.left;
    const margin = (k: number) =>
      `<hh:margin><hc:intent value="${ps.indent * 4 * k}" unit="HWPUNIT"/><hc:left value="${left * 4 * k}" unit="HWPUNIT"/><hc:right value="${ps.right * 4 * k}" unit="HWPUNIT"/>` +
      `<hc:prev value="${ps.before * 4 * k}" unit="HWPUNIT"/><hc:next value="${ps.after * 4 * k}" unit="HWPUNIT"/></hh:margin>`;
    const fixedLine = (ps.lineSpacing & 0x8000) !== 0;
    const lsValue = ps.lineSpacing & 0x7fff;
    const spacing = (k: number) =>
      fixedLine ? `<hh:lineSpacing type="FIXED" value="${lsValue * 4 * k}" unit="HWPUNIT"/>` : `<hh:lineSpacing type="PERCENT" value="${lsValue || 160}" unit="HWPUNIT"/>`;
    let borderFill = 1;
    if (ps.border || ps.shade) {
      const line = ps.border ? cellBorder(1) : NO_BORDER;
      borderFill = this.fill(line, line, line, line, ps.shade ? hcolor(0, ps.shade, false) : null, 0);
    }
    const xml =
      `tabPrIDRef="${this.tabPr(ps)}" condense="0" fontLineHeight="0" snapToGrid="0" suppressLineNumbers="0" checked="0">` +
      `<hh:align horizontal="${ALIGN[ps.align] ?? "JUSTIFY"}" vertical="BASELINE"/>` +
      '<hh:heading type="NONE" idRef="0" level="0"/>' +
      '<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>' +
      '<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>' +
      `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${margin(1)}${spacing(1)}</hp:case><hp:default>${margin(2)}${spacing(2)}</hp:default></hp:switch>` +
      `<hh:border borderFillIDRef="${borderFill}" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="${ps.connect ? 1 : 0}" ignoreMargin="0"/>`;
    let id = this.paraKeys.get(xml);
    if (id === undefined) {
      id = this.paraPrs.length;
      this.paraPrs.push(`<hh:paraPr id="${id}" ${xml}</hh:paraPr>`);
      this.paraKeys.set(xml, id);
    }
    return id;
  }

  // ── 본문 ──

  section(): string {
    const doc = this.doc;
    const paras = doc.paras.length ? doc.paras : [{ shape: DEFAULT_PS, cs: DEFAULT_CS, style: 0, breakBefore: 0, items: [] }];
    let out = `${XML_HEAD}<hs:sec ${NS}>`;
    paras.forEach((p, i) => {
      let head = "";
      if (i === 0) {
        head = this.secPr();
        this.colCount = Math.max(1, p.shape.cols);
        head += this.colPr(p.shape);
      } else if (Math.max(1, p.shape.cols) !== this.colCount) {
        this.colCount = Math.max(1, p.shape.cols);
        head = this.colPr(p.shape);
      }
      out += this.paragraph(p, i > 0, head);
    });
    return out + "</hs:sec>";
  }

  secPr(): string {
    const d = this.doc;
    const m = d.margin;
    const w = Math.min(d.paperWidth, d.paperHeight) * 4 || 59528;
    const h = Math.max(d.paperWidth, d.paperHeight) * 4 || 84188;
    const landscape = d.landscape || d.paperWidth > d.paperHeight;
    let pageBorder = 1;
    if (d.borderLine) {
      const line = cellBorder(1);
      pageBorder = this.fill(line, line, line, line, null, 0);
    }
    const [bl, br, bt, bb] = d.borderMargin.map((v) => v * 4);
    const borderFill = (type: string) =>
      `<hp:pageBorderFill type="${type}" borderFillIDRef="${pageBorder}" textBorder="${d.borderLine ? "CONTENT" : "PAPER"}" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="${d.borderLine ? bl : 1417}" right="${d.borderLine ? br : 1417}" top="${d.borderLine ? bt : 1417}" bottom="${d.borderLine ? bb : 1417}"/></hp:pageBorderFill>`;
    return (
      '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">' +
      '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>' +
      `<hp:startNum pageStartsOn="BOTH" page="${d.startPage > 1 ? d.startPage : 0}" pic="0" tbl="0" equation="0"/>` +
      `<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="${d.hideEmptyLine ? 1 : 0}" showLineNumber="0"/>` +
      '<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>' +
      `<hp:pagePr landscape="${landscape ? "NARROWLY" : "WIDELY"}" width="${w}" height="${h}" gutterType="LEFT_ONLY">` +
      `<hp:margin header="${m.header * 4}" footer="${m.footer * 4}" gutter="${m.gutter * 4}" left="${m.left * 4}" right="${m.right * 4}" top="${m.top * 4}" bottom="${m.bottom * 4}"/></hp:pagePr>` +
      '<hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/>' +
      `<hp:noteSpacing betweenNotes="284" belowLine="568" aboveLine="852"/><hp:numbering type="CONTINUOUS" newNum="${Math.max(1, d.footnoteStart)}"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>` +
      '<hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/>' +
      '<hp:noteSpacing betweenNotes="0" belowLine="568" aboveLine="852"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>' +
      borderFill("BOTH") +
      borderFill("EVEN") +
      borderFill("ODD") +
      "</hp:secPr>"
    );
  }

  colPr(ps: ParaShape): string {
    const n = Math.max(1, ps.cols);
    const line = n > 1 && ps.colSep ? '<hp:colLine type="SOLID" width="0.12 mm" color="#000000"/>' : "";
    const attrs = `id="" type="NEWSPAPER" layout="LEFT" colCount="${n}" sameSz="1" sameGap="${n > 1 ? ps.colGap * 4 : 0}"`;
    return `<hp:ctrl>${line ? `<hp:colPr ${attrs}>${line}</hp:colPr>` : `<hp:colPr ${attrs}/>`}</hp:ctrl>`;
  }

  paragraphs(list: Para[]): string {
    const ps = list.length ? list : [{ shape: DEFAULT_PS, cs: DEFAULT_CS, style: 0, breakBefore: 0, items: [] }];
    return ps.map((p) => this.paragraph(p, false)).join("");
  }

  styleId(n: number): number {
    return n < this.doc.styles.length ? n : 0;
  }

  /** 문단 하나. head = 첫 글자 묶음 맨 앞에 넣을 구역 · 단 정의 */
  paragraph(p: Para, top: boolean, head = ""): string {
    const pageBreak = top && p.breakBefore === 2 ? 1 : 0;
    const columnBreak = top && p.breakBefore === 1 ? 1 : 0;
    let out = `<hp:p id="0" paraPrIDRef="${this.paraPr(p.shape)}" styleIDRef="${this.styleId(p.style)}" pageBreak="${pageBreak}" columnBreak="${columnBreak}" merged="0">`;
    let run = -1;
    let body = "";
    let text = "";
    const runs: string[] = [];
    const flushText = () => {
      if (text) body += `<hp:t>${text}</hp:t>`;
      text = "";
    };
    const flushRun = () => {
      flushText();
      if (run >= 0) runs.push(`<hp:run charPrIDRef="${run}">${body}</hp:run>`);
      body = "";
    };
    for (const it of p.items) {
      const id = this.charPr(it.cs);
      if (id !== run) {
        flushRun();
        run = id;
      }
      switch (it.k) {
        case "text":
          text += esc(it.s);
          break;
        case "tab":
          text += `<hp:tab width="${it.width * 4}" leader="${it.dot ? 3 : 0}" type="1"/>`;
          break;
        case "nbsp":
          text += "<hp:nbSpace/>";
          break;
        case "fwsp":
          text += "<hp:fwSpace/>";
          break;
        case "hyphen":
          text += "<hp:hyphen/>";
          break;
        default: {
          const xml = this.object(it);
          if (xml) {
            flushText();
            body += xml;
          }
        }
      }
    }
    flushRun();
    if (!runs.length) runs.push(`<hp:run charPrIDRef="${this.charPr(p.cs)}"/>`);
    if (head) {
      // 구역 정의 · 단 정의는 첫 글자 묶음 맨 앞
      const first = runs[0];
      const at = first.indexOf(">") + 1;
      runs[0] = first.endsWith("/>") ? first.slice(0, -2) + `>${head}</hp:run>` : first.slice(0, at) + head + first.slice(at);
    }
    return out + runs.join("") + "</hp:p>";
  }

  object(it: Item): string {
    switch (it.k) {
      case "box":
        return this.box(it.box, it.cs);
      case "pic":
        return this.picture(it.pic);
      case "line": {
        const [sx, sy, ex, ey] = it.pts;
        const shape: DrawShape = {
          type: 1, x: 0, y: 0, w: Math.abs(ex - sx), h: Math.abs(ey - sy), flip: (ex < sx ? 1 : 0) | (ey < sy ? 2 : 0),
          lineStyle: 0, endArrow: 0, startArrow: 0, lineColor: 0, lineHex: hcolor(it.color & 7, 100, true), lineWidth: Math.max(1, it.width),
          fillColor: 0x10000000, flag: 0, gradation: null, parall: null, points: [], paras: [], hmargin: 0, vmargin: 0,
        };
        const g = this.shapeGeometry(shape)!;
        const tail = `<hp:sz width="${g.w}" widthRelTo="ABSOLUTE" height="${g.h}" heightRelTo="ABSOLUTE" protect="0"/>` + this.position(it.anchor, it.anchor ? it.xpos : 0, it.anchor ? it.ypos : 0) + '<hp:outMargin left="0" right="0" top="0" bottom="0"/>';
        return this.shapeXml(g, it.anchor ? "IN_FRONT_OF_TEXT" : "TOP_AND_BOTTOM", 0, 0, tail);
      }
      case "hf": {
        const apply = ["BOTH", "EVEN", "ODD"][it.apply] ?? "BOTH";
        const tag = it.footer ? "footer" : "header";
        return `<hp:ctrl><hp:${tag} id="${this.objectId++}" applyPageType="${apply}"><hp:subList ${SUBLIST.replace('linkListIDRef', `vertAlign="${it.footer ? "BOTTOM" : "TOP"}" linkListIDRef`)}>${this.paragraphs(it.paras)}</hp:subList></hp:${tag}></hp:ctrl>`;
      }
      case "note": {
        const tag = it.endnote ? "endNote" : "footNote";
        return `<hp:ctrl><hp:${tag} number="${it.number + 1}" suffixChar="41" instId="${this.noteId++}"><hp:subList ${SUBLIST.replace("linkListIDRef", 'vertAlign="TOP" linkListIDRef')}>${this.paragraphs(it.paras)}</hp:subList></hp:${tag}></hp:ctrl>`;
      }
      case "autonum":
        return `<hp:ctrl><hp:autoNum num="${it.number}" numType="${NUM_TYPE[it.type] ?? "PAGE"}"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>`;
      case "newnum":
        return `<hp:ctrl><hp:newNum num="${it.number}" numType="${NUM_TYPE[it.type] ?? "PAGE"}"/></hp:ctrl>`;
      case "pagenum": {
        const pos = PAGE_NUM_POS[it.where] ?? "NONE";
        if (pos === "NONE") return "";
        const fmt = ["DIGIT", "ROMAN_CAPITAL", "ROMAN_SMALL"][it.shape % 3];
        return `<hp:ctrl><hp:pageNum pos="${pos}" formatType="${fmt}" sideChar="${it.shape >= 3 ? "-" : ""}"/></hp:ctrl>`;
      }
      case "hide": {
        const w = it.what;
        return `<hp:ctrl><hp:pageHiding hideHeader="${w & 1}" hideFooter="${(w >> 1) & 1}" hideMasterPage="0" hideBorder="${(w >> 3) & 1}" hideFill="0" hidePageNum="${(w >> 2) & 1}"/></hp:ctrl>`;
      }
      case "bookmark":
        return it.name ? `<hp:ctrl><hp:bookmark name="${esc(it.name)}"/></hp:ctrl>` : "";
      default:
        return "";
    }
  }

  /** 개체 위치 (글자처럼 · 문단 · 쪽 · 종이 기준) */
  position(anchor: number, xpos: number, ypos: number): string {
    if (anchor === 0) {
      return '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>';
    }
    const h = xpos === -1 ? ["LEFT", 0] : xpos === -2 ? ["RIGHT", 0] : xpos === -3 ? ["CENTER", 0] : ["LEFT", xpos * 4];
    const v = ypos === -1 ? ["TOP", 0] : ypos === -2 ? ["BOTTOM", 0] : ypos === -3 ? ["CENTER", 0] : ["TOP", ypos * 4];
    const rel = REL[anchor] ?? "PARA";
    return `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="${anchor === 1 ? 1 : 0}" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="${rel}" horzRelTo="${rel === "PARA" ? "COLUMN" : rel}" vertAlign="${v[0]}" horzAlign="${h[0]}" vertOffset="${v[1]}" horzOffset="${h[1]}"/>`;
  }

  caption(list: Para[], width: number): string {
    if (!list.some((p) => p.items.length)) return "";
    return `<hp:caption side="BOTTOM" fullSz="0" width="${width}" gap="850" lastWidth="${width}"><hp:subList ${SUBLIST.replace("linkListIDRef", 'vertAlign="TOP" linkListIDRef')}>${this.paragraphs(list)}</hp:subList></hp:caption>`;
  }

  margin4(tag: string, m: number[], at: number): string {
    return `<hp:${tag} left="${m[at] * 4}" right="${m[at + 1] * 4}" top="${m[at + 2] * 4}" bottom="${m[at + 3] * 4}"/>`;
  }

  /** 표 · 글상자 · 수식 · 버튼 (특수 문자 10) */
  box(b: Box, cs: CharShape): string {
    if (b.kind === 2) return this.equation(b, cs);
    if (b.kind !== 0) return this.textBox(b);
    const cells = b.cells;
    // 칸 격자: 칸이 시작하는 자리만 쓴다 — HWP 3.0 이 저장한 칸 크기는 실제와 다른 경우가 있어
    // 끝 자리까지 쓰면 빈 줄 · 칸이 생긴다 (한컴 변환 결과와 대조해 같은 격자가 나오는 규칙)
    // 한컴 변환처럼 1 hunit 차이도 다른 경계로 본다
    const TOL = 0;
    const grid = (values: number[]) => {
      const sorted = [...new Set(values)].sort((a, c) => a - c);
      const out: number[] = [];
      for (const v of sorted) if (!out.length || v - out[out.length - 1] > TOL) out.push(v);
      return out;
    };
    const xs = grid(cells.map((c) => c.x));
    const ys = grid(cells.map((c) => c.y));
    const at = (list: number[], v: number) => {
      let best = 0;
      for (let i = 1; i < list.length; i++) if (Math.abs(list[i] - v) < Math.abs(list[best] - v)) best = i;
      return best;
    };
    /** 시작 자리부터 끝 (조금 덜) 앞까지 걸친 격자 수 */
    const span = (list: number[], from: number, end: number) => {
      let n = 0;
      for (let i = from; i < list.length && list[i] < end - TOL; i++) n++;
      return Math.max(1, n);
    };
    const cols = xs.length;
    const rows = ys.length;
    // 칸 끝: 이웃 칸 (오른쪽 · 아래) 이 끝에서 2 hunit 안쪽 · 바깥에서 시작하면 그 자리를 끝으로 본다 (저장된 크기의 반올림 차이)
    const snap = (end: number, starts: number[]) => {
      let best = end;
      for (const v of starts) if (Math.abs(v - end) <= 2 && (best === end || Math.abs(v - end) < Math.abs(best - end))) best = v;
      return best;
    };
    const placed = cells.map((c) => {
      const col = at(xs, c.x);
      const row = at(ys, c.y);
      const big = cells.length > 2000; // 칸이 아주 많으면 (망가진 파일) 이웃 찾기를 건너뛴다
      const right = big ? [] : cells.filter((o) => o.x > c.x && o.y < c.y + c.h && o.y + o.h > c.y).map((o) => o.x);
      const below = big ? [] : cells.filter((o) => o.y > c.y && o.x < c.x + c.w && o.x + o.w > c.x).map((o) => o.y);
      return { c, col, row, colSpan: span(xs, col, snap(c.x + c.w, right)), rowSpan: span(ys, row, snap(c.y + c.h, below)) };
    });
    placed.sort((a, c) => a.row - c.row || a.col - c.col);
    const width = (maxOf(cells.map((c) => c.x + c.w), -Infinity) - xs[0]) * 4 || b.width * 4;
    const height = (maxOf(cells.map((c) => c.y + c.h), -Infinity) - ys[0]) * 4 || b.height * 4;
    const padAt = b.kind === 0 ? 8 : 4; // 표는 셀 여백, 글상자는 안 여백
    let out =
      `<hp:tbl id="${this.objectId++}" zOrder="${this.zOrder++}" numberingType="TABLE" textWrap="${wrapOf(b.anchor, b.flow)}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows}" colCnt="${cols}" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
      `<hp:sz width="${width}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>` +
      this.position(b.anchor, b.xpos, b.ypos) +
      this.margin4("outMargin", b.margin, 0) +
      this.caption(b.caption, width) +
      this.margin4("inMargin", b.margin, padAt);
    let i = 0;
    for (let r = 0; r < rows; r++) {
      out += "<hp:tr>";
      for (; i < placed.length && placed[i].row === r; i++) {
        const { c, col, row, colSpan, rowSpan } = placed[i];
        const face = c.shade ? hcolor(c.color, c.shade, false) : null;
        const fill = this.fill(cellBorder(c.lines[0]), cellBorder(c.lines[1]), cellBorder(c.lines[2]), cellBorder(c.lines[3]), face, c.diagonal);
        out +=
          `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${fill}">` +
          `<hp:subList ${SUBLIST.replace("linkListIDRef", `vertAlign="${c.vcenter ? "CENTER" : "TOP"}" linkListIDRef`)}>${this.paragraphs(c.paras)}</hp:subList>` +
          `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/>` +
          `<hp:cellSz width="${c.w * 4}" height="${c.h * 4}"/>` +
          this.margin4("cellMargin", b.margin, padAt) +
          "</hp:tc>";
      }
      out += "</hp:tr>";
    }
    return out + "</hp:tbl>";
  }

  /** 글상자 · 버튼 → 글이 든 사각형 (한컴 변환과 같은 꼴) */
  textBox(b: Box): string {
    const c = b.cells[0];
    if (!c) return "";
    const line = maxOf(c.lines, -Infinity);
    const shape: DrawShape = {
      type: 2, x: 0, y: 0, w: b.width || c.w, h: b.height || c.h, flip: 0,
      lineStyle: line === 3 ? 2 : 0, endArrow: 0, startArrow: 0,
      lineColor: line ? 0 : 0x10000000, lineWidth: line === 2 || line === 4 ? 28 : 8,
      fillColor: 0x10000000, fill: c.shade ? hcolor(c.color, c.shade, false) : undefined,
      flag: c.vcenter ? 0x10 : 0, gradation: null, parall: null, points: [], paras: c.paras,
      hmargin: b.margin[4], vmargin: b.margin[6],
    };
    const g = this.shapeGeometry(shape);
    if (!g) return "";
    const tail =
      `<hp:sz width="${g.w}" widthRelTo="ABSOLUTE" height="${g.h}" heightRelTo="ABSOLUTE" protect="0"/>` +
      this.position(b.anchor, b.xpos, b.ypos) +
      this.margin4("outMargin", b.margin, 0) +
      this.caption(b.caption, g.w);
    return this.shapeXml(g, wrapOf(b.anchor, b.flow), 0, 0, tail, "TABLE");
  }

  equation(b: Box, cs: CharShape): string {
    const script = (b.cells[0]?.paras ?? [])
      .map((p) => p.items.map((it) => (it.k === "text" ? it.s : it.k === "tab" ? " " : "")).join(""))
      .join(" ")
      .trim();
    if (!script) return "";
    return (
      `<hp:equation id="${this.objectId++}" zOrder="${this.zOrder++}" numberingType="EQUATION" textWrap="${wrapOf(b.anchor, b.flow)}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" version="Equation Version 60" baseLine="85" textColor="#000000" baseUnit="${Math.max(100, (b.cells[0]?.paras[0]?.cs ?? cs).size * 4)}" lineMode="CHAR" font="HYhwpEQ">` +
      `<hp:sz width="${b.width * 4}" widthRelTo="ABSOLUTE" height="${b.height * 4}" heightRelTo="ABSOLUTE" protect="0"/>` +
      this.position(b.anchor, b.xpos, b.ypos) +
      this.margin4("outMargin", b.margin, 0) +
      `<hp:script>${esc(script)}</hp:script></hp:equation>`
    );
  }

  /** 그리기 개체 → 도형 (여럿이면 묶음). 묶음 안 위치는 틀 기준으로 펼친다 */
  drawing(p: Picture): string {
    const shapes = p.draw.map((s) => this.shapeGeometry(s)).filter((g) => g !== null);
    if (!shapes.length) return "";
    const wrap = wrapOf(p.anchor, p.flow);
    const tail = (w: number, h: number) =>
      `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` + this.position(p.anchor, p.xpos, p.ypos) + this.margin4("outMargin", p.margin, 0);
    if (shapes.length === 1) {
      const g = shapes[0];
      return this.shapeXml(g, wrap, 0, 0, tail(g.w, g.h));
    }
    // 묶음 크기 = 그림 상자, 안쪽 개체가 넘치면 넓힌다
    const minX = Math.min(0, ...shapes.map((g) => g.x));
    const minY = Math.min(0, ...shapes.map((g) => g.y));
    const w = Math.max(p.width * 4, ...shapes.map((g) => g.x + g.w)) - minX;
    const h = Math.max(p.height * 4, ...shapes.map((g) => g.y + g.h)) - minY;
    const obj = this.objectId++;
    return (
      `<hp:container id="${obj}" zOrder="${this.zOrder++}" numberingType="PICTURE" textWrap="${wrap}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${obj}">` +
      this.component(0, 0, w, h) +
      shapes.map((g) => this.shapeXml(g, wrap, g.x - minX, g.y - minY, "")).join("") +
      tail(w, h) +
      "</hp:container>"
    );
  }

  /** 도형 공통 앞부분: 위치 · 크기 · 뒤집기 · 회전 · 변환 행렬 (HWPUNIT) */
  component(x: number, y: number, w: number, h: number): string {
    return (
      `<hp:offset x="${x}" y="${y}"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/>` +
      `<hp:rotationInfo angle="0" centerX="${w >> 1}" centerY="${h >> 1}" rotateimage="1"/>` +
      `<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="${x}" e4="0" e5="1" e6="${y}"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>`
    );
  }

  /** 그리기 개체의 모양 · 상자 (HWPUNIT). 점은 상자 원점 기준 */
  shapeGeometry(s: DrawShape): { s: DrawShape; tag: string; x: number; y: number; w: number; h: number; pts: number[][]; closed: boolean } | null {
    const W = s.w;
    const H = s.h;
    let pts: number[][] = [];
    let tag: string;
    let closed = true;
    const arc = (c: number[], a: number[], b: number[]) => {
      const out: number[][] = [];
      for (let i = 0; i <= 16; i++) {
        const t = (Math.PI / 2) * (i / 16);
        out.push([c[0] + (a[0] - c[0]) * Math.cos(t) + (b[0] - c[0]) * Math.sin(t), c[1] + (a[1] - c[1]) * Math.cos(t) + (b[1] - c[1]) * Math.sin(t)]);
      }
      return out;
    };
    const par = s.parall;
    // 회전 속성은 (한글 96 이후) 늘 저장된다 — 평행사변형이 축에 나란한 직사각형이면 돌리지 않은 것
    // (90° · 180° 돌린 것도 상자 모양은 같다)
    const flat = (p: number[]) => (Math.abs(p[1] - p[3]) <= 1 && Math.abs(p[2] - p[4]) <= 1) || (Math.abs(p[0] - p[2]) <= 1 && Math.abs(p[3] - p[5]) <= 1);
    const rotated = !!par && !flat(par);
    switch (s.type) {
      case 1: {
        const hf = s.flip & 1;
        const vf = s.flip & 2;
        tag = "line";
        pts = [
          [hf ? W : 0, vf ? H : 0],
          [hf ? 0 : W, vf ? 0 : H],
        ];
        break;
      }
      case 2:
      case 6:
        if (rotated && par) {
          tag = "polygon";
          pts = [
            [par[0], par[1]],
            [par[2], par[3]],
            [par[4], par[5]],
            [par[0] + par[4] - par[2], par[1] + par[5] - par[3]],
          ];
        } else tag = "rect";
        break;
      case 3:
      case 8:
        if (rotated && par) {
          tag = "polygon";
          const c = [(par[0] + par[4]) / 2, (par[1] + par[5]) / 2];
          const u = [(par[2] - par[0]) / 2, (par[3] - par[1]) / 2];
          const v = [(par[4] - par[2]) / 2, (par[5] - par[3]) / 2];
          for (let i = 0; i < 32; i++) {
            const t = (Math.PI * 2 * i) / 32;
            pts.push([c[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t), c[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t)]);
          }
        } else tag = "ellipse";
        break;
      case 4:
      case 9: {
        // 호: 사분 타원 (뒤집기에 따라 중심이 상자 네 귀퉁이 중 하나)
        let c: number[], a: number[], b: number[];
        if (s.type === 9 && par) [a, c, b] = [[par[0], par[1]], [par[2], par[3]], [par[4], par[5]]];
        else if (s.flip === 1) [c, a, b] = [[W, 0], [0, 0], [W, H]];
        else if (s.flip === 2) [c, a, b] = [[0, H], [W, H], [0, 0]];
        else if (s.flip === 3) [c, a, b] = [[W, H], [W, 0], [0, H]];
        else [c, a, b] = [[0, 0], [0, H], [W, 0]];
        pts = arc(c, a, b);
        const pie = (s.flag & 2) !== 0;
        if (pie) pts.push(c);
        closed = pie;
        tag = closed ? "polygon" : "curve";
        break;
      }
      case 5:
      case 7:
      case 10: {
        for (let i = 0; i + 1 < s.points.length; i += 2) pts.push([s.points[i], s.points[i + 1]]);
        if (pts.length < 2) return null;
        closed = s.type === 10 || (s.flag & 0x20) !== 0;
        tag = closed ? "polygon" : "curve";
        break;
      }
      default:
        return null;
    }
    // 점이 상자를 넘으면 상자를 넓힌다
    let x = s.x;
    let y = s.y;
    let w = W;
    let h = H;
    if (pts.length && tag !== "line") {
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const x0 = minOf(xs, 0);
      const y0 = minOf(ys, 0);
      x += x0;
      y += y0;
      w = maxOf(xs, W) - x0;
      h = maxOf(ys, H) - y0;
      pts = pts.map((p) => [p[0] - x0, p[1] - y0]);
    }
    const k = (v: number) => Math.round(v * 4);
    return { s, tag, x: k(x), y: k(y), w: Math.max(0, k(w)), h: Math.max(0, k(h)), pts: pts.map((p) => [k(p[0]), k(p[1])]), closed };
  }

  /** 도형 하나. tail = 맨 바깥일 때의 크기 · 위치 */
  shapeXml(g: { s: DrawShape; tag: string; w: number; h: number; pts: number[][] }, wrap: string, x: number, y: number, tail: string, numbering = "PICTURE"): string {
    const { s, tag, w, h, pts } = g;
    const colorRef = (c: number) => rgb(c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff);
    const arrow = (a: number) => ["NORMAL", "ARROW", "SPEAR", "FILLED_BOX"][a] ?? "NORMAL";
    const lineStyle = s.lineColor > 0xffffff ? "NONE" : (["SOLID", "DASH", "DOT", "DASH_DOT", "DASH_DOT_DOT"][s.lineStyle] ?? "SOLID");
    const line =
      `<hp:lineShape color="${s.lineHex ?? colorRef(s.lineColor)}" width="${Math.max(0, s.lineWidth * 4)}" style="${lineStyle}" endCap="FLAT" headStyle="${arrow(s.startArrow)}" tailStyle="${arrow(s.endArrow)}" ` +
      'headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>';
    let fill = "";
    if (tag !== "line" && tag !== "curve") {
      if (s.gradation) {
        const [from, to, kind, angle] = s.gradation;
        fill = `<hc:fillBrush><hc:gradation type="${["LINEAR", "LINEAR", "RADIAL", "CONICAL", "SQUARE"][kind] ?? "LINEAR"}" angle="${angle % 360}" centerX="50" centerY="50" step="50" colorNum="2" stepCenter="50" alpha="0"><hc:color value="${colorRef(from)}"/><hc:color value="${colorRef(to)}"/></hc:gradation></hc:fillBrush>`;
      } else if (s.fill) fill = `<hc:fillBrush><hc:winBrush faceColor="${s.fill}" hatchColor="#000000" alpha="0"/></hc:fillBrush>`;
      else if (s.fillColor <= 0xffffff) fill = `<hc:fillBrush><hc:winBrush faceColor="${colorRef(s.fillColor)}" hatchColor="#000000" alpha="0"/></hc:fillBrush>`;
    }
    const text = s.paras.some((p) => p.items.length)
      ? `<hp:drawText lastWidth="${w}" name="" editable="0"><hp:subList ${SUBLIST.replace("linkListIDRef", `vertAlign="${s.flag & 0x10 ? "CENTER" : "TOP"}" linkListIDRef`)}>${this.paragraphs(s.paras)}</hp:subList>` +
        `<hp:textMargin left="${s.hmargin * 4}" right="${s.hmargin * 4}" top="${s.vmargin * 4}" bottom="${s.vmargin * 4}"/></hp:drawText>`
      : "";
    let attrs = "";
    let geometry = "";
    switch (tag) {
      case "rect":
        attrs = ` ratio="${s.flag & 4 ? 50 : s.flag & 1 ? 20 : 0}"`;
        geometry = `<hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/>`;
        break;
      case "ellipse":
        attrs = ' intervalDirty="0" hasArcPr="0" arcType="NORMAL"';
        geometry = `<hc:center x="${w >> 1}" y="${h >> 1}"/><hc:ax1 x="${w}" y="${h >> 1}"/><hc:ax2 x="${w >> 1}" y="${h}"/><hc:start1 x="0" y="0"/><hc:end1 x="0" y="0"/><hc:start2 x="0" y="0"/><hc:end2 x="0" y="0"/>`;
        break;
      case "line":
        attrs = ' isReverseHV="0"';
        geometry = `<hc:startPt x="${pts[0][0]}" y="${pts[0][1]}"/><hc:endPt x="${pts[1][0]}" y="${pts[1][1]}"/>`;
        break;
      case "polygon":
        geometry = pts.map((p) => `<hc:pt x="${p[0]}" y="${p[1]}"/>`).join("");
        break;
      default:
        geometry = pts
          .slice(1)
          .map((p, i) => `<hp:seg type="LINE" x1="${pts[i][0]}" y1="${pts[i][1]}" x2="${p[0]}" y2="${p[1]}"/>`)
          .join("");
    }
    const obj = this.objectId++;
    return (
      `<hp:${tag} id="${obj}" zOrder="${this.zOrder++}" numberingType="${tail ? numbering : "NONE"}" textWrap="${wrap}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="${tail ? 0 : 1}" instid="${obj}"${attrs}>` +
      this.component(x, y, w, h) +
      line +
      fill +
      '<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>' +
      text +
      geometry +
      tail +
      `</hp:${tag}>`
    );
  }

  /** 삽입 그림 · 그리기 개체를 옮긴다 (연결 그림 · OLE 는 뺀다) */
  picture(p: Picture): string {
    if (p.type === 3) return this.drawing(p);
    if (p.type !== 2) return "";
    const key = embedKey(p.name);
    let src = this.doc.pictures.get(key);
    if (!src) {
      // 이름이 맞지 않으면 아직 안 쓴 그림을 차례로
      const unused = this.doc.pictureOrder.find((k) => !this.imageIds.has(k));
      if (unused) src = this.doc.pictures.get(unused);
      if (!src) return "";
    }
    const usedKey = this.doc.pictures.get(key) ? key : this.doc.pictureOrder.find((k) => this.doc.pictures.get(k) === src)!;
    let id = this.imageIds.get(usedKey);
    if (!id) {
      id = `image${this.images.length + 1}`;
      const kind = imageKind(src.data, src.format);
      this.images.push({ id, path: `BinData/${id}.${kind.ext}`, mime: kind.mime, data: src.data });
      this.imageIds.set(usedKey, id);
    }
    const w = Math.max(1, p.width * 4);
    const h = Math.max(1, p.height * 4);
    const effect = p.effect[2] === 1 ? "GRAY_SCALE" : p.effect[2] === 2 ? "BLACK_WHITE" : "REAL_PIC";
    const line = p.option & 1 ? '<hp:lineShape color="#000000" width="33" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>' : "";
    const obj = this.objectId++;
    return (
      `<hp:pic id="${obj}" zOrder="${this.zOrder++}" numberingType="PICTURE" textWrap="${wrapOf(p.anchor, p.flow)}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${obj}" reverse="0">` +
      `<hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/>` +
      `<hp:rotationInfo angle="0" centerX="${w >> 1}" centerY="${h >> 1}" rotateimage="1"/>` +
      '<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>' +
      line +
      `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect>` +
      `<hp:imgClip left="0" right="${w}" top="0" bottom="${h}"/>` +
      this.margin4("inMargin", p.margin, 4) +
      `<hp:imgDim dimwidth="${w}" dimheight="${h}"/>` +
      `<hc:img binaryItemIDRef="${id}" bright="${p.effect[0]}" contrast="${p.effect[1]}" effect="${effect}" alpha="0"/><hp:effects/>` +
      `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
      this.position(p.anchor, p.xpos, p.ypos) +
      this.margin4("outMargin", p.margin, 0) +
      this.caption(p.caption, w) +
      "</hp:pic>"
    );
  }

  // ── 머리 (header.xml) ──

  header(): string {
    const doc = this.doc;
    // 스타일 (없으면 바탕글 하나)
    const styles = doc.styles.length ? doc.styles : [{ name: "바탕글", cs: DEFAULT_CS, ps: DEFAULT_PS }];
    const styleXml = styles
      .map((s, i) => `<hh:style id="${i}" type="PARA" name="${esc(s.name || `스타일 ${i + 1}`)}" engName="" paraPrIDRef="${this.paraPr(s.ps)}" charPrIDRef="${this.charPr(s.cs)}" nextStyleIDRef="${i}" langID="1042" lockForm="0"/>`)
      .join("");
    const fontfaces = LANGS.map((lang, i) => {
      const list = doc.fonts[i]?.length ? doc.fonts[i] : ["함초롬바탕"];
      return `<hh:fontface lang="${lang}" fontCnt="${list.length}">${list.map((f, k) => `<hh:font id="${k}" face="${esc(f || "함초롬바탕")}" type="TTF" isEmbedded="0"/>`).join("")}</hh:fontface>`;
    }).join("");
    const numbering =
      '<hh:numberings itemCnt="1"><hh:numbering id="1" start="0">' +
      ["^1.", "^2.", "^3)", "^4)", "(^5)", "(^6)", "^7"]
        .map(
          (f, i) =>
            `<hh:paraHead start="1" level="${i + 1}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="${["DIGIT", "HANGUL_SYLLABLE", "DIGIT", "HANGUL_SYLLABLE", "DIGIT", "HANGUL_SYLLABLE", "CIRCLED_DIGIT"][i]}" charPrIDRef="4294967295" checkable="0">${esc(f)}</hh:paraHead>`,
        )
        .join("") +
      "</hh:numbering></hh:numberings>";
    return (
      `${XML_HEAD}<hh:head ${NS} version="1.5" secCnt="1">` +
      '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>' +
      "<hh:refList>" +
      `<hh:fontfaces itemCnt="7">${fontfaces}</hh:fontfaces>` +
      `<hh:borderFills itemCnt="${this.fills.length}">${this.fills.join("")}</hh:borderFills>` +
      `<hh:charProperties itemCnt="${this.charPrs.length}">${this.charPrs.join("")}</hh:charProperties>` +
      `<hh:tabProperties itemCnt="${this.tabPrs.length}">${this.tabPrs.join("")}</hh:tabProperties>` +
      numbering +
      `<hh:paraProperties itemCnt="${this.paraPrs.length}">${this.paraPrs.join("")}</hh:paraProperties>` +
      `<hh:styles itemCnt="${styles.length}">${styleXml}</hh:styles>` +
      "</hh:refList>" +
      '<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>' +
      '<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption>' +
      '<hh:trackchageConfig flags="56"/>' +
      "</hh:head>"
    );
  }
}

/**
 * HWP 3.0 바이트 → HWPX 바이트 (나오는 HWPX 에는 암호가 없다).
 * 암호 문서인데 password 가 없으면 Error(HWP3_PASSWORD), 틀리면 Error(HWP3_WRONG_PASSWORD).
 */
/** 변환 결과 알림 — 망가진 문서를 앞부분만 읽었는지 (complete), 압축 끝 CRC 가 맞는지 (조용히 넘기지 않으려고 — 검토 지적) */
export interface Hwp3Report {
  complete: boolean;
  crcOk: boolean | null;
}

export async function hwp3ToHwpx(bytes: Uint8Array, password?: string, report?: (r: Hwp3Report) => void): Promise<Uint8Array> {
  const doc = parse(bytes, password);
  report?.({ complete: doc.complete, crcOk: doc.crcOk });
  const w = new Writer(doc);
  // 스타일의 모양을 먼저 등록해 바탕 모양이 0 번이 되게 한다
  if (doc.styles.length) {
    w.charPr(doc.styles[0].cs);
    w.paraPr(doc.styles[0].ps);
  } else {
    w.charPr(doc.paras[0]?.cs ?? DEFAULT_CS);
    w.paraPr(doc.paras[0]?.shape ?? DEFAULT_PS);
  }
  const section = w.section();
  const header = w.header(); // 본문을 쓰며 모은 모양들을 담으므로 본문 뒤에
  const s = doc.summary;
  const meta =
    `<opf:title>${esc(s.title)}</opf:title><opf:language>ko</opf:language>` +
    (s.author ? `<opf:meta name="creator" content="text">${esc(s.author)}</opf:meta>` : "") +
    (s.subject ? `<opf:meta name="subject" content="text">${esc(s.subject)}</opf:meta>` : "") +
    (s.etc ? `<opf:meta name="description" content="text">${esc(s.etc)}</opf:meta>` : "") +
    (s.date ? `<opf:meta name="date" content="text">${esc(s.date)}</opf:meta>` : "") +
    (s.keywords ? `<opf:meta name="keyword" content="text">${esc(s.keywords)}</opf:meta>` : "");
  const hpf =
    `${XML_HEAD}<opf:package ${NS} version="" unique-identifier="" id=""><opf:metadata>${meta}</opf:metadata><opf:manifest>` +
    '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>' +
    w.images.map((im) => `<opf:item id="${im.id}" href="${im.path}" media-type="${im.mime}" isEmbeded="1"/>`).join("") +
    '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>' +
    '<opf:item id="settings" href="settings.xml" media-type="application/xml"/>' +
    '</opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>';
  const enc = new TextEncoder();
  const text = (name: string, s: string) => makeEntry(name, enc.encode(s));
  const entries: ZipEntry[] = await Promise.all([
    text("mimetype", "application/hwp+zip"),
    text(
      "version.xml",
      `${XML_HEAD}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" application="omnidoc" appVersion="0"/>`,
    ),
    text("Contents/header.xml", header),
    text("Contents/section0.xml", section),
    ...w.images.map((im) => makeEntry(im.path, im.data)),
    text("settings.xml", `${XML_HEAD}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`),
    text(
      "META-INF/container.xml",
      `${XML_HEAD}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`,
    ),
    text("META-INF/manifest.xml", `${XML_HEAD}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`),
    text("Contents/content.hpf", hpf),
  ]);
  return writeZip(entries);
}
