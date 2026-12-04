import type { Metadata } from "next";

import { NewNoteScreen } from "@/components/editor/note-screens";

export const metadata: Metadata = { title: "New note" };

/** `/app/notes/new` (T077): an unsaved draft; nothing exists on the server until Save. */
export default function NewNotePage() {
  return <NewNoteScreen />;
}
