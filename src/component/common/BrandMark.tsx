import appIcon from "../../../src-tauri/icons/64x64.png";

/** 툴바 로고 — 앱 아이콘 파일을 그대로 쓴다 (원본 src-tauri/icons/source.png · 아이콘을 바꾸면 같이 바뀐다). */
export default function BrandMark({ size = 22 }: { size?: number }) {
  return <img src={appIcon} width={size} height={size} alt="" aria-hidden="true" draggable={false} />;
}
