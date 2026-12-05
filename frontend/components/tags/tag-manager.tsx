"use client";

/**
 * Sidebar tag manager (T091; FR-TAG-01, FR-TAG-03, FR-TAG-04; ui-states #19). Creating,
 * renaming and deleting a tag are immediate, explicit actions with a toast; deleting asks
 * first and removes the tag from every note without deleting any note. Choosing a tag filters
 * the list (URL `tag`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { liveListView } from "@/components/notes/list-controls";
import { noteKeys } from "@/lib/api/notes";
import { type Tag, tagKeys, tagsApi } from "@/lib/api/tags";
import { listHref, readListView } from "@/lib/notes/list-params";
import { tagErrorMessage } from "@/lib/tags/messages";
import { isBlankName, trimName } from "@/lib/tags/names";
import { cn } from "@/lib/utils";

function RenameForm({ tag, onDone }: { tag: Tag; onDone: () => void }) {
  const queryClient = useQueryClient();
  const id = useId();
  const [name, setName] = useState(tag.name);
  const rename = useMutation({
    mutationFn: (value: string) => tagsApi.rename(tag.id, value),
    onSuccess: (renamed) => {
      void queryClient.invalidateQueries({ queryKey: tagKeys.all });
      void queryClient.invalidateQueries({ queryKey: noteKeys.all });
      toast.success(`Tag renamed to “${renamed.name}”`);
      onDone();
    },
    onError: (error) => toast.error(tagErrorMessage(error)),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = trimName(name);
    if (isBlankName(value) || value === tag.name) onDone();
    else rename.mutate(value);
  };
  return (
    <form onSubmit={submit} className="flex gap-1">
      <label htmlFor={id} className="sr-only">
        New name for {tag.name}
      </label>
      <Input
        id={id}
        dir="auto"
        autoFocus
        value={name}
        maxLength={50}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onDone()}
        className="h-8"
      />
      <Button type="submit" size="sm" disabled={rename.isPending}>
        Rename
      </Button>
    </form>
  );
}

export function TagManager() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const search = useSearchParams();
  const view = readListView(search);
  const newId = useId();
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Tag | null>(null);
  const tags = useQuery({ queryKey: tagKeys.all, queryFn: ({ signal }) => tagsApi.list(signal) });

  const create = useMutation({
    mutationFn: (value: string) => tagsApi.create(value),
    onSuccess: (tag) => {
      void queryClient.invalidateQueries({ queryKey: tagKeys.all });
      toast.success(`Tag “${tag.name}” created`);
      setName("");
    },
    onError: (error) => toast.error(tagErrorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: (tag: Tag) => tagsApi.remove(tag.id),
    onSuccess: (_, tag) => {
      void queryClient.invalidateQueries({ queryKey: tagKeys.all });
      void queryClient.invalidateQueries({ queryKey: noteKeys.all });
      toast.success(`Tag “${tag.name}” deleted`);
    },
    onError: (error) => toast.error(tagErrorMessage(error)),
    onSettled: () => setDeleting(null),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = trimName(name);
    if (!isBlankName(value)) create.mutate(value);
  };

  return (
    <section aria-labelledby={`${newId}-heading`} className="grid gap-2">
      <h2
        id={`${newId}-heading`}
        className="px-2 text-xs font-medium uppercase tracking-wide text-muted-foreground"
      >
        Tags
      </h2>
      {tags.isPending && <p className="px-2 text-sm text-muted-foreground">Loading tags…</p>}
      {tags.isError && (
        <p role="alert" className="px-2 text-sm text-destructive">
          Couldn&apos;t load tags.{" "}
          <button type="button" className="underline" onClick={() => void tags.refetch()}>
            Try again
          </button>
        </p>
      )}
      {tags.isSuccess && tags.data.length === 0 && (
        <p className="px-2 text-sm text-muted-foreground">No tags yet</p>
      )}
      {tags.isSuccess && tags.data.length > 0 && (
        <ul aria-label="Tags" className="grid gap-0.5">
          {tags.data.map((tag) =>
            renaming === tag.id ? (
              <li key={tag.id}>
                <RenameForm tag={tag} onDone={() => setRenaming(null)} />
              </li>
            ) : (
              <li key={tag.id} className="group flex items-center gap-1">
                <Link
                  href={listHref({ ...view, tagId: tag.id, pinnedOnly: false })}
                  onClick={(event) => {
                    // Built at click time from the list as last asked for: the search box writes
                    // its text on the press before this click (US3 review rounds 6–8).
                    if (
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return;
                    if (window.location.pathname !== "/app") return;
                    event.preventDefault();
                    const live = liveListView();
                    router.push(listHref({ ...live, tagId: tag.id, pinnedOnly: false }));
                  }}
                  aria-current={view.tagId === tag.id ? "page" : undefined}
                  className={cn(
                    "flex min-h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    view.tagId === tag.id && "bg-accent font-medium",
                  )}
                >
                  <span className="truncate" dir="auto">
                    {tag.name}
                  </span>
                  <span
                    className="text-xs text-muted-foreground"
                    aria-label={`${tag.note_count} notes`}
                  >
                    {tag.note_count}
                  </span>
                </Link>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label={`Rename tag ${tag.name}`}
                  onClick={() => setRenaming(tag.id)}
                >
                  <Pencil className="size-3.5" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label={`Delete tag ${tag.name}`}
                  onClick={() => setDeleting(tag)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              </li>
            ),
          )}
        </ul>
      )}
      <form onSubmit={submit} className="flex gap-1 px-1">
        <label htmlFor={newId} className="sr-only">
          New tag name
        </label>
        <Input
          id={newId}
          dir="auto"
          value={name}
          maxLength={50}
          placeholder="New tag"
          onChange={(e) => setName(e.target.value)}
          className="h-8"
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={isBlankName(name) || create.isPending}
        >
          <Plus className="size-4" aria-hidden="true" />
          Add
        </Button>
      </form>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the tag “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It will be removed from {deleting?.note_count ?? 0} note
              {deleting?.note_count === 1 ? "" : "s"}. The notes themselves are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                if (deleting) remove.mutate(deleting);
              }}
              disabled={remove.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete tag
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
