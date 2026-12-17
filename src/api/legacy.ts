import { join, tempDir } from "@tauri-apps/api/path";
import { readDocxDocument, readHwpDocument, readHwpxDocument, readPdfBytes, readXlsxDocument, saveBinaryFile } from "./document";
import { askPassword } from "../component/common/PasswordDialog";
import { message } from "@tauri-apps/plugin-dialog";
import type { Hwp3Report } from "../lib/legacy/hwp3";
import { FlowDocument } from "../types/flow";
import { Workbook } from "../types/sheet";

/**
 * 옛 Office (97-2003) 문서 열기 — 화면 쪽 (TypeScript) 에서 새 형식으로 바꿔 기존 편집기로 연다.
 * DOC · XLS 는 바꾼 DOCX · XLSX 를 임시 폴더에 쓰고 Rust 리더로 읽는다 (리더가 원본 바이트를 메모리에 두므로
 * 임시 파일은 형식마다 한 이름을 다시 쓴다). PPT 는 슬라이드 편집기가 직접 바꾼다.
 * 저장은 새 형식 (.docx · .xlsx · .pptx) 으로만 한다.
 */

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * 바꾼 파일을 임시 폴더에 써서 Rust 리더로 읽고, 다 읽으면 임시 파일을 비운다 (문서 내용이 임시 폴더에 남지 않게).
 * 이름은 열 때마다 새로 (앱 둘이 동시에 열어도 서로의 파일을 읽지 않게 — 검토 지적). 읽는 사이 앱이 강제로 꺼지면
 * 그 파일이 남을 수 있다 — Rust 리더가 경로만 받으므로 피할 수 없다 (docs/hwp-legacy.md).
 */
async function viaTemp<T>(bytes: Uint8Array, ext: "docx" | "xlsx" | "hwp" | "hwpx", read: (path: string) => Promise<T>): Promise<T> {
  const tag = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
  const path = await join(await tempDir(), `omnidoc-legacy-${tag}.${ext}`);
  await saveBinaryFile(path, b64(bytes));
  try {
    return await read(path);
  } finally {
    await saveBinaryFile(path, "").catch(() => undefined);
  }
}

/** Word 97-2003 (.doc) → DOCX 로 바꿔 연다 */
export async function readDocDocument(path: string): Promise<FlowDocument> {
  const { docToDocx } = await import("../lib/legacy/doc");
  return viaTemp(await docToDocx(await readPdfBytes(path)), "docx", readDocxDocument);
}

/** Excel 97-2003 (.xls) → XLSX 로 바꿔 연다 */
export async function readXlsDocument(path: string): Promise<Workbook> {
  const { xlsToXlsx } = await import("../lib/legacy/xls");
  return viaTemp(await xlsToXlsx(await readPdfBytes(path)), "xlsx", readXlsxDocument);
}

/** 옛 형식 확장자를 새 형식으로 (다른 이름으로 저장 기본 이름) */
export const modernName = (path: string) => path.replace(/\.(doc|xls|ppt)$/i, (m) => `${m}x`);

/** 이 세션에서 열 때 형식이 바뀌거나 암호를 푼 한글 문서 — 저장 형식 · 확인에 쓴다. 다시 열 때마다 새로 정한다 */
export interface HwpOrigin {
  /** 한글 97 → HWPX 로 바꿈 (저장은 .hwpx) */
  hwp3: boolean;
  /** 암호를 풀어 엶 (저장하면 암호 없이) */
  encrypted: boolean;
}
const opened = new Map<string, HwpOrigin>();
export const hwpOrigin = (path: string): HwpOrigin | undefined => opened.get(path);

/**
 * HWP 열기 — 한글 97 이전 (HWP 3.0) 은 HWPX 로 바꿔 열고 (저장은 .hwpx), 문서 암호가 걸린 HWP 5.0 은
 * 암호를 물어 풀어서 연다 (저장하면 암호 없이 저장된다 — 저장할 때 묻는다). 그 밖은 지금처럼 Rust 리더로.
 */
export async function readHwpAny(path: string): Promise<FlowDocument> {
  const bytes = await readPdfBytes(path);
  const name = path.split(/[\\/]/).pop() ?? path;
  const { isHwp3, hwp3Encrypted, hwp3CryptUnsupported, hwp3ToHwpx } = await import("../lib/legacy/hwp3");
  if (isHwp3(bytes)) {
    // 한글 97 — 암호 문서면 암호를 물어 풀고 (DES), 아니면 바로 바꾼다
    const encrypted = hwp3Encrypted(bytes);
    if (hwp3CryptUnsupported(bytes)) throw new Error("이 판의 한글 문서 암호는 열 수 없습니다");
    let damaged = false;
    const note = (r: Hwp3Report) => {
      damaged = !r.complete || r.crcOk === false;
    };
    const doc = encrypted
      ? await withPassword(name, (pw) => hwp3ToHwpx(bytes, pw, note).then((x) => viaTemp(x, "hwpx", readHwpxDocument)))
      : await viaTemp(await hwp3ToHwpx(bytes, undefined, note), "hwpx", readHwpxDocument);
    opened.set(path, { hwp3: true, encrypted });
    // 망가진 부분이 있으면 앞부분만 열었다는 것을 알린다 (조용히 넘기지 않는다)
    if (damaged) void message(`'${name}' 은 망가진 부분이 있어 읽을 수 있는 앞부분까지만 열었습니다.`, { title: "omnidoc", kind: "warning" });
    return doc;
  }
  const { hwpEncryption, hwpCryptUnsupported, decryptHwp } = await import("../lib/legacy/hwpcrypt");
  let enc: ReturnType<typeof hwpEncryption> | null = null;
  try {
    enc = hwpEncryption(bytes);
  } catch {
    enc = null;
  }
  if (!enc?.encrypted) {
    const doc = await readHwpDocument(path);
    // 같은 경로를 다시 열면 그때 상태로 새로 정한다 (암호 없이 저장한 뒤 다시 열면 더는 묻지 않게).
    // 읽기에 성공했을 때만 — 변환 창에서 암호를 취소해도 열려 있는 문서의 표시는 남아야 한다
    opened.delete(path);
    return doc;
  }
  if (hwpCryptUnsupported(bytes)) throw new Error("이 판의 한글 문서 암호는 열 수 없습니다 (한글 2007 이후 '보통' 수준만 엽니다)");
  const doc = await withPassword(name, async (pw) => viaTemp(await decryptHwp(bytes, pw), "hwp", readHwpDocument));
  opened.set(path, { hwp3: false, encrypted: true });
  return doc;
}

/** 암호를 묻고 open 을 해 본다 — 틀리면 다시 묻고, 취소하면 열지 않는다. 그 밖의 오류 (지원하지 않는 판 등) 는 그대로 알린다 */
async function withPassword<T>(name: string, open: (password: string) => Promise<T>): Promise<T> {
  let error: string | undefined;
  for (;;) {
    const password = await askPassword("문서 암호", `'${name}' 은 암호가 걸린 문서입니다. 암호를 넣으세요.`, error);
    if (password === null) throw new Error("암호를 넣지 않아 문서를 열지 않았습니다");
    try {
      return await open(password);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/암호가 맞지 않습니다/.test(msg)) throw e;
      error = msg;
    }
  }
}
