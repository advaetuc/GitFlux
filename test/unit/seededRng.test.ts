import { describe, it, expect } from "vitest";
import { mulberry32 } from "../../src/core/seededRng";

describe("seededRng", () => {
  it("produces deterministic sequences in [0, 1) for a given seed", () => {
    const a = mulberry32(123456);
    const b = mulberry32(123456);
    const seqA = Array.from({ length: 20 }, () => a());
    const seqB = Array.from({ length: 20 }, () => b());

    expect(seqA).toEqual(seqB);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("produces distinct sequences for different seeds", () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    expect(a()).not.toBe(b());
  });
});
