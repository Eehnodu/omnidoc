/**
 * OLE 복합 파일 (Compound File Binary, [MS-CFB]) 쓰기 — 판 3 (512 바이트 섹터).
 * FAT · 미니 FAT (4096 바이트 미만 스트림은 미니 스트림) · 디렉터리 · DIFAT (FAT 섹터 109개 초과) 를 새로 짠다.
 * 디렉터리의 형제 나무는 [MS-CFB] 2.6.4 이름 순서 (UTF-16 길이 먼저, 같으면 대문자로 바꾼 코드 단위 비교) 로
 * 균형 이진 나무를 만들고 모두 검정으로 칠한다.
 *
 * 읽기는 cfb.ts. 여기의 readCfbForRewrite 는 다시 쓰기용으로 CLSID · 상태 비트 · 시각까지 꺼낸다.
 */
import { Cfb } from "./cfb";

export interface CfbWriteEntry {
  /** "Stream" · "Storage/Stream" · 저장소면 "Storage". 뿌리는 넣지 않는다 (opts.root) */
  path: string;
  /** 스트림 내용. 없으면 저장소 */
  data?: Uint8Array;
  /** 저장소의 CLSID (16 바이트). 스트림은 무시 (규격상 0) */
  clsid?: Uint8Array;
  stateBits?: number;
  /** FILETIME 원본 8 바이트 (저장소만 — 스트림은 규격상 0) */
  created?: Uint8Array;
  modified?: Uint8Array;
}

export interface CfbWriteOptions {
  root?: { clsid?: Uint8Array; stateBits?: number; created?: Uint8Array; modified?: Uint8Array };
}

const SECTOR = 512;
const MINI = 64;
const CUTOFF = 4096;
const PER_SECTOR = SECTOR / 4;
const FREE = 0xffffffff;
const END = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const NOSTREAM = 0xffffffff;
const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

interface Node {
  name: string;
  kind: 1 | 2 | 5; // 저장소 · 스트림 · 뿌리
  data?: Uint8Array;
  meta?: Omit<CfbWriteEntry, "path" | "data">;
  children: Map<string, Node>; // 대문자 이름 → 자식 (같은 이름 막기)
  id: number;
  left: number;
  right: number;
  child: number;
  start: number;
  size: number;
}

/** [MS-CFB] 2.6.4 — 짧은 이름이 먼저, 길이가 같으면 코드 단위마다 대문자로 바꿔 비교 */
export function compareCfbNames(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    const x = upperUnit(a.charCodeAt(i));
    const y = upperUnit(b.charCodeAt(i));
    if (x !== y) return x - y;
  }
  return 0;
}

function upperUnit(c: number): number {
  if (c < 0x61) return c;
  if (c <= 0x7a) return c - 32;
  if (c < 0x80) return c;
  const u = String.fromCharCode(c).toUpperCase();
  return u.length === 1 ? u.charCodeAt(0) : c;
}

function checkName(name: string): void {
  if (!name || name.length > 31) throw new Error(`OLE 이름은 1~31 글자여야 합니다: ${JSON.stringify(name)}`);
  if (/[/\\:!]/.test(name)) throw new Error(`OLE 이름에 쓸 수 없는 글자가 있습니다: ${JSON.stringify(name)}`);
}

function newNode(name: string, kind: Node["kind"]): Node {
  return { name, kind, children: new Map(), id: 0, left: NOSTREAM, right: NOSTREAM, child: NOSTREAM, start: 0, size: 0 };
}

export function writeCfb(entries: CfbWriteEntry[], opts: CfbWriteOptions = {}): Uint8Array {
  // ── 나무 만들기 ──
  const root = newNode("Root Entry", 5);
  root.meta = opts.root;
  for (const e of entries) {
    const parts = e.path.split("/");
    let cur = root;
    parts.forEach((name, i) => {
      checkName(name);
      const last = i === parts.length - 1;
      const key = name.split("").map((c) => String.fromCharCode(upperUnit(c.charCodeAt(0)))).join("");
      let n = cur.children.get(key);
      if (n && last) {
        if (n.kind === 1 && e.data === undefined) {
          n.meta = { ...n.meta, ...e }; // 앞서 경로로 생긴 저장소에 속성만 얹는다
        } else throw new Error(`OLE 항목 이름이 겹칩니다: ${e.path}`);
      } else if (!n) {
        n = newNode(name, last && e.data !== undefined ? 2 : 1);
        if (last) {
          n.data = e.data;
          n.meta = e;
        }
        cur.children.set(key, n);
      } else if (n.kind !== 1) throw new Error(`스트림 아래에 항목을 둘 수 없습니다: ${e.path}`);
      cur = n;
    });
  }

  // ── 디렉터리 번호 (뿌리 0, 너비 우선) · 형제 나무 ──
  const nodes: Node[] = [root];
  for (let q = 0; q < nodes.length; q++) {
    const kids = [...nodes[q].children.values()].sort((a, b) => compareCfbNames(a.name, b.name));
    for (const k of kids) {
      k.id = nodes.length;
      nodes.push(k);
    }
    nodes[q].child = balance(kids, 0, kids.length - 1);
  }

  // ── 스트림 배치: 작으면 미니 스트림, 크면 큰 섹터 ──
  const streams = nodes.filter((n) => n.kind === 2);
  const miniFat: number[] = [];
  const miniParts: Uint8Array[] = [];
  const bigStreams: Node[] = [];
  for (const s of streams) {
    const len = s.data!.length;
    s.size = len;
    if (len === 0) {
      s.start = END;
    } else if (len < CUTOFF) {
      const n = Math.ceil(len / MINI);
      s.start = miniFat.length;
      for (let i = 0; i < n; i++) miniFat.push(i === n - 1 ? END : miniFat.length + 1);
      miniParts.push(s.data!);
    } else bigStreams.push(s);
  }
  const miniLen = miniFat.length * MINI;
  const miniSectors = Math.ceil(miniLen / SECTOR);
  const miniFatSectors = Math.ceil((miniFat.length * 4) / SECTOR);
  const dirSectors = Math.ceil((nodes.length * 128) / SECTOR);
  const bigSectors = bigStreams.reduce((n, s) => n + Math.ceil(s.size / SECTOR), 0);
  const content = dirSectors + miniFatSectors + miniSectors + bigSectors;

  // FAT · DIFAT 섹터 수는 자기 자신도 FAT 에 올라가므로 고정점까지 되풀이한다
  let nFat = 0;
  let nDifat = 0;
  for (;;) {
    const total = content + nFat + nDifat;
    const f = Math.ceil(total / PER_SECTOR);
    const d = f > 109 ? Math.ceil((f - 109) / (PER_SECTOR - 1)) : 0;
    if (f === nFat && d === nDifat) break;
    nFat = f;
    nDifat = d;
  }
  const total = content + nFat + nDifat;

  // 섹터 순서: FAT · DIFAT · 디렉터리 · 미니 FAT · 미니 스트림 · 큰 스트림들
  const fat = new Uint32Array(nFat * PER_SECTOR).fill(FREE);
  let next = 0;
  const fatStart = next;
  for (let i = 0; i < nFat; i++) fat[next++] = FATSECT;
  const difatStart = next;
  for (let i = 0; i < nDifat; i++) fat[next++] = DIFSECT;
  const chain = (count: number): number => {
    if (count === 0) return END;
    const start = next;
    for (let i = 0; i < count; i++, next++) fat[next] = i === count - 1 ? END : next + 1;
    return start;
  };
  const dirStart = chain(dirSectors);
  const miniFatStart = chain(miniFatSectors);
  root.start = chain(miniSectors);
  root.size = miniLen;
  for (const s of bigStreams) s.start = chain(Math.ceil(s.size / SECTOR));
  if (next !== total) throw new Error("OLE 섹터 계산이 어긋났습니다");

  const out = new Uint8Array(SECTOR * (total + 1));
  const dv = new DataView(out.buffer);
  const at = (sector: number) => SECTOR * (sector + 1);

  // ── 머리말 ──
  out.set(MAGIC, 0);
  dv.setUint16(0x18, 0x3e, true); // 작은 판
  dv.setUint16(0x1a, 3, true); // 큰 판 3
  dv.setUint16(0x1c, 0xfffe, true); // 바이트 순서
  dv.setUint16(0x1e, 9, true); // 섹터 2^9
  dv.setUint16(0x20, 6, true); // 미니 섹터 2^6
  dv.setUint32(0x28, 0, true); // 디렉터리 섹터 수 (판 3 은 0)
  dv.setUint32(0x2c, nFat, true);
  dv.setUint32(0x30, dirStart, true);
  dv.setUint32(0x38, CUTOFF, true);
  dv.setUint32(0x3c, miniFatSectors ? miniFatStart : END, true);
  dv.setUint32(0x40, miniFatSectors, true);
  dv.setUint32(0x44, nDifat ? difatStart : END, true);
  dv.setUint32(0x48, nDifat, true);
  for (let i = 0; i < 109; i++) dv.setUint32(0x4c + i * 4, i < nFat ? fatStart + i : FREE, true);

  // ── DIFAT 섹터 (109개 넘는 FAT 섹터 목록) ──
  let f = 109;
  for (let d = 0; d < nDifat; d++) {
    const base = at(difatStart + d);
    for (let i = 0; i < PER_SECTOR - 1; i++, f++) dv.setUint32(base + i * 4, f < nFat ? fatStart + f : FREE, true);
    dv.setUint32(base + (PER_SECTOR - 1) * 4, d === nDifat - 1 ? END : difatStart + d + 1, true);
  }

  // ── FAT ──
  for (let i = 0; i < fat.length; i++) dv.setUint32(at(fatStart) + i * 4, fat[i], true);

  // ── 디렉터리 ──
  const dirBase = at(dirStart);
  for (let i = 0; i < dirSectors * 4; i++) {
    const o = dirBase + i * 128;
    const n = nodes[i];
    if (!n) {
      // 빈 칸: 형제 · 자식만 NOSTREAM
      dv.setUint32(o + 0x44, NOSTREAM, true);
      dv.setUint32(o + 0x48, NOSTREAM, true);
      dv.setUint32(o + 0x4c, NOSTREAM, true);
      continue;
    }
    for (let c = 0; c < n.name.length; c++) dv.setUint16(o + c * 2, n.name.charCodeAt(c), true);
    dv.setUint16(o + 0x40, (n.name.length + 1) * 2, true);
    out[o + 0x42] = n.kind;
    out[o + 0x43] = 1; // 검정
    dv.setUint32(o + 0x44, n.left, true);
    dv.setUint32(o + 0x48, n.right, true);
    dv.setUint32(o + 0x4c, n.kind === 2 ? NOSTREAM : n.child, true);
    const m = n.meta;
    if (n.kind !== 2 && m) {
      if (m.clsid?.length === 16) out.set(m.clsid, o + 0x50);
      if (m.created?.length === 8) out.set(m.created, o + 0x64);
      if (m.modified?.length === 8) out.set(m.modified, o + 0x6c);
    }
    if (m?.stateBits) dv.setUint32(o + 0x60, m.stateBits >>> 0, true);
    dv.setUint32(o + 0x74, n.kind === 1 ? 0 : n.start, true);
    dv.setUint32(o + 0x78, n.kind === 1 ? 0 : n.size, true);
  }

  // ── 미니 FAT · 미니 스트림 ──
  const mfBase = at(miniFatStart);
  for (let i = 0; i < miniFatSectors * PER_SECTOR; i++) dv.setUint32(mfBase + i * 4, i < miniFat.length ? miniFat[i] : FREE, true);
  if (miniSectors) {
    let o = at(root.start);
    for (const p of miniParts) {
      out.set(p, o);
      o += Math.ceil(p.length / MINI) * MINI;
    }
  }

  // ── 큰 스트림 (사슬이 이어진 섹터라 한 번에 복사) ──
  for (const s of bigStreams) out.set(s.data!, at(s.start));
  return out;
}

/** 정렬된 형제 목록 → 균형 이진 나무, 가운데 항목 번호를 돌려준다 */
function balance(sorted: Node[], lo: number, hi: number): number {
  if (lo > hi) return NOSTREAM;
  const mid = (lo + hi) >> 1;
  const n = sorted[mid];
  n.left = balance(sorted, lo, mid - 1);
  n.right = balance(sorted, mid + 1, hi);
  return n.id;
}

/**
 * 다시 쓰기용으로 OLE 그릇의 모든 항목을 꺼낸다 — 스트림 내용 (cfb.ts) 과
 * 저장소 · 뿌리의 CLSID · 상태 비트 · 만든/고친 시각 (디렉터리를 직접 읽어서).
 */
export function readCfbForRewrite(bytes: Uint8Array): { entries: CfbWriteEntry[]; root: NonNullable<CfbWriteOptions["root"]> } {
  const cfb = Cfb.open(bytes);
  const meta = readDirectoryMeta(bytes);
  const rootMeta = meta.get("") ?? {};
  const entries: CfbWriteEntry[] = [];
  for (const e of cfb.entries) {
    if (e.type === "root") continue;
    const m = meta.get(e.path) ?? {};
    if (e.type === "storage") entries.push({ path: e.path, ...m });
    else entries.push({ path: e.path, data: cfb.stream(e.path) ?? new Uint8Array(), stateBits: m.stateBits });
  }
  return { entries, root: rootMeta };
}

type Meta = { clsid?: Uint8Array; stateBits?: number; created?: Uint8Array; modified?: Uint8Array };

/** 디렉터리 항목의 경로 → 속성. 망가진 그릇은 고리 · 범위 밖을 끊고 읽은 데까지만 */
function readDirectoryMeta(bytes: Uint8Array): Map<string, Meta> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (o: number) => (o + 4 <= bytes.length ? dv.getUint32(o, true) : END);
  const size = 1 << dv.getUint16(0x1e, true);
  const off = (s: number) => (s + 1) * size;
  const maxSectors = Math.ceil(bytes.length / size);
  const nFat = Math.min(u32(0x2c), maxSectors);
  const fatSectors: number[] = [];
  for (let i = 0; i < 109 && fatSectors.length < nFat; i++) fatSectors.push(u32(0x4c + i * 4));
  const seen = new Set<number>();
  for (let d = u32(0x44); d < END && fatSectors.length < nFat && !seen.has(d) && off(d) < bytes.length; d = u32(off(d) + size - 4)) {
    seen.add(d);
    for (let i = 0; i < size / 4 - 1 && fatSectors.length < nFat; i++) fatSectors.push(u32(off(d) + i * 4));
  }
  const fatAt = (s: number): number => {
    const fs = fatSectors[Math.floor(s / (size / 4))];
    return fs === undefined ? END : u32(off(fs) + (s % (size / 4)) * 4);
  };
  const dirOffsets: number[] = [];
  const seenDir = new Set<number>();
  for (let s = u32(0x30); s < END && !seenDir.has(s) && off(s) < bytes.length; s = fatAt(s)) {
    seenDir.add(s);
    for (let o = off(s); o + 128 <= Math.min(off(s) + size, bytes.length); o += 128) dirOffsets.push(o);
  }
  const out = new Map<string, Meta>();
  const visited = new Set<number>();
  const stack: { i: number; prefix: string; isRoot?: boolean }[] = dirOffsets.length ? [{ i: 0, prefix: "", isRoot: true }] : [];
  while (stack.length) {
    const { i, prefix, isRoot } = stack.pop()!;
    if (i >= dirOffsets.length || visited.has(i)) continue;
    visited.add(i);
    const o = dirOffsets[i];
    const nameLen = Math.min(dv.getUint16(o + 0x40, true), 64);
    let name = "";
    for (let c = 0; c + 2 < nameLen; c += 2) name += String.fromCharCode(dv.getUint16(o + c, true));
    const type = bytes[o + 0x42];
    const path = isRoot ? "" : prefix ? `${prefix}/${name}` : name;
    out.set(path, {
      clsid: bytes.slice(o + 0x50, o + 0x60),
      stateBits: dv.getUint32(o + 0x60, true),
      created: bytes.slice(o + 0x64, o + 0x6c),
      modified: bytes.slice(o + 0x6c, o + 0x74),
    });
    const left = dv.getUint32(o + 0x44, true);
    const right = dv.getUint32(o + 0x48, true);
    const child = dv.getUint32(o + 0x4c, true);
    if (!isRoot) {
      if (left !== NOSTREAM) stack.push({ i: left, prefix });
      if (right !== NOSTREAM) stack.push({ i: right, prefix });
    }
    if ((type === 1 || type === 5) && child !== NOSTREAM) stack.push({ i: child, prefix: path });
  }
  return out;
}
