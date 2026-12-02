import { describe, expect, it } from "vitest";

import { cn } from "@/lib/utils";

describe("test harness", () => {
  it("resolves the @ alias and runs", () => {
    expect(cn("a", false && "b", "c")).toBe("a c");
  });
});
