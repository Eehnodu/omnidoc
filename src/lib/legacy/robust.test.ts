import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { docToDocx } from "./doc";
import { xlsToXlsx } from "./xls";
import { pptToPptx } from "./ppt";

/**
 * 망가진 옛 Office 파일 — 끝없이 돌거나 (멈춤) 메모리를 다 먹지 않고, 정해진 시간 안에 끝나거나 오류를 내야 한다.
 * 잘린 파일 · 바이트가 뒤섞인 파일을 여럿 넣어 본다 (난수는 시드 고정이라 다시 돌려도 같다).
 */
const CASES: [string, string, (b: Uint8Array) => Promise<Uint8Array>][] = [
  ["doc", "test_file/sample.doc", docToDocx],
  ["xls", "test_file/sample.xls", xlsToXlsx],
  ["ppt", "test_file/sample.ppt", pptToPptx],
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function settles(fn: () => Promise<unknown>, ms: number): Promise<"ok" | "error"> {
  const t0 = Date.now();
  let out: "ok" | "error";
  try {
    await fn();
    out = "ok";
  } catch {
    out = "error";
  }
  expect(Date.now() - t0).toBeLessThan(ms);
  return out;
}

describe("망가진 옛 Office 파일에서 멈추지 않는다", () => {
  // 검토 지적 (실측): 머리말 구간 끝이 글 길이를 훨씬 넘는 .doc 하나로 몇 분 뒤 메모리가 바닥났다
  it("doc: 머리말 위치 표가 엉뚱한 큰 값을 가리켜도 바로 끝난다", async () => {
    const { Cfb } = await import("../cfb");
    const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
    const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
    const orig = new Uint8Array(readFileSync("test_file/sample.doc"));
    const cfb = Cfb.open(orig);
    const tbl = cfb.stream("1Table")!;
    const wd = cfb.entries.find((e) => e.name === "WordDocument")!;
    const base = (wd.start + 1) * 512;
    const csw = u16(orig, base + 0x20);
    const rgLw = 0x22 + csw * 2 + 2;
    const rgFcLcb = rgLw + u16(orig, base + rgLw - 2) * 4 + 2;
    let pos = -1;
    for (let k = 28; k + 8 < tbl.length - 64; k++) if (u32(tbl, k) < 1000 && u32(tbl, k + 4) > 50_000_000 && u32(tbl, k + 4) < 0x7fffffff) {
      pos = k;
      break;
    }
    expect(pos).toBeGreaterThanOrEqual(0);
    const bad = orig.slice();
    const e = base + rgFcLcb + 11 * 8; // fcPlcfHdd · lcbPlcfHdd
    const fc = pos - 7 * 4;
    bad.set([fc & 255, (fc >> 8) & 255, 0, 0, 64, 0, 0, 0], e);
    await settles(() => docToDocx(bad), 10_000);
  }, 60_000);

  for (const [name, file, convert] of CASES) {
    it(`${name}: 잘린 파일 · 뒤섞인 바이트`, async () => {
      const good = new Uint8Array(readFileSync(file));
      const rand = rng(name.charCodeAt(0) * 7919);
      const results: string[] = [];
      // 잘린 파일
      for (const frac of [0.05, 0.3, 0.6, 0.9, 0.99]) results.push(await settles(() => convert(good.slice(0, Math.floor(good.length * frac))), 8000));
      // 바이트 뒤섞기 (머리말 512 바이트는 두고 — 그릇은 열리게)
      for (let k = 0; k < 12; k++) {
        const bad = good.slice();
        const n = 20 + Math.floor(rand() * 200);
        for (let i = 0; i < n; i++) bad[512 + Math.floor(rand() * (bad.length - 512))] = Math.floor(rand() * 256);
        results.push(await settles(() => convert(bad), 8000));
      }
      // 빈 파일 · 그릇 머리만
      results.push(await settles(() => convert(new Uint8Array()), 2000));
      results.push(await settles(() => convert(good.slice(0, 512)), 2000));
      expect(results.length).toBe(19);
    }, 240_000);
  }
});
