// src/__tests__/sample.test.ts
import { describe, it, expect } from "vitest";

describe("CI pipeline smoke test", () => {
  it("intentionally fails to verify the merge block works", () => {
    expect(true).toBe(false);
  });
});