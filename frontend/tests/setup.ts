import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom lacks layout and clipboard APIs that ProseMirror (Tiptap) uses (T056 finding 5).
// Some test files run in the node environment, without a window.
if (typeof window !== "undefined") {
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 };
  const rangeProto = window.Range.prototype as unknown as Record<string, unknown>;
  rangeProto.getClientRects ??= () => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator],
  });
  rangeProto.getBoundingClientRect ??= () => ({ ...rect, toJSON: () => rect });
  document.elementFromPoint ??= () => null;
  globalThis.ClipboardEvent ??= class extends Event {
    clipboardData = null;
  } as unknown as typeof ClipboardEvent;
}

afterEach(() => {
  cleanup();
});
