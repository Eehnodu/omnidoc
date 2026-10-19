import { describe, expect, it } from "vitest";
import { imageUrl } from "./imageUrl";

describe("imageUrl", () => {
  it("data: URL은 그대로 둔다", () => {
    expect(imageUrl("data:image/png;base64,AA", true)).toBe("data:image/png;base64,AA");
  });

  it("열쇠는 운영체제에 맞는 omnidoc 주소로 바꾼다", () => {
    expect(imageUrl("omnidoc-image:3/BIN0001.png", true)).toBe("http://omnidoc.localhost/3/BIN0001.png");
    expect(imageUrl("omnidoc-image:3/BIN0001.png", false)).toBe("omnidoc://localhost/3/BIN0001.png");
  });
});
