import type { Metadata } from "next";
import { Suspense } from "react";

import { NoteList } from "@/components/notes/note-list";

export const metadata: Metadata = { title: "Notes" };

/** `/app`: the notes workspace (T078, T093). */
export default function WorkspacePage() {
  // NoteList reads the URL query (useSearchParams).
  return (
    <Suspense>
      <NoteList />
    </Suspense>
  );
}
