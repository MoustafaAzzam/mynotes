"use client";

/**
 * Version conflict (T076; ui-states #9; research R7): a read-only side-by-side compare of the
 * latest saved version and the local draft, then Load latest (after confirming), Use my
 * version (rebase; the overwrite happens only on the next Save) or Copy my text. No merging.
 */
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { Note } from "@/lib/api/notes";
import { plainText } from "@/lib/editor/blank";
import { draftFromNote, type NoteDraft } from "@/lib/notes/draft";

function Column({
  id,
  heading,
  draft,
  tagNames,
}: {
  id: string;
  heading: string;
  draft: NoteDraft;
  tagNames: Record<string, string>;
}) {
  const tags = draft.tagIds
    .map((t) => tagNames[t] ?? "Unknown tag")
    .sort((a, b) => a.localeCompare(b));
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2 rounded-md border p-3">
      <h3 id={id} className="text-sm font-semibold">
        {heading}
      </h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Title</dt>
        <dd className="break-words" dir="auto">
          {draft.title || "—"}
        </dd>
        <dt className="text-muted-foreground">Pinned</dt>
        <dd>{draft.isPinned ? "Yes" : "No"}</dd>
        <dt className="text-muted-foreground">Color</dt>
        <dd>{draft.color ?? "None"}</dd>
        <dt className="text-muted-foreground">Tags</dt>
        <dd className="break-words" dir="auto">
          {tags.length > 0 ? tags.join(", ") : "None"}
        </dd>
        <dt className="text-muted-foreground">Attachments</dt>
        <dd>{draft.attachmentIds.length}</dd>
      </dl>
      <pre
        dir="auto"
        className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 font-sans text-sm"
      >
        {plainText(draft.content) || "—"}
      </pre>
    </section>
  );
}

export function ConflictPanel({
  latest,
  mine,
  tagNames = {},
  onLoadLatest,
  onUseMine,
  onCopyMine,
}: {
  latest: Note | null;
  mine: NoteDraft;
  /** Names for tag ids (the latest version's own tags are always included). */
  tagNames?: Record<string, string>;
  onLoadLatest: () => void;
  onUseMine: () => void;
  onCopyMine: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const open = latest !== null;
  const changedAt = latest ? new Date(latest.updated_at).toLocaleString() : "";
  const names = latest
    ? { ...tagNames, ...Object.fromEntries(latest.tags.map((t) => [t.id, t.name])) }
    : tagNames;

  return (
    <AlertDialog open={open} onOpenChange={() => undefined}>
      {latest && (
        <AlertDialogContent className="max-w-3xl">
          <AlertDialogHeader>
            <AlertDialogTitle>This note was changed somewhere else</AlertDialogTitle>
            <AlertDialogDescription>
              This note was changed on another device at {changedAt}. Compare the two versions, then
              choose which one to keep. Nothing is overwritten until you save again.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <Column
              id="conflict-latest"
              heading="Latest saved version"
              draft={draftFromNote(latest)}
              tagNames={names}
            />
            <Column id="conflict-mine" heading="Your version" draft={mine} tagNames={names} />
          </div>

          {confirming ? (
            <div
              role="group"
              aria-label="Confirm loading the latest version"
              className="grid gap-2"
            >
              <p className="text-sm">Discard your changes and load the latest saved version?</p>
              <AlertDialogFooter>
                <Button variant="outline" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setConfirming(false);
                    onLoadLatest();
                  }}
                >
                  Discard and load latest
                </Button>
              </AlertDialogFooter>
            </div>
          ) : (
            <AlertDialogFooter className="gap-2">
              <Button variant="outline" onClick={onCopyMine}>
                Copy my text
              </Button>
              <Button variant="outline" onClick={() => setConfirming(true)}>
                Load latest
              </Button>
              <Button onClick={onUseMine}>Use my version</Button>
            </AlertDialogFooter>
          )}
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
