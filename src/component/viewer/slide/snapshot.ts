/** 그려진 슬라이드 (HTML) 를 PNG 로: SVG foreignObject 에 담아 캔버스에 그린다. 그림은 data URL 로 바꿔 넣는다 (SVG 그림은 바깥 파일을 못 읽는다) */

async function toDataUrl(src: string): Promise<string> {
  if (src.startsWith("data:")) return src;
  const blob = await (await fetch(src)).blob();
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(blob);
  });
}

let cssCache: string | null = null;
function slideCss(): string {
  if (cssCache !== null) return cssCache;
  const out: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const r of Array.from(rules)) if (r.cssText.includes(".sl-")) out.push(r.cssText);
  }
  cssCache = out.join("\n");
  return cssCache;
}

/** base64 PNG (머리 없이) */
export async function slideToPng(el: HTMLElement, w: number, h: number, scale = 2): Promise<string> {
  const clone = el.cloneNode(true) as HTMLElement;
  const imgs = Array.from(clone.querySelectorAll("img"));
  await Promise.all(imgs.map(async (img) => (img.src = await toDataUrl(img.getAttribute("src") ?? ""))));
  const svgImgs = Array.from(clone.querySelectorAll("image"));
  await Promise.all(
    svgImgs.map(async (img) => {
      const href = img.getAttribute("href") ?? img.getAttribute("xlink:href") ?? "";
      if (href) img.setAttribute("href", await toDataUrl(href));
    }),
  );
  // 배경 그림 (style background-image: url(blob:…))
  const withBg = [clone, ...Array.from(clone.querySelectorAll<HTMLElement>("[style*='url(']"))];
  await Promise.all(
    withBg.map(async (n) => {
      const m = /url\(["']?(blob:[^"')]+)["']?\)/.exec(n.getAttribute("style") ?? "");
      if (m) n.setAttribute("style", (n.getAttribute("style") ?? "").replace(m[1], await toDataUrl(m[1])));
    }),
  );
  const xhtml = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w * scale}" height="${h * scale}"><foreignObject x="0" y="0" width="${w}" height="${h}" transform="scale(${scale})"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;position:relative;overflow:hidden"><style>${slideCss().replace(/</g, "\\3c ")}</style>${xhtml}</div></foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1];
}
