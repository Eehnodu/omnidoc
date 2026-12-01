import { createCipheriv, createHash, randomBytes } from "crypto";
import { existsSync, readdirSync, readFileSync } from "fs";
import { constants as zlibConst, deflateRawSync, inflateRawSync } from "zlib";
import { describe, expect, it } from "vitest";
import { Cfb } from "../cfb";
import { compareCfbNames, readCfbForRewrite, writeCfb, type CfbWriteEntry } from "../cfbWrite";
import { inflate, readZip } from "../../component/viewer/slide/zip";
import {
  aes128EncryptBlock,
  aes128KeySchedule,
  decryptHwp,
  deriveHwpKey,
  HwpCfb1,
  hwpEncryption,
  inflateRaw,
  isEncryptedStream,
  looksLikeDocInfo,
  passwordCandidates,
  UNSUPPORTED,
  WRONG_PASSWORD,
} from "./hwpcrypt";

const read = (p: string) => new Uint8Array(readFileSync(p));
const hex = (s: string) => new Uint8Array(Buffer.from(s.replace(/\s/g, ""), "hex"));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const SAMPLES = readdirSync("test_file/hwp-rs")
  .filter((f) => f.endsWith(".hwp"))
  .map((f) => `test_file/hwp-rs/${f}`);
const utf8 = (s: string) => new TextEncoder().encode(s);

/** 시험용 '암호 걸기' — 같은 알고리즘의 암호화 방향 (FileHeader bit1 · EncryptVersion 4) */
async function encryptHwp(bytes: Uint8Array, password: Uint8Array, extraAttr = 0, version = 4): Promise<Uint8Array> {
  const { entries, root } = readCfbForRewrite(bytes);
  const key = await deriveHwpKey(password);
  for (const e of entries) {
    if (!e.data) continue;
    if (isEncryptedStream(e.path)) e.data = new HwpCfb1(key).update(e.data, false);
    else if (e.path === "FileHeader") {
      const fh = e.data.slice();
      const dv = new DataView(fh.buffer);
      dv.setUint32(36, dv.getUint32(36, true) | 2 | extraAttr, true);
      dv.setUint32(44, version, true);
      e.data = fh;
    }
  }
  return writeCfb(entries, { root });
}

/** 스트림 경로 → 내용 (FileHeader 빼고) */
function streams(bytes: Uint8Array): Map<string, string> {
  const cfb = Cfb.open(bytes);
  const m = new Map<string, string>();
  for (const e of cfb.entries) if (e.type === "stream") m.set(e.path, toHex(cfb.stream(e.path)!));
  return m;
}

async function expectError(p: Promise<unknown>, message: string) {
  await expect(p).rejects.toThrow(message);
}

describe("AES-128 (FIPS-197)", () => {
  it("부록 B · 부록 C.1 시험 벡터", () => {
    const b = aes128EncryptBlock(aes128KeySchedule(hex("2b7e151628aed2a6abf7158809cf4f3c")), hex("3243f6a8885a308d313198a2e0370734"));
    expect(toHex(b)).toBe("3925841d02dc09fbdc118597196a0b32");
    const c = aes128EncryptBlock(aes128KeySchedule(hex("000102030405060708090a0b0c0d0e0f")), hex("00112233445566778899aabbccddeeff"));
    expect(toHex(c)).toBe("69c4e0d86a7b0430d8cdb78070b4c55a");
    // 부록 A.1 키 확장의 마지막 라운드 키
    const rk = aes128KeySchedule(hex("2b7e151628aed2a6abf7158809cf4f3c"));
    expect(Array.from(rk.subarray(40)).map((w) => w.toString(16).padStart(8, "0")).join("")).toBe("d014f9a8c9ee2589e13f0cc8b6630ca6");
  });

  it("1비트 CFB 가 OpenSSL aes-128-cfb1 (IV 0) 과 같고, 조각으로 나눠도 같다", () => {
    const key = randomBytes(16);
    const data = randomBytes(3000);
    const ref = createCipheriv("aes-128-cfb1", key, Buffer.alloc(16)).update(data);
    const k = new Uint8Array(key);
    const enc = new HwpCfb1(k).update(new Uint8Array(data), false);
    expect(toHex(enc)).toBe(ref.toString("hex"));
    const c = new HwpCfb1(k);
    const dec = new Uint8Array([...c.update(enc.subarray(0, 1000), true), ...c.update(enc.subarray(1000), true)]);
    expect(toHex(dec)).toBe(data.toString("hex"));
  });
});

describe("키 유도", () => {
  it("[회전한 앞 바이트, 바이트] 쌍 (첫 앞 값 0xEC) 의 SHA-1 앞 16 바이트", async () => {
    const pw = utf8("1234");
    const buf = [0xd9, 0x31, 0x62, 0x32, 0x64, 0x33, 0x66, 0x34]; // rotl(0xEC)=0xD9, rotl('1')=0x62 …
    const want = createHash("sha1").update(Buffer.from(buf)).digest().subarray(0, 16);
    expect(toHex(await deriveHwpKey(pw))).toBe(want.toString("hex"));
  });

  // volexity/hwp-extract tests/test_encrypt.py 의 시험 값 (사실 데이터): genkey(b"helloworld") 와
  // 그 키로 AES-ECB 한 블록 (b"foobar" + "\n" 10개)
  it("hwp-extract 시험 값과 같다", async () => {
    const key = await deriveHwpKey(utf8("helloworld"));
    expect(toHex(key)).toBe("207ae2ca4cd87fcf0d01569d8c14715a");
    const block = aes128EncryptBlock(aes128KeySchedule(key), utf8("foobar" + "\n".repeat(10)));
    expect(toHex(block)).toBe("64c0f4d5af330f82523520d41d10c96e");
  });

  it("암호 바이트 후보: ASCII 는 하나, 한글은 UTF-8 · 낮은 바이트 · CP949", () => {
    expect(passwordCandidates("abc1234").map(toHex)).toEqual([toHex(utf8("abc1234"))]);
    const c = passwordCandidates("가");
    expect(c.map(toHex)).toEqual(["eab080", "00", "b0a1"]);
    // 낮은 바이트 후보는 Node Buffer latin1 (hwp-crypto) 과 같다 — 서로게이트 쌍도 코드 단위마다
    for (const s of ["한글암호1", "pässwörd", "a😀b"]) expect(passwordCandidates(s)[1]).toEqual(new Uint8Array(Buffer.from(s, "latin1")));
  });
});

describe("raw deflate 확인기", () => {
  it("zlib 결과와 같다 · 엉터리는 거른다", () => {
    for (const f of SAMPLES) {
      const di = Cfb.open(read(f)).stream("DocInfo")!;
      expect(toHex(inflateRaw(di)!)).toBe(inflateRawSync(di).toString("hex"));
      expect(looksLikeDocInfo(di, true, false)).toBe(true);
      expect(looksLikeDocInfo(new Uint8Array(inflateRawSync(di)), false, false)).toBe(true);
    }
    // 회귀: 고정 허프만 블록 (거리 부호가 원래 모자람) 을 '모자란 부호' 로 거절해 비공개 표본의 맞는 암호를 틀렸다고 했다
    const text = Buffer.from("한글 문서 DocInfo 레코드 반복 ".repeat(300));
    for (const strategy of [zlibConst.Z_FIXED, zlibConst.Z_DEFAULT_STRATEGY, zlibConst.Z_HUFFMAN_ONLY, zlibConst.Z_RLE]) {
      for (const level of [0, 1, 6, 9]) {
        for (const src of [text, randomBytes(5000), Buffer.alloc(70000)]) {
          const z = deflateRawSync(src, { level, strategy });
          expect(toHex(inflateRaw(new Uint8Array(z))!), `level ${level} strategy ${strategy}`).toBe(src.toString("hex"));
        }
      }
    }
    // rhwp 처럼 ID 대응표 (0x11) 레코드도 있어야 한다 — 문서 속성 레코드 하나뿐인 것은 거른다
    const rec = (tag: number, size: number) => {
      const b = new Uint8Array(4 + size);
      new DataView(b.buffer).setUint32(0, (size << 20) | tag, true);
      return b;
    };
    const props = rec(0x10, 26);
    const both = new Uint8Array([...props, ...rec(0x11, 72)]);
    expect(looksLikeDocInfo(props, false, false)).toBe(false);
    expect(looksLikeDocInfo(both, false, false)).toBe(true);
    expect(looksLikeDocInfo(new Uint8Array([...props, ...rec(0x12, 10)]), false, false)).toBe(false);
    expect(looksLikeDocInfo(both.subarray(0, 20), false, true)).toBe(true); // 앞부분만: 첫 레코드가 잘림
    expect(looksLikeDocInfo(both.subarray(0, 40), false, true)).toBe(true); // 둘째 (0x11) 가 잘림
    expect(looksLikeDocInfo(new Uint8Array([...props, ...rec(0x12, 10)]).subarray(0, 40), false, true)).toBe(false);
    // 아무 바이트 2만 번: 레코드 모양까지 맞는 것은 없어야 한다
    let ok = 0;
    for (let i = 0; i < 20000; i++) if (looksLikeDocInfo(new Uint8Array(randomBytes(1500)), true, false)) ok++;
    expect(ok).toBe(0);
  });
});

describe("OLE 그릇 쓰기", () => {
  it("미니 · 큰 스트림 · 저장소 · 빈 스트림 · 한글 이름을 cfb.ts 가 그대로 읽는다", () => {
    const entries: CfbWriteEntry[] = [
      { path: "\u0005HwpSummaryInformation", data: new Uint8Array(randomBytes(477)) },
      { path: "BodyText/Section0", data: new Uint8Array(randomBytes(4095)) },
      { path: "BodyText/Section1", data: new Uint8Array(randomBytes(4096)) },
      { path: "BodyText/Section10", data: new Uint8Array(randomBytes(70000)) },
      { path: "BinData/BIN0001.jpg", data: new Uint8Array(randomBytes(12345)) },
      { path: "Empty", data: new Uint8Array() },
      { path: "EmptyStorage", clsid: hex("00112233445566778899aabbccddeeff"), stateBits: 7 },
      { path: "한글/깊은/스트림", data: utf8("안녕") },
    ];
    for (let i = 0; i < 40; i++) entries.push({ path: `Many/S${i}`, data: new Uint8Array(randomBytes(i * 37)) });
    const bytes = writeCfb(entries, { root: { clsid: hex("ffeeddccbbaa99887766554433221100") } });
    const cfb = Cfb.open(bytes);
    for (const e of entries) {
      if (e.data) expect(toHex(cfb.stream(e.path)!), e.path).toBe(toHex(e.data));
      else expect(cfb.has(e.path)).toBe(true);
    }
    const back = readCfbForRewrite(bytes);
    expect(toHex(back.root.clsid!)).toBe("ffeeddccbbaa99887766554433221100");
    const st = back.entries.find((e) => e.path === "EmptyStorage")!;
    expect(toHex(st.clsid!)).toBe("00112233445566778899aabbccddeeff");
    expect(st.stateBits).toBe(7);
    checkDirectory(bytes);
  });

  it("FAT 섹터가 109개를 넘으면 DIFAT 섹터를 쓴다", () => {
    const big = new Uint8Array(randomBytes(8 * 1024 * 1024));
    const bytes = writeCfb([
      { path: "Big", data: big },
      { path: "Small", data: utf8("small") },
    ]);
    const dv = new DataView(bytes.buffer);
    expect(dv.getUint32(0x2c, true)).toBeGreaterThan(109);
    expect(dv.getUint32(0x48, true)).toBeGreaterThan(0);
    const cfb = Cfb.open(bytes);
    expect(createHash("sha1").update(cfb.stream("Big")!).digest("hex")).toBe(createHash("sha1").update(big).digest("hex"));
    expect(new TextDecoder().decode(cfb.stream("Small"))).toBe("small");
    checkDirectory(bytes);
  });

  it("이름 순서 규칙: 짧은 것 먼저 · 대소문자 무시", () => {
    expect(compareCfbNames("B", "aa")).toBeLessThan(0);
    expect(compareCfbNames("abc", "ABD")).toBeLessThan(0);
    expect(compareCfbNames("abc", "ABC")).toBe(0);
    expect(() => writeCfb([{ path: "a", data: utf8("1") }, { path: "A", data: utf8("2") }])).toThrow();
  });
});

/** 디렉터리를 날로 읽어 형제 나무가 이름 순서를 지키고 모두 검정인지, 빈 칸이 규격대로인지 본다 */
function checkDirectory(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(dv.getUint32(0x4c + i * 4, true));
  let d = dv.getUint32(0x44, true);
  while (d < 0xfffffffa) {
    for (let i = 0; i < 127; i++) fatSectors.push(dv.getUint32(512 * (d + 1) + i * 4, true));
    d = dv.getUint32(512 * (d + 1) + 127 * 4, true);
  }
  const fat = (s: number) => dv.getUint32(512 * (fatSectors[s >> 7] + 1) + (s & 127) * 4, true);
  const dir: { name: string; type: number; color: number; left: number; right: number; child: number }[] = [];
  for (let s = dv.getUint32(0x30, true); s < 0xfffffffa; s = fat(s)) {
    for (let k = 0; k < 4; k++) {
      const o = 512 * (s + 1) + k * 128;
      const len = dv.getUint16(o + 0x40, true);
      let name = "";
      for (let c = 0; c + 2 < len; c += 2) name += String.fromCharCode(dv.getUint16(o + c, true));
      dir.push({ name, type: bytes[o + 0x42], color: bytes[o + 0x43], left: dv.getUint32(o + 0x44, true), right: dv.getUint32(o + 0x48, true), child: dv.getUint32(o + 0x4c, true) });
    }
  }
  expect(dir[0].type).toBe(5);
  expect(dir[0].name).toBe("Root Entry");
  const NONE = 0xffffffff;
  for (const e of dir) {
    if (e.type === 0) {
      expect([e.left, e.right, e.child]).toEqual([NONE, NONE, NONE]);
      continue;
    }
    expect(e.color).toBe(1);
    if (e.left !== NONE) expect(compareCfbNames(dir[e.left].name, e.name)).toBeLessThan(0);
    if (e.right !== NONE) expect(compareCfbNames(e.name, dir[e.right].name)).toBeLessThan(0);
    if (e.type === 2) expect(e.child).toBe(NONE);
  }
  // 나무 전체가 이진 탐색 나무인지 (중위 순회가 정렬돼 있는지)
  const inorder = (i: number, acc: string[]) => {
    if (i === NONE) return acc;
    inorder(dir[i].left, acc);
    acc.push(dir[i].name);
    inorder(dir[i].right, acc);
    return acc;
  };
  for (const e of dir.filter((x) => x.type === 1 || x.type === 5)) {
    const names = inorder(e.child, []);
    for (let i = 1; i < names.length; i++) expect(compareCfbNames(names[i - 1], names[i])).toBeLessThan(0);
  }
}

describe("한글 문서 암호 풀기", () => {
  it("공개 표본은 암호가 없다 · 망가진 바이트도 false", () => {
    for (const f of SAMPLES) expect(hwpEncryption(read(f))).toEqual({ encrypted: false, distribution: false, version: 4 });
    expect(hwpEncryption(new Uint8Array(100))).toEqual({ encrypted: false, distribution: false, version: 0 });
    expect(hwpEncryption(read("test_file/sample.doc"))).toEqual({ encrypted: false, distribution: false, version: 0 });
  });

  it.each(SAMPLES)("암호를 걸고 다시 풀면 스트림이 원본과 같다: %s", async (f) => {
    const orig = read(f);
    const enc = await encryptHwp(orig, utf8("hwp-암호 test"));
    expect(hwpEncryption(enc)).toEqual({ encrypted: true, distribution: false, version: 4 });
    expect(Cfb.open(enc).stream("DocInfo")).not.toEqual(Cfb.open(orig).stream("DocInfo"));
    const t0 = performance.now();
    const dec = await decryptHwp(enc, "hwp-암호 test");
    const ms = performance.now() - t0;
    const size = Cfb.open(enc).entries.filter((e) => e.type === "stream" && isEncryptedStream(e.path)).reduce((n, e) => n + e.size, 0);
    console.log(`${f}: 암호 스트림 ${size} 바이트 풀기 ${ms.toFixed(0)}ms`);
    expect(hwpEncryption(dec)).toEqual({ encrypted: false, distribution: false, version: 4 });
    const a = streams(orig);
    const b = streams(dec);
    expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
    for (const [k, v] of a) if (k !== "FileHeader") expect(b.get(k), k).toBe(v);
    // FileHeader 는 EncryptVersion (44~47) 만 다르다
    const h0 = Cfb.open(orig).stream("FileHeader")!;
    const h1 = Cfb.open(dec).stream("FileHeader")!;
    expect(toHex(h1.subarray(0, 44))).toBe(toHex(h0.subarray(0, 44)));
    expect(toHex(h1.subarray(48))).toBe(toHex(h0.subarray(48)));
    checkDirectory(dec);
    // 풀어 낸 파일의 DocInfo · 본문이 zlib 으로 풀린다
    inflateRawSync(Cfb.open(dec).stream("DocInfo")!);
    inflateRawSync(Cfb.open(dec).stream("BodyText/Section0")!);
  });

  it("압축하지 않은 문서도 레코드 모양으로 암호를 확인한다", async () => {
    const { entries, root } = readCfbForRewrite(read("test_file/hwp-rs/hello_world.hwp"));
    for (const e of entries) {
      if (!e.data) continue;
      if (e.path === "DocInfo" || e.path.startsWith("BodyText/")) e.data = new Uint8Array(inflateRawSync(e.data));
      if (e.path === "FileHeader") {
        e.data = e.data.slice();
        e.data[36] &= ~1;
      }
    }
    const plain = writeCfb(entries, { root });
    const enc = await encryptHwp(plain, utf8("pw"));
    await expectError(decryptHwp(enc, "pW"), WRONG_PASSWORD);
    const dec = await decryptHwp(enc, "pw");
    expect(streams(dec).get("DocInfo")).toBe(streams(plain).get("DocInfo"));
    expect(streams(dec).get("BodyText/Section0")).toBe(streams(plain).get("BodyText/Section0"));
  });

  it("한글 암호: UTF-8 · 낮은 바이트 · CP949 로 건 파일을 모두 연다", async () => {
    const orig = read("test_file/hwp-rs/hello_world.hwp");
    const pw = "한글암호1";
    const want = streams(orig).get("DocInfo");
    for (const bytes of passwordCandidates(pw)) {
      const enc = await encryptHwp(orig, bytes);
      expect(streams(await decryptHwp(enc, pw)).get("DocInfo")).toBe(want);
      await expectError(decryptHwp(enc, "한글암호2"), WRONG_PASSWORD);
    }
    expect(passwordCandidates(pw)).toHaveLength(3);
  });

  it("틀린 암호 · 빈 암호", async () => {
    const enc = await encryptHwp(read("test_file/hwp-rs/image_fill.hwp"), utf8("secret"));
    for (const pw of ["", "Secret", "secret ", "secre", "1234"]) await expectError(decryptHwp(enc, pw), WRONG_PASSWORD);
    const empty = await encryptHwp(read("test_file/hwp-rs/shadow.hwp"), new Uint8Array());
    expect(hwpEncryption(await decryptHwp(empty, "")).encrypted).toBe(false);
  });

  it("배포용 · 다른 EncryptVersion · DRM 은 풀 수 없는 판", async () => {
    const orig = read("test_file/hwp-rs/outline.hwp");
    await expectError(decryptHwp(await encryptHwp(orig, utf8("a"), 4), "a"), UNSUPPORTED);
    expect(hwpEncryption(await encryptHwp(orig, utf8("a"), 4)).distribution).toBe(true);
    for (const v of [0, 1, 2, 3, 5]) await expectError(decryptHwp(await encryptHwp(orig, utf8("a"), 0, v), "a"), UNSUPPORTED);
    await expectError(decryptHwp(await encryptHwp(orig, utf8("a"), 0x10), "a"), UNSUPPORTED);
  });

  it("암호 없는 파일은 그대로 돌려준다 · HWP 가 아니면 오류", async () => {
    const orig = read("test_file/hwp-rs/outline.hwp");
    expect(await decryptHwp(orig, "x")).toBe(orig);
    await expectError(decryptHwp(read("test_file/sample.doc"), "x"), "HWP 5.0 문서가 아닙니다");
    await expectError(decryptHwp(new Uint8Array(10), "x"), "HWP 5.0 문서가 아닙니다");
  });

  it("망가진 파일도 8초 안에 끝난다", async () => {
    const enc = await encryptHwp(read("test_file/hwp-rs/image_fill.hwp"), utf8("pw"));
    const cases: Uint8Array[] = [];
    cases.push(enc.slice(0, enc.length >> 1)); // 반만
    cases.push(enc.slice(0, 1536)); // 머리말 + 조금
    const noise = new Uint8Array(randomBytes(1024 * 1024));
    noise.set(enc.subarray(0, 512)); // 머리말만 진짜
    cases.push(noise);
    const badHeader = enc.slice();
    new DataView(badHeader.buffer).setUint32(0x2c, 0xfffffff0, true); // FAT 섹터 수 엉터리
    cases.push(badHeader);
    const badDir = enc.slice();
    for (let i = 0; i < 512; i++) badDir[512 * (new DataView(enc.buffer).getUint32(0x30, true) + 1) + i] = 0xff;
    cases.push(badDir);
    for (const [i, c] of cases.entries()) {
      const t0 = performance.now();
      let result = "ok";
      try {
        await decryptHwp(c, "pw");
      } catch (e) {
        result = (e as Error).message;
      }
      const ms = performance.now() - t0;
      console.log(`망가진 파일 ${i}: ${result} (${ms.toFixed(0)}ms)`);
      expect(ms).toBeLessThan(8000);
    }
  }, 60000);

  it("속도: 1MB 스트림 풀기", async () => {
    const data = new Uint8Array(randomBytes(1024 * 1024));
    const key = await deriveHwpKey(utf8("speed"));
    const t0 = performance.now();
    const enc = new HwpCfb1(key).update(data, false);
    const t1 = performance.now();
    const dec = new HwpCfb1(key).update(enc, true);
    const t2 = performance.now();
    console.log(`1MB 암호화 ${(t1 - t0).toFixed(0)}ms · 풀기 ${(t2 - t1).toFixed(0)}ms`);
    expect(toHex(dec.subarray(0, 64))).toBe(toHex(data.subarray(0, 64)));
    expect(t2 - t1).toBeLessThan(5000);
  }, 30000);

  const PRIVATE = ["test_file/private/external/naver_annual_report.hwp", "test_file/private/external/naver_work_report.hwp", "test_file/private/external/hancom_spec.hwp"];
  it.skipIf(!PRIVATE.every(existsSync))("비공개 표본의 DocInfo 도 확인기를 통과한다", () => {
    for (const f of PRIVATE) {
      const di = Cfb.open(read(f)).stream("DocInfo")!;
      expect(toHex(inflateRaw(di)!), f).toBe(inflateRawSync(di).toString("hex"));
      expect(looksLikeDocInfo(di, true, false), f).toBe(true);
      expect(looksLikeDocInfo(di.subarray(0, 600), true, true), f).toBe(true);
    }
  });
  it.skipIf(!PRIVATE.every(existsSync))("비공개 표본 (BinData 2MB) 왕복", async () => {
    for (const f of PRIVATE.slice(0, 2)) { // hancom_spec 은 배포용이라 암호를 걸어도 풀 수 없는 판
      const orig = read(f);
      const enc = await encryptHwp(orig, utf8("big"));
      const t0 = performance.now();
      const dec = await decryptHwp(enc, "big");
      console.log(`${f}: 풀기 ${(performance.now() - t0).toFixed(0)}ms`);
      const a = streams(orig);
      const b = streams(dec);
      for (const [k, v] of a) if (k !== "FileHeader") expect(b.get(k), k).toBe(v);
    }
  }, 60000);

  it.skipIf(!existsSync("test_file/private/external/hancom_spec.hwp"))("배포용 표본은 distribution 으로 본다", () => {
    expect(hwpEncryption(read("test_file/private/external/hancom_spec.hwp"))).toEqual({ encrypted: false, distribution: true, version: 4 });
  });

  // rhwp (MIT) samples/hwp3-sample16-hwp5-2024-password-123456.hwp — 한글 2024 가 암호 123456 으로 저장한 실제 문서
  const REAL = "test_file/private/hwpcrypt/hwp3-sample16-hwp5-2024-password-123456.hwp";
  it.skipIf(!existsSync(REAL))("실제 한컴 암호 표본 (rhwp sample16, 암호 123456) 을 푼다", async () => {
    const enc = read(REAL);
    expect(hwpEncryption(enc)).toEqual({ encrypted: true, distribution: false, version: 4 });
    for (const pw of ["wrong-fixture-password", "", "1234567", "12345"]) await expectError(decryptHwp(enc, pw), WRONG_PASSWORD);
    const t0 = performance.now();
    const dec = await decryptHwp(enc, "123456");
    console.log(`${REAL}: 풀기 ${(performance.now() - t0).toFixed(0)}ms`);
    expect(hwpEncryption(dec)).toEqual({ encrypted: false, distribution: false, version: 4 });
    checkDirectory(dec);
    const a = Cfb.open(enc);
    const b = Cfb.open(dec);
    // 암호가 걸리지 않는 스트림은 그대로
    const plainStreams = a.entries.filter((e) => e.type === "stream" && e.path !== "FileHeader" && !isEncryptedStream(e.path)).map((e) => e.path);
    expect(plainStreams).toHaveLength(2); // 요약 정보 · DocOptions/_LinkDoc
    for (const p of plainStreams) expect(toHex(b.stream(p)!), p).toBe(toHex(a.stream(p)!));
    // DocInfo: 레코드 527 개, 문서 속성 · ID 대응표로 시작
    const docInfo = new Uint8Array(inflateRawSync(b.stream("DocInfo")!));
    const tags: number[] = [];
    const dv = new DataView(docInfo.buffer, docInfo.byteOffset, docInfo.byteLength);
    for (let p = 0; p + 4 <= docInfo.length; ) {
      const h = dv.getUint32(p, true);
      let size = h >>> 20;
      p += 4;
      if (size === 0xfff) {
        size = dv.getUint32(p, true);
        p += 4;
      }
      tags.push(h & 0x3ff);
      p += size;
    }
    expect(tags.length).toBe(527);
    expect(tags.slice(0, 2)).toEqual([0x10, 0x11]);
    // 본문: rhwp 기대값 — 맨 위 문단 1058 개 (수준 0 의 문단 머리 레코드)
    const body = new Uint8Array(inflateRawSync(b.stream("BodyText/Section0")!));
    const bv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    let top = 0;
    const text: string[] = [];
    for (let p = 0; p + 4 <= body.length; ) {
      const h = bv.getUint32(p, true);
      let size = h >>> 20;
      p += 4;
      if (size === 0xfff) {
        size = bv.getUint32(p, true);
        p += 4;
      }
      if ((h & 0x3ff) === 0x42 && ((h >>> 10) & 0x3ff) === 0) top++;
      if ((h & 0x3ff) === 0x43) {
        // 문단 글: 글자 컨트롤 (0 · 10 · 13 · 24~31) 은 1 칸, 다른 32 미만 컨트롤은 8 칸
        for (let i = 0; i + 1 < size; ) {
          const c = bv.getUint16(p + i, true);
          if (c >= 32) text.push(String.fromCharCode(c));
          else text.push(" ");
          i += c >= 32 || [0, 10, 13, 24, 25, 26, 27, 28, 29, 30, 31].includes(c) ? 2 : 16;
        }
        text.push("\n");
      }
      p += size;
    }
    expect(top).toBe(1058);
    // BinData: NoCompress 로 적힌 BIN0001 · BIN0002 (GIF) 는 압축을 풀어 두었고 (한컴은 압축해 둔다), 나머지는 압축된 채로 풀린다
    expect(new TextDecoder("latin1").decode(b.stream("BinData/BIN0001.gif")!.subarray(0, 6))).toBe("GIF89a");
    expect(new TextDecoder("latin1").decode(b.stream("BinData/BIN0002.gif")!.subarray(0, 6))).toBe("GIF87a");
    expect(b.stream("BinData/BIN0001.gif")!.length).toBe(2905);
    expect(new TextDecoder("latin1").decode(inflateRawSync(b.stream("BinData/BIN0004.bmp")!).subarray(0, 2))).toBe("BM");
    expect(inflateRawSync(b.stream("BinData/BIN0007.wmf")!).length).toBe(82980);
    // 같은 문서를 한컴이 HWPX 로 저장한 rhwp 표본이 있으면 글자 (한글 음절 · 영문 · 숫자) 개수를 대조
    // (저장한 판이 달라 조금 다르다 — 실측 한글 음절 30538 : 30316)
    const HWPX = "test_file/private/hwp3/rhwp/hwp3-sample16-hwp5.hwpx";
    if (existsSync(HWPX)) {
      let sec = "";
      for (const e of readZip(read(HWPX))) if (e.name === "Contents/section0.xml") sec = new TextDecoder().decode(await inflate(e));
      const count = (s: string) => {
        const m = new Map<string, number>();
        for (const c of s.match(/[가-힣A-Za-z0-9]/g) ?? []) m.set(c, (m.get(c) ?? 0) + 1);
        return m;
      };
      const ours = count(text.join(""));
      const theirs = count([...sec.matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((m) => m[1]).join(""));
      let total = 0;
      let common = 0;
      for (const [c, n] of ours) {
        total += n;
        common += Math.min(n, theirs.get(c) ?? 0);
      }
      console.log(`글자 ${total} 중 한컴 HWPX 와 겹치는 것 ${common} (${((common / total) * 100).toFixed(2)}%)`);
      expect(total).toBeGreaterThan(30000);
      expect(common / total).toBeGreaterThan(0.98);
    }
  }, 120_000);

  const REAL_HWPX = "test_file/private/hwpcrypt/HWP5-password-123456.hwpx";
  it.skipIf(!existsSync(REAL_HWPX))("HWPX 암호 표본은 HWP 5.0 이 아니라 여기서 다루지 않는다 (OLE 가 아닌 ZIP)", async () => {
    expect(hwpEncryption(read(REAL_HWPX))).toEqual({ encrypted: false, distribution: false, version: 0 });
    await expectError(decryptHwp(read(REAL_HWPX), "123456"), "HWP 5.0 문서가 아닙니다");
  });
});
