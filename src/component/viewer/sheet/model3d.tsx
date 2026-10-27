/** 3D 모델 (GLB): 읽기 · WebGL 로 그리기 · 끌어서 돌리기 · 대체 그림(PNG) 만들기 */
import { CSSProperties, useEffect, useRef } from "react";

interface Mesh {
  pos: Float32Array;
  nor: Float32Array;
  idx: Uint32Array;
  color: [number, number, number, number];
}

export interface Glb {
  meshes: Mesh[];
  min: [number, number, number];
  max: [number, number, number];
}

const cache = new Map<string, Glb | null>();

function dataUrlBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type M4 = number[];
const ident = (): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a: M4, b: M4): M4 {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function trs(t?: number[], q?: number[], s?: number[]): M4 {
  const [x, y, z, w] = q ?? [0, 0, 0, 1];
  const [sx, sy, sz] = s ?? [1, 1, 1];
  const m = [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t?.[0] ?? 0, t?.[1] ?? 0, t?.[2] ?? 0, 1,
  ];
  return m;
}
const apply = (m: M4, x: number, y: number, z: number, w = 1): [number, number, number] => [m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w, m[2] * x + m[6] * y + m[10] * z + m[14] * w];

/** GLB (glTF 2.0 바이너리) → 메시들 (노드 변환을 적용한 월드 좌표) */
export function parseGlb(bytes: Uint8Array): Glb | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || dv.getUint32(0, true) !== 0x46546c67) return null;
  let p = 12;
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  let bin: Uint8Array | null = null;
  while (p + 8 <= bytes.length) {
    const len = dv.getUint32(p, true);
    const type = dv.getUint32(p + 4, true);
    const body = bytes.subarray(p + 8, p + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === 0x004e4942) bin = body;
    p += 8 + len;
  }
  if (!json || !bin) return null;
  const binBuf = bin;
  const accessor = (i: number): { data: Float32Array | Uint32Array; size: number } => {
    const a = json.accessors[i];
    const view = json.bufferViews[a.bufferView ?? 0];
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type as string] ?? 1;
    const comp = a.componentType;
    const bytesPer = comp === 5126 || comp === 5125 ? 4 : comp === 5123 || comp === 5122 ? 2 : 1;
    const stride = view.byteStride || size * bytesPer;
    const base = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const out = comp === 5126 ? new Float32Array(a.count * size) : new Uint32Array(a.count * size);
    const v = new DataView(binBuf.buffer, binBuf.byteOffset, binBuf.byteLength);
    for (let k = 0; k < a.count; k++)
      for (let c = 0; c < size; c++) {
        const at = base + k * stride + c * bytesPer;
        out[k * size + c] = comp === 5126 ? v.getFloat32(at, true) : comp === 5125 ? v.getUint32(at, true) : comp === 5123 ? v.getUint16(at, true) : comp === 5121 ? v.getUint8(at) : comp === 5122 ? v.getInt16(at, true) : v.getInt8(at);
      }
    return { data: out, size };
  };
  const meshes: Mesh[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const visit = (ni: number, parent: M4, depth: number) => {
    if (depth > 64) return;
    const node = json.nodes[ni];
    const local = node.matrix ? (node.matrix as number[]) : trs(node.translation, node.rotation, node.scale);
    const world = mul(parent, local);
    if (node.mesh !== undefined) {
      for (const prim of json.meshes[node.mesh].primitives ?? []) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        if (prim.attributes?.POSITION === undefined) continue;
        const pos = accessor(prim.attributes.POSITION).data as Float32Array;
        const count = pos.length / 3;
        const wp = new Float32Array(pos.length);
        for (let k = 0; k < count; k++) {
          const [x, y, z] = apply(world, pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
          wp.set([x, y, z], k * 3);
          min[0] = Math.min(min[0], x);
          min[1] = Math.min(min[1], y);
          min[2] = Math.min(min[2], z);
          max[0] = Math.max(max[0], x);
          max[1] = Math.max(max[1], y);
          max[2] = Math.max(max[2], z);
        }
        const idx = prim.indices !== undefined ? Uint32Array.from(accessor(prim.indices).data) : Uint32Array.from({ length: count }, (_, k) => k);
        let nor: Float32Array;
        if (prim.attributes.NORMAL !== undefined) {
          const n0 = accessor(prim.attributes.NORMAL).data as Float32Array;
          nor = new Float32Array(n0.length);
          for (let k = 0; k < count; k++) {
            const [x, y, z] = apply(world, n0[k * 3], n0[k * 3 + 1], n0[k * 3 + 2], 0);
            const l = Math.hypot(x, y, z) || 1;
            nor.set([x / l, y / l, z / l], k * 3);
          }
        } else {
          // 면 법선
          nor = new Float32Array(wp.length);
          for (let t = 0; t + 2 < idx.length; t += 3) {
            const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
            const ux = wp[b * 3] - wp[a * 3], uy = wp[b * 3 + 1] - wp[a * 3 + 1], uz = wp[b * 3 + 2] - wp[a * 3 + 2];
            const vx = wp[c * 3] - wp[a * 3], vy = wp[c * 3 + 1] - wp[a * 3 + 1], vz = wp[c * 3 + 2] - wp[a * 3 + 2];
            const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            for (const v of [a, b, c]) {
              nor[v * 3] += nx;
              nor[v * 3 + 1] += ny;
              nor[v * 3 + 2] += nz;
            }
          }
          for (let k = 0; k < count; k++) {
            const l = Math.hypot(nor[k * 3], nor[k * 3 + 1], nor[k * 3 + 2]) || 1;
            nor[k * 3] /= l;
            nor[k * 3 + 1] /= l;
            nor[k * 3 + 2] /= l;
          }
        }
        const mat = prim.material !== undefined ? json.materials?.[prim.material] : undefined;
        const c = mat?.pbrMetallicRoughness?.baseColorFactor ?? [0.75, 0.75, 0.75, 1];
        meshes.push({ pos: wp, nor, idx, color: [c[0], c[1], c[2], c[3] ?? 1] });
      }
    }
    for (const ch of node.children ?? []) visit(ch, world, depth + 1);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  const roots: number[] = scene?.nodes ?? json.nodes?.map((_: unknown, i: number) => i) ?? [];
  for (const r of roots) visit(r, ident(), 0);
  if (!meshes.length) return null;
  return { meshes, min, max };
}

export function loadGlb(url: string): Glb | null {
  if (cache.has(url)) return cache.get(url)!;
  let g: Glb | null = null;
  try {
    g = parseGlb(dataUrlBytes(url));
  } catch {
    g = null;
  }
  cache.set(url, g);
  return g;
}

/** 모델 단위 → 미터 · 가운데 (Excel 의 meterPerModelUnit · preTrans 에 쓴다) */
export function glbFit(g: Glb): [number, number, number, number] {
  const size = Math.max(g.max[0] - g.min[0], g.max[1] - g.min[1], g.max[2] - g.min[2]) || 1;
  return [1 / size, (g.min[0] + g.max[0]) / 2, (g.min[1] + g.max[1]) / 2, (g.min[2] + g.max[2]) / 2];
}

const VS = `attribute vec3 p; attribute vec3 n; uniform mat4 m; uniform mat4 r; varying vec3 vn; void main(){ vn = (r * vec4(n,0.0)).xyz; gl_Position = m * vec4(p,1.0); }`;
const FS = `precision mediump float; varying vec3 vn; uniform vec4 c; void main(){ vec3 l = normalize(vec3(0.4,0.7,0.9)); float d = max(dot(normalize(vn), l), 0.0); vec3 col = c.rgb * (0.35 + 0.75 * d) + vec3(0.06) * pow(d, 16.0); gl_FragColor = vec4(col, c.a); }`;

function rotMatrix(rot: [number, number, number]): M4 {
  const [ax, ay, az] = rot.map((d) => (d * Math.PI) / 180);
  const rx = [1, 0, 0, 0, 0, Math.cos(ax), Math.sin(ax), 0, 0, -Math.sin(ax), Math.cos(ax), 0, 0, 0, 0, 1];
  const ry = [Math.cos(ay), 0, -Math.sin(ay), 0, 0, 1, 0, 0, Math.sin(ay), 0, Math.cos(ay), 0, 0, 0, 0, 1];
  const rz = [Math.cos(az), Math.sin(az), 0, 0, -Math.sin(az), Math.cos(az), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return mul(rz, mul(ry, rx));
}

/** 그리기 (캔버스에) */
export function drawGlb(canvas: HTMLCanvasElement, g: Glb, rot: [number, number, number]): boolean {
  const gl = canvas.getContext("webgl", { preserveDrawingBuffer: true, premultipliedAlpha: false, alpha: true });
  if (!gl) return false;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  gl.getExtension("OES_element_index_uint");
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const [s, cx, cy, cz] = glbFit(g);
  const aspect = canvas.width / Math.max(1, canvas.height);
  // 가운데로 옮기고 크기를 맞춘 뒤 돌리고, 정사영 비슷한 원근
  const center = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cx, -cy, -cz, 1];
  const scale = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
  const r = rotMatrix(rot);
  const proj = [aspect > 1 ? 1 / aspect : 1, 0, 0, 0, 0, aspect > 1 ? 1 : aspect, 0, 0, 0, 0, -0.5, 0, 0, 0, 0, 1];
  const m = mul(proj, mul(r, mul(scale, center)));
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, "m"), false, new Float32Array(m));
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, "r"), false, new Float32Array(r));
  const pl = gl.getAttribLocation(prog, "p");
  const nl = gl.getAttribLocation(prog, "n");
  for (const mesh of g.meshes) {
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(pl);
    gl.vertexAttribPointer(pl, 3, gl.FLOAT, false, 0, 0);
    const nb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nb);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.nor, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(nl);
    gl.vertexAttribPointer(nl, 3, gl.FLOAT, false, 0, 0);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
    gl.uniform4fv(gl.getUniformLocation(prog, "c"), new Float32Array(mesh.color));
    gl.drawElements(gl.TRIANGLES, mesh.idx.length, gl.UNSIGNED_INT, 0);
  }
  return true;
}

/** 대체 그림 (PNG data URL) */
export function snapshotGlb(g: Glb, rot: [number, number, number], w: number, h: number): string | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = Math.max(16, Math.round(w * 2));
  c.height = Math.max(16, Math.round(h * 2));
  if (!drawGlb(c, g, rot)) return null;
  return c.toDataURL("image/png");
}

/** 시트 위 3D 모델: 끌면 돈다 (Shift 를 누르면 그림처럼 옮긴다) */
export function Model3dView({ url, fallback, rot, style, onMouseDown, onSelect, onRotate }: { url: string; fallback?: string; rot: [number, number, number]; style: CSSProperties; onMouseDown: (e: React.MouseEvent) => void; onSelect: () => void; onRotate: (rot: [number, number, number], done: boolean) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = Number(style.width) || 100;
  const h = Number(style.height) || 100;
  const g = loadGlb(url);
  const live = useRef(rot);
  live.current = rot;
  useEffect(() => {
    if (ref.current && g) drawGlb(ref.current, g, rot);
  }, [g, rot, w, h]);
  if (!g) return fallback ? <img src={fallback} alt="3D 모델" style={{ ...style, position: "absolute" }} onMouseDown={onMouseDown} draggable={false} /> : null;
  return (
    <canvas
      ref={ref}
      className="sg-model3d"
      width={Math.round(w * 2)}
      height={Math.round(h * 2)}
      style={{ ...style, position: "absolute" }}
      title="끌어서 돌리기 · Shift+끌기로 옮기기"
      onMouseDown={(e) => {
        if (e.shiftKey || e.button !== 0) return onMouseDown(e);
        e.stopPropagation();
        e.preventDefault();
        onSelect();
        const sx = e.clientX;
        const sy = e.clientY;
        const start = live.current;
        const move = (ev: MouseEvent) => {
          const next: [number, number, number] = [start[0] + (ev.clientY - sy) * 0.6, start[1] + (ev.clientX - sx) * 0.6, start[2]];
          if (ref.current) drawGlb(ref.current, g, next);
          onRotate(next, false);
        };
        const up = (ev: MouseEvent) => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
          onRotate([start[0] + (ev.clientY - sy) * 0.6, start[1] + (ev.clientX - sx) * 0.6, start[2]], true);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }}
    />
  );
}

export const VIEW_PRESETS: { label: string; rot: [number, number, number] }[] = [
  { label: "정면", rot: [0, 0, 0] },
  { label: "왼쪽 위", rot: [-20, -30, 0] },
  { label: "오른쪽 위", rot: [-20, 30, 0] },
  { label: "위쪽", rot: [-90, 0, 0] },
  { label: "아래쪽", rot: [90, 0, 0] },
  { label: "왼쪽", rot: [0, -90, 0] },
  { label: "오른쪽", rot: [0, 90, 0] },
  { label: "뒤쪽", rot: [0, 180, 0] },
];
