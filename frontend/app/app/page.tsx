import type { Metadata } from "next";
import { NotebookPen } from "lucide-react";

export const metadata: Metadata = { title: "Notes" };

/** `/app` placeholder workspace (T051). The notes list and editor arrive in US2 (T056+). */
export default function WorkspacePage() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <NotebookPen className="size-10 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-xl font-semibold tracking-tight">Notes</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        You&apos;re signed in. Your notes will appear here.
      </p>
    </main>
  );
}
