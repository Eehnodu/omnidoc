/** 시트 보호: 암호 해시 · 확인, 보호된 시트에서 막을 고침 찾기 */
import { Cell, Sheet, SheetProtection, Workbook } from "../../../types/sheet";

/** Excel 옛 16비트 암호 해시 (sheetProtection password, 16진수 4자리) */
export function legacyHash(password: string): string {
  let hash = 0;
  const bytes = [...password].map((ch) => ch.charCodeAt(0) & 0xff);
  for (let i = bytes.length - 1; i >= 0; i--) {
    hash = ((hash >> 14) & 0x01) | ((hash << 1) & 0x7fff);
    hash ^= bytes[i];
  }
  hash = ((hash >> 14) & 0x01) | ((hash << 1) & 0x7fff);
  hash ^= bytes.length;
  hash ^= 0xce4b;
  return hash.toString(16).toUpperCase().padStart(4, "0");
}

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf instanceof Uint8Array ? buf : new Uint8Array(buf))));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** 새 방식 해시: hash = H(salt + UTF-16LE(암호)), 그다음 spin번 H(hash + 반복 번호 4바이트) */
async function modernHash(algorithm: string, salt: string, spin: number, password: string): Promise<string> {
  const name = algorithm.toUpperCase().replace(/^SHA-?/, "SHA-");
  const pw = new Uint8Array(password.length * 2);
  for (let i = 0; i < password.length; i++) {
    const c = password.charCodeAt(i);
    pw[i * 2] = c & 0xff;
    pw[i * 2 + 1] = c >> 8;
  }
  const s = unb64(salt);
  let h = new Uint8Array(await crypto.subtle.digest(name, new Uint8Array([...s, ...pw])));
  const buf = new Uint8Array(h.length + 4);
  for (let i = 0; i < spin; i++) {
    buf.set(h, 0);
    buf[h.length] = i & 0xff;
    buf[h.length + 1] = (i >> 8) & 0xff;
    buf[h.length + 2] = (i >> 16) & 0xff;
    buf[h.length + 3] = (i >> 24) & 0xff;
    h = new Uint8Array(await crypto.subtle.digest(name, buf));
  }
  return b64(h);
}

/** 암호가 맞는지 (암호가 없으면 늘 맞다) */
export async function checkPassword(p: SheetProtection, password: string): Promise<boolean> {
  if (p.hash && p.salt && p.algorithm) {
    try {
      return (await modernHash(p.algorithm, p.salt, p.spin ?? 100000, password)) === p.hash;
    } catch {
      return false;
    }
  }
  if (p.password) return legacyHash(password) === p.password.toUpperCase();
  return true;
}

export const isProtected = (sheet: Sheet) => !!sheet.protection;

/** 보호된 시트에서 이 칸을 고칠 수 없나 */
export function isLocked(wb: Workbook, sheet: Sheet, cell: Cell | undefined): boolean {
  if (!sheet.protection) return false;
  return !wb.styles[cell?.style ?? 0]?.unlocked;
}

export const PROTECTED_MESSAGE = "변경하려는 셀이나 차트가 보호된 시트에 있습니다. 변경하려면 [검토] 탭에서 시트 보호를 해제하세요. 암호를 입력해야 할 수도 있습니다.";

const allowed = (p: SheetProtection, k: string) => p.allow?.includes(k);

export const BOOK_PROTECTED_MESSAGE = "통합 문서가 보호되어 있어 시트를 추가 · 삭제 · 이동 · 숨기거나 이름을 바꿀 수 없습니다. [검토] 탭에서 통합 문서 보호를 해제하세요.";

/** 이번에 암호로 풀어 둔 편집 허용 범위 ("시트 이름:범위 제목") */
export const unlockedRanges = new Set<string>();

/** 보호된 시트에서도 고칠 수 있는 범위 안인지 (암호 없는 범위, 또는 암호를 이미 넣은 범위) */
export function inAllowedRange(sheet: Sheet, r: number, c: number): boolean {
  return !!sheet.protectedRanges?.some((pr) => (!(pr.password || pr.hash) || unlockedRanges.has(`${sheet.name}:${pr.name}`)) && pr.ranges.some((rg) => r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2));
}

/** 암호가 걸린 편집 허용 범위 (아직 안 푼 것) */
export function lockedRangeAt(sheet: Sheet, r: number, c: number) {
  return sheet.protectedRanges?.find((pr) => (pr.password || pr.hash) && !unlockedRanges.has(`${sheet.name}:${pr.name}`) && pr.ranges.some((rg) => r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2));
}

/**
 * 고치기 전후를 견줘 보호된 시트에서 허용하지 않는 고침이면 까닭을 돌려준다.
 * (보호 자체를 켜고 끄는 고침은 통과)
 */
export function protectionViolation(cur: Workbook, next: Workbook): string | null {
  // 통합 문서 구조 보호: 시트 목록 · 이름 · 숨김 · 차례를 바꿀 수 없다 (보호를 켜고 끄는 고침은 통과)
  if (cur.bookProtection?.structure && next.bookProtection === cur.bookProtection) {
    if (cur.sheets.length !== next.sheets.length || cur.sheets.some((a, i) => a.name !== next.sheets[i].name || !!a.hidden !== !!next.sheets[i].hidden || a.part !== next.sheets[i].part)) return BOOK_PROTECTED_MESSAGE;
  }
  for (let k = 0; k < cur.sheets.length; k++) {
    const a = cur.sheets[k];
    const b = next.sheets.find((x) => x.part === a.part && x.name === a.name) ?? next.sheets[k];
    if (!a.protection || !b || a === b || !b.protection || a.protection !== b.protection) continue;
    const p = a.protection;
    if (a.rows !== b.rows) {
      const before = new Map(a.rows.map((r) => [r.index, r]));
      for (const row of b.rows) {
        const old = before.get(row.index);
        if (old === row) continue;
        if (!old || old.height !== row.height || !!old.hidden !== !!row.hidden) {
          if (old && (old.height !== row.height || !!old.hidden !== !!row.hidden) && !allowed(p, "formatRows") && !allowed(p, "autoFilter")) return PROTECTED_MESSAGE;
        }
        const cells = new Map((old?.cells ?? []).map((c) => [c.col, c]));
        for (const c of row.cells) {
          const o = cells.get(c.col);
          cells.delete(c.col);
          if (o === c) continue;
          const locked = !next.styles[o?.style ?? c.style]?.unlocked && !inAllowedRange(a, row.index, c.col);
          const contentChanged = (o?.formula ?? "") !== (c.formula ?? "") || (!c.formula && JSON.stringify(o?.value ?? { t: "empty" }) !== JSON.stringify(c.value));
          if (contentChanged && locked) return PROTECTED_MESSAGE;
          if ((o?.style ?? 0) !== c.style && !allowed(p, "formatCells")) return PROTECTED_MESSAGE;
        }
        // 지운 칸
        for (const o of cells.values()) if (!next.styles[o.style]?.unlocked && (o.formula || o.value.t !== "empty")) return PROTECTED_MESSAGE;
      }
      for (const old of a.rows) if (!b.rows.some((r) => r.index === old.index) && old.cells.some((c) => !cur.styles[c.style]?.unlocked && (c.formula || c.value.t !== "empty"))) return PROTECTED_MESSAGE;
    }
    if (a.cols !== b.cols && !allowed(p, "formatColumns")) return PROTECTED_MESSAGE;
    if ((b.ops?.length ?? 0) > (a.ops?.length ?? 0)) {
      for (const op of (b.ops ?? []).slice(a.ops?.length ?? 0)) {
        const need = `${op.count > 0 ? "insert" : "delete"}${op.rows ? "Rows" : "Columns"}`;
        if (!allowed(p, need)) return PROTECTED_MESSAGE;
      }
    }
    if (a.merges !== b.merges || a.tables !== b.tables || a.conditional !== b.conditional || a.validations !== b.validations || a.pictures !== b.pictures || a.notes !== b.notes) return PROTECTED_MESSAGE;
    if (a.links !== b.links && !allowed(p, "insertHyperlinks")) return PROTECTED_MESSAGE;
    if (a.autoFilter !== b.autoFilter && !allowed(p, "autoFilter")) return PROTECTED_MESSAGE;
  }
  return null;
}

/** 보호 옵션 (대화 상자 순서) */
export const PROTECT_OPTIONS: { key: string; label: string }[] = [
  { key: "formatCells", label: "셀 서식" },
  { key: "formatColumns", label: "열 서식" },
  { key: "formatRows", label: "행 서식" },
  { key: "insertColumns", label: "열 삽입" },
  { key: "insertRows", label: "행 삽입" },
  { key: "insertHyperlinks", label: "하이퍼링크 삽입" },
  { key: "deleteColumns", label: "열 삭제" },
  { key: "deleteRows", label: "행 삭제" },
  { key: "sort", label: "정렬" },
  { key: "autoFilter", label: "자동 필터 사용" },
];
