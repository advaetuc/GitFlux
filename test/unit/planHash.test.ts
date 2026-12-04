import { describe, it, expect } from "vitest";
import { fnv1a32 } from "../../src/core/planHash";

describe("planHash (fnv1a32)", () => {
  it("matches exact FNV-1a 32-bit specification test vectors", () => {
    expect(fnv1a32("")).toBe("811c9dc5");
    expect(fnv1a32("a")).toBe("e40c292c");
    expect(fnv1a32("foobar")).toBe("bf9cf968");
  });

  it("handles multi-byte UTF-8 and surrogate pairs deterministically", () => {
    const h1 = fnv1a32("café 🚀");
    const h2 = fnv1a32("café 🚀");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{8}$/);

    // Lone high surrogate fallback
    const hLone = fnv1a32("a\uD800b");
    expect(hLone).toMatch(/^[0-9a-f]{8}$/);

    // 3-byte BMP non-ASCII character
    const hBmp = fnv1a32("中");
    expect(hBmp).toMatch(/^[0-9a-f]{8}$/);
  });
});
