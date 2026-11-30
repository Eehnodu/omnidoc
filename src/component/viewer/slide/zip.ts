/** ZIP 읽기 · 쓰기 (브라우저 · 노드 내장 압축 스트림). 고치지 않은 항목은 압축된 바이트를 그대로 옮긴다. */

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressed: Uint8Array;
  size: number;
}

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** 중앙 디렉터리로 항목을 읽는다 (압축은 풀지 않는다) */
export function readZip(buf: Uint8Array): ZipEntry[] {
  const v = dv(buf);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP 파일이 아닙니다.");
  let count = v.getUint16(eocd + 10, true);
  let cd = v.getUint32(eocd + 16, true);
  // ZIP64
  if (cd === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && v.getUint32(loc, true) === 0x07064b50) {
      const z64 = Number(v.getBigUint64(loc + 8, true));
      count = Number(v.getBigUint64(z64 + 32, true));
      cd = Number(v.getBigUint64(z64 + 48, true));
    }
  }
  const out: ZipEntry[] = [];
  const dec = new TextDecoder();
  let p = cd;
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    let csize = v.getUint32(p + 20, true);
    let size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    let local = v.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    // ZIP64 추가 정보
    let e = p + 46 + nameLen;
    const end = e + extraLen;
    while (e + 4 <= end) {
      const id = v.getUint16(e, true);
      const len = v.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        if (size === 0xffffffff) (size = Number(v.getBigUint64(q, true))), (q += 8);
        if (csize === 0xffffffff) (csize = Number(v.getBigUint64(q, true))), (q += 8);
        if (local === 0xffffffff) local = Number(v.getBigUint64(q, true));
      }
      e += 4 + len;
    }
    const lname = v.getUint16(local + 26, true);
    const lextra = v.getUint16(local + 28, true);
    const data = local + 30 + lname + lextra;
    out.push({ name, method, crc, compressed: buf.subarray(data, data + csize), size });
    p = end + commentLen;
  }
  return out;
}

async function pipe(data: Uint8Array, stream: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  const out = new Blob([data as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function inflate(e: ZipEntry): Promise<Uint8Array> {
  if (e.method === 0) return e.compressed;
  if (e.method !== 8) throw new Error(`지원하지 않는 압축 방식 ${e.method}: ${e.name}`);
  return pipe(e.compressed, new DecompressionStream("deflate-raw") as unknown as TransformStream<Uint8Array, Uint8Array>);
}

export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  return pipe(data, new CompressionStream("deflate-raw") as unknown as TransformStream<Uint8Array, Uint8Array>);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 이미 압축된 그림 · 미디어는 다시 압축하지 않는다 */
const STORED = /\.(png|jpe?g|gif|mp4|m4a|mp3|wav|wmv|avi|mov|zip|emf\.gz)$/i;

/** 새 항목: 바이트 (압축은 여기서) */
export async function makeEntry(name: string, data: Uint8Array): Promise<ZipEntry> {
  const crc = crc32(data);
  if (STORED.test(name) || data.length < 64) return { name, method: 0, crc, compressed: data, size: data.length };
  return { name, method: 8, crc, compressed: await deflate(data), size: data.length };
}

/** 항목들을 ZIP 으로 ([Content_Types].xml 을 맨 앞에 두면 Office 가 좋아한다) */
export function writeZip(entries: ZipEntry[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const h = new Uint8Array(30 + name.length);
    const v = dv(h);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x0800, true); // UTF-8 이름
    v.setUint16(8, e.method, true);
    v.setUint16(10, 0, true);
    v.setUint16(12, 0x21, true); // 1980-01-01
    v.setUint32(14, e.crc, true);
    v.setUint32(18, e.compressed.length, true);
    v.setUint32(22, e.size, true);
    v.setUint16(26, name.length, true);
    h.set(name, 30);
    const c = new Uint8Array(46 + name.length);
    const cv = dv(c);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, e.method, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.compressed.length, true);
    cv.setUint32(24, e.size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    c.set(name, 46);
    parts.push(h, e.compressed);
    central.push(c);
    offset += h.length + e.compressed.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = dv(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const b of all) {
    out.set(b, p);
    p += b.length;
  }
  return out;
}
