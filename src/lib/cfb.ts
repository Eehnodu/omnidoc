/**
 * OLE 복합 파일 (Compound File Binary, [MS-CFB]) 읽기 — 옛 Office (DOC · XLS · PPT) 의 그릇.
 * 512 / 4096 바이트 섹터, FAT · DIFAT · 미니 스트림 (4096 바이트 미만 스트림) 을 따라 스트림을 꺼낸다.
 * 쓰기는 하지 않는다 (옛 형식은 새 형식으로 바꿔 저장한다).
 */

export interface CfbEntry {
  name: string;
  /** "StreamName" · "Storage/StreamName" */
  path: string;
  type: "storage" | "stream" | "root";
  start: number;
  size: number;
}

const FREE = 0xffffffff;
const END = 0xfffffffe;
const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function isCfb(bytes: Uint8Array): boolean {
  return bytes.length >= 512 && MAGIC.every((b, i) => bytes[i] === b);
}

export class Cfb {
  readonly entries: CfbEntry[] = [];
  private readonly dv: DataView;
  private readonly sectorSize: number;
  private readonly miniSize: number;
  private readonly cutoff: number;
  private readonly fat: Uint32Array;
  private readonly miniFat: Uint32Array;
  private readonly miniStream: Uint8Array;

  private constructor(private readonly bytes: Uint8Array) {
    if (!isCfb(bytes)) throw new Error("OLE 복합 파일이 아닙니다");
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (o: number) => this.dv.getUint16(o, true);
    const u32 = (o: number) => this.dv.getUint32(o, true);
    this.sectorSize = 1 << u16(0x1e);
    this.miniSize = 1 << u16(0x20);
    this.cutoff = u32(0x38);
    const nFat = u32(0x2c);
    const firstDir = u32(0x30);
    const firstMiniFat = u32(0x3c);
    const nMiniFat = u32(0x40);
    let difatSector = u32(0x44);
    const nDifat = u32(0x48);

    // FAT 섹터 목록: 머리말의 109개 + DIFAT 사슬
    // FAT 섹터 수는 파일의 섹터 수를 넘을 수 없다 — 망가진 머리말 값 (최대 2^32) 을 믿고 돌지 않는다
    const maxFat = Math.min(nFat, Math.ceil(bytes.length / this.sectorSize));
    const fatSectors: number[] = [];
    for (let i = 0; i < 109 && fatSectors.length < maxFat; i++) fatSectors.push(u32(0x4c + i * 4));
    const per = this.sectorSize / 4 - 1;
    const seenDifat = new Set<number>();
    for (let k = 0; k < nDifat && difatSector < END && fatSectors.length < maxFat && !seenDifat.has(difatSector); k++) {
      seenDifat.add(difatSector);
      const base = this.offset(difatSector);
      if (base + this.sectorSize > bytes.length) break;
      for (let i = 0; i < per && fatSectors.length < nFat; i++) fatSectors.push(u32(base + i * 4));
      difatSector = u32(base + per * 4);
    }
    const fat = new Uint32Array(fatSectors.length * (this.sectorSize / 4));
    fatSectors.forEach((s, i) => {
      const base = this.offset(s);
      for (let j = 0; j < this.sectorSize / 4; j++) fat[i * (this.sectorSize / 4) + j] = base + j * 4 + 4 <= bytes.length ? u32(base + j * 4) : FREE;
    });
    this.fat = fat;

    // 디렉터리
    const dir = this.chain(firstDir);
    const raw: { name: string; type: number; left: number; right: number; child: number; start: number; size: number }[] = [];
    for (let o = 0; o + 128 <= dir.length; o += 128) {
      const d = new DataView(dir.buffer, dir.byteOffset + o, 128);
      const nameLen = d.getUint16(0x40, true);
      let name = "";
      for (let i = 0; i + 2 < nameLen && i < 64; i += 2) name += String.fromCharCode(d.getUint16(i, true));
      // 크기는 64비트지만 512 바이트 섹터 (판 3) 파일은 높은 4바이트가 쓰레기일 수 있다 — 낮은 4바이트만
      raw.push({ name, type: d.getUint8(0x42), left: d.getUint32(0x44, true), right: d.getUint32(0x48, true), child: d.getUint32(0x4c, true), start: d.getUint32(0x74, true), size: d.getUint32(0x78, true) });
    }

    // 미니 FAT · 미니 스트림 (뿌리 항목의 스트림)
    const mf = nMiniFat ? this.chain(firstMiniFat) : new Uint8Array();
    this.miniFat = new Uint32Array(mf.buffer.slice(mf.byteOffset, mf.byteOffset + (mf.length & ~3)));
    const root = raw[0];
    this.miniStream = root ? this.chain(root.start).subarray(0, root.size) : new Uint8Array();

    // 트리를 따라 경로를 붙인다 (형제는 빨강-검정 나무: left · right, 자식은 child)
    // 한쪽으로만 이어진 큰 나무에서 호출 스택이 넘치지 않게 재귀 대신 스택으로 (순서: 왼쪽 → 자신 → 자식 → 오른쪽)
    const seen = new Set<number>();
    if (root) {
      this.entries.push({ name: root.name, path: "", type: "root", start: root.start, size: root.size });
      type Job = { kind: "visit"; i: number; prefix: string } | { kind: "emit"; i: number; prefix: string };
      const stack: Job[] = [{ kind: "visit", i: root.child, prefix: "" }];
      while (stack.length) {
        const job = stack.pop()!;
        const e = raw[job.i];
        if (job.kind === "emit") {
          const path = job.prefix ? `${job.prefix}/${e.name}` : e.name;
          if (e.type === 1 || e.type === 2) this.entries.push({ name: e.name, path, type: e.type === 1 ? "storage" : "stream", start: e.start, size: e.size });
          continue;
        }
        if (job.i === FREE || job.i >= raw.length || seen.has(job.i)) continue;
        seen.add(job.i);
        const path = job.prefix ? `${job.prefix}/${e.name}` : e.name;
        // 나중에 할 것부터 쌓는다
        stack.push({ kind: "visit", i: e.right, prefix: job.prefix });
        if (e.type === 1) stack.push({ kind: "visit", i: e.child, prefix: path });
        stack.push({ kind: "emit", i: job.i, prefix: job.prefix });
        stack.push({ kind: "visit", i: e.left, prefix: job.prefix });
      }
    }
  }

  static open(bytes: Uint8Array): Cfb {
    return new Cfb(bytes);
  }

  private offset(sector: number): number {
    return (sector + 1) * this.sectorSize;
  }

  /** 큰 섹터 사슬을 이어 붙인다 (고리 · 범위 밖은 끊는다) */
  private chain(start: number): Uint8Array {
    const parts: Uint8Array[] = [];
    const seen = new Set<number>();
    for (let s = start; s < END && s < this.fat.length && !seen.has(s); s = this.fat[s]) {
      seen.add(s);
      const o = this.offset(s);
      if (o >= this.bytes.length) break;
      parts.push(this.bytes.subarray(o, Math.min(o + this.sectorSize, this.bytes.length)));
    }
    return concat(parts);
  }

  private miniChain(start: number, size: number): Uint8Array {
    const parts: Uint8Array[] = [];
    const seen = new Set<number>();
    for (let s = start; s < END && s < this.miniFat.length && !seen.has(s); s = this.miniFat[s]) {
      seen.add(s);
      const o = s * this.miniSize;
      if (o >= this.miniStream.length) break;
      parts.push(this.miniStream.subarray(o, Math.min(o + this.miniSize, this.miniStream.length)));
    }
    return concat(parts).subarray(0, size);
  }

  /** 스트림 이름 (대소문자 무시) · 경로로 바이트를 꺼낸다 */
  stream(path: string): Uint8Array | undefined {
    const want = path.toLowerCase();
    const e = this.entries.find((x) => x.type === "stream" && x.path.toLowerCase() === want);
    if (!e) return undefined;
    if (e.size < this.cutoff) return this.miniChain(e.start, e.size);
    return this.chain(e.start).subarray(0, e.size);
  }

  has(path: string): boolean {
    const want = path.toLowerCase();
    return this.entries.some((x) => x.path.toLowerCase() === want);
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
