import type { Metadata } from "next";

import { NoteList } from "@/components/notes/note-list";

export const metadata: Metadata = { title: "Notes" };

/** `/app`: the notes workspace (T078). */
export default function WorkspacePage() {
  return <NoteList />;
}
