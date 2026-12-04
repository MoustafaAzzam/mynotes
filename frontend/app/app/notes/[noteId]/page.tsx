import type { Metadata } from "next";

import { ExistingNoteScreen } from "@/components/editor/note-screens";

export const metadata: Metadata = { title: "Note" };

/** `/app/notes/[noteId]` (T077): load the note, or "Note not found" for a 404. */
export default async function NotePage({ params }: { params: Promise<{ noteId: string }> }) {
  const { noteId } = await params;
  return <ExistingNoteScreen noteId={noteId} />;
}
