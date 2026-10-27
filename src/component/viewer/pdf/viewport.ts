/** pdf.js PageViewport 와 같은 계산 (pdf.js 가 클래스를 내보내지 않아서). 자르기 상자 · 빈 쪽에도 쓴다. */

export class Viewport {
  viewBox: number[];
  userUnit: number;
  scale: number;
  rotation: number;
  offsetX: number;
  offsetY: number;
  transform: number[];
  width: number;
  height: number;

  constructor({ viewBox, userUnit = 1, scale, rotation, offsetX = 0, offsetY = 0, dontFlip = false }: { viewBox: number[]; userUnit?: number; scale: number; rotation: number; offsetX?: number; offsetY?: number; dontFlip?: boolean }) {
    this.viewBox = viewBox;
    this.userUnit = userUnit;
    this.scale = scale;
    this.rotation = rotation;
    this.offsetX = offsetX;
    this.offsetY = offsetY;
    const s = scale * userUnit;
    const cx = (viewBox[2] + viewBox[0]) / 2;
    const cy = (viewBox[3] + viewBox[1]) / 2;
    let r = rotation % 360;
    if (r < 0) r += 360;
    let [a, b, c, d] = r === 180 ? [-1, 0, 0, 1] : r === 90 ? [0, 1, 1, 0] : r === 270 ? [0, -1, -1, 0] : [1, 0, 0, -1];
    if (dontFlip) {
      c = -c;
      d = -d;
    }
    let ox: number, oy: number;
    if (a === 0) {
      ox = Math.abs(cy - viewBox[1]) * s + offsetX;
      oy = Math.abs(cx - viewBox[0]) * s + offsetY;
      this.width = (viewBox[3] - viewBox[1]) * s;
      this.height = (viewBox[2] - viewBox[0]) * s;
    } else {
      ox = Math.abs(cx - viewBox[0]) * s + offsetX;
      oy = Math.abs(cy - viewBox[1]) * s + offsetY;
      this.width = (viewBox[2] - viewBox[0]) * s;
      this.height = (viewBox[3] - viewBox[1]) * s;
    }
    this.transform = [a * s, b * s, c * s, d * s, ox - a * s * cx - c * s * cy, oy - b * s * cx - d * s * cy];
  }

  get rawDims() {
    const [x0, y0, x1, y1] = this.viewBox;
    return { pageWidth: (x1 - x0) * this.userUnit, pageHeight: (y1 - y0) * this.userUnit, pageX: x0 * this.userUnit, pageY: y0 * this.userUnit };
  }

  clone({ scale = this.scale, rotation = this.rotation, offsetX = this.offsetX, offsetY = this.offsetY, dontFlip = false } = {}) {
    return new Viewport({ viewBox: this.viewBox.slice(), userUnit: this.userUnit, scale, rotation, offsetX, offsetY, dontFlip });
  }

  convertToViewportPoint(x: number, y: number): [number, number] {
    const m = this.transform;
    return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
  }

  convertToViewportRectangle(r: number[]): number[] {
    const a = this.convertToViewportPoint(r[0], r[1]);
    const b = this.convertToViewportPoint(r[2], r[3]);
    return [a[0], a[1], b[0], b[1]];
  }

  convertToPdfPoint(x: number, y: number): [number, number] {
    const m = this.transform;
    const det = m[0] * m[3] - m[1] * m[2];
    return [(x * m[3] - y * m[2] + m[2] * m[5] - m[4] * m[3]) / det, (-x * m[1] + y * m[0] + m[4] * m[1] - m[5] * m[0]) / det];
  }
}
