/** Client tag-name rules follow the server's Python whitespace (US3 review round 4). */
import { describe, expect, it } from "vitest";

import { comparableName, trimName } from "@/lib/tags/names";

const c = String.fromCharCode;

describe("tag names", () => {
  it("trims like Python str.strip: U+FEFF kept, U+0085 and U+001C removed", () => {
    expect(trimName("  work ")).toBe("work");
    expect(trimName(c(0xfeff) + "work")).toBe(c(0xfeff) + "work");
    expect(trimName("work" + c(0x85))).toBe("work");
    expect(trimName(c(0x1c) + "work")).toBe("work");
  });

  it("compares NFC, collapsed and per-character lowercase", () => {
    expect(comparableName("Work   Items")).toBe("work items");
    expect(comparableName("cafe" + c(0x301))).toBe("caf" + c(0xe9));
    // Per character: a final capital sigma lowercases to σ, as in Postgres, not ς.
    expect(comparableName("ΟΔΟΣ")).toBe("οδοσ");
  });
});
