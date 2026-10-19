/** Rust가 그림 대신 넘겨준 열쇠 (src-tauri/src/images.rs의 KEY_PREFIX) */
const KEY_PREFIX = "omnidoc-image:";

/**
 * 문서의 그림 값을 img src로 쓸 주소로 바꾼다. data: URL은 그대로 두고,
 * 열쇠는 앱이 등록한 omnidoc:// 주소로 바꾼다. Windows(WebView2)에서는 사용자 정의 주소가
 * http://<이름>.localhost 꼴이다.
 */
export function imageUrl(value: string, windows = navigator.userAgent.includes("Windows")): string {
  if (!value.startsWith(KEY_PREFIX)) return value;
  const key = value.slice(KEY_PREFIX.length);
  return windows ? `http://omnidoc.localhost/${key}` : `omnidoc://localhost/${key}`;
}

export function withImageUrls<T extends { images: Record<string, string> }>(doc: T): T {
  const images = Object.fromEntries(Object.entries(doc.images).map(([name, value]) => [name, imageUrl(value)]));
  return { ...doc, images };
}
