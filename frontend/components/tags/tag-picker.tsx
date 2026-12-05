"use client";

/**
 * Tag chips and picker for the editor draft (T091; FR-TAG-02). Choosing or removing a tag
 * changes only the draft: the editor becomes dirty and the assignment is saved with the note
 * (research R7). Creating a tag here is a separate, immediate action (FR-TAG-01), like in the
 * sidebar tag manager.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, Tag as TagIcon, X } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type Tag, tagKeys, tagsApi } from "@/lib/api/tags";
import { tagErrorMessage } from "@/lib/tags/messages";
import { cn } from "@/lib/utils";

/** Server cap on tags per note (contract `NoteSave.tag_ids` maxItems). */
export const NOTE_TAGS_MAX = 50;

/**
 * Close to the server's `normalized_name`: NFC, whitespace collapsed, trimmed, lowercase. Only a
 * hint for showing Create; the server decides (409 is still handled). Lowercasing goes per
 * character because JS lowercases a final Σ by context and Postgres doesn't; U+FEFF is not
 * whitespace on the server.
 */
/** Trim like the server (Python `strip`): U+FEFF is kept; JS `trim` would remove it. */
function trimName(name: string): string {
  return name.replace(/^[^\S\uFEFF]+|[^\S\uFEFF]+$/g, "");
}

function comparable(name: string): string {
  const collapsed = trimName(name.normalize("NFC").replace(/[^\S\uFEFF]+/g, " "));
  return Array.from(collapsed, (c) => c.toLowerCase()).join("");
}

export function TagPicker({
  value,
  names,
  onChange,
}: {
  value: string[];
  /** Names of tags already on the note, for ids missing from the tag list (just deleted). */
  names: Record<string, string>;
  onChange: (tagIds: string[]) => void;
}) {
  const queryClient = useQueryClient();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const tags = useQuery({ queryKey: tagKeys.all, queryFn: ({ signal }) => tagsApi.list(signal) });
  const byId = new Map<string, Tag>((tags.data ?? []).map((t) => [t.id, t]));
  const nameOf = (id: string) => byId.get(id)?.name ?? names[id] ?? "Unknown tag";
  // A tag on the draft that no longer exists (deleted in the sidebar or another tab).
  const isGone = (id: string) => tags.isSuccess && !byId.has(id);

  const create = useMutation({
    mutationFn: (name: string) => tagsApi.create(name),
    onSuccess: (tag) => {
      // Into the cache first, so the new chip isn't shown as a deleted tag until the refetch.
      queryClient.setQueryData<Tag[]>(tagKeys.all, (list) =>
        list && !list.some((t) => t.id === tag.id) ? [...list, tag] : list,
      );
      void queryClient.invalidateQueries({ queryKey: tagKeys.all });
      toast.success(`Tag “${tag.name}” created`);
      if (value.length < NOTE_TAGS_MAX) onChange([...value, tag.id]);
      setFilter("");
    },
    onError: (error) => toast.error(tagErrorMessage(error)),
  });

  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);

  const needle = comparable(filter);
  const visible = (tags.data ?? []).filter((t) => comparable(t.name).includes(needle));
  const exact = (tags.data ?? []).some((t) => comparable(t.name) === needle);
  const full = value.length >= NOTE_TAGS_MAX;

  const onCreate = (event: FormEvent) => {
    event.preventDefault();
    const name = trimName(filter);
    if (name && !exact && !full) create.mutate(name);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ul aria-label="Note tags" className="flex flex-wrap gap-1.5">
        {value.map((id) => (
          <li
            key={id}
            className={cn(
              "flex items-center gap-1 rounded-full bg-muted py-0.5 pe-1 ps-2.5 text-sm",
              isGone(id) && "bg-destructive/10 text-destructive line-through",
            )}
          >
            <span dir="auto">{nameOf(id)}</span>
            {isGone(id) && <span className="sr-only">(deleted)</span>}
            <button
              type="button"
              onClick={() => toggle(id)}
              aria-label={`Remove tag ${nameOf(id)}${isGone(id) ? " (deleted)" : ""}`}
              className="rounded-full p-0.5 hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            <TagIcon className="size-4" aria-hidden="true" />
            Tags
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="grid w-72 gap-2 p-2">
          <form onSubmit={onCreate} className="flex gap-1">
            <label htmlFor={inputId} className="sr-only">
              Find or create a tag
            </label>
            <Input
              id={inputId}
              dir="auto"
              value={filter}
              maxLength={50}
              placeholder="Find or create a tag"
              onChange={(e) => setFilter(e.target.value)}
              className="h-8"
            />
            {needle && !exact && !full && (
              <Button type="submit" size="sm" disabled={create.isPending}>
                <Plus className="size-4" aria-hidden="true" />
                Create
              </Button>
            )}
          </form>
          {tags.isError && (
            <p role="alert" className="px-1 text-sm text-destructive">
              Couldn&apos;t load tags.
            </p>
          )}
          {full && (
            <p className="px-1 text-xs text-muted-foreground">
              A note can have at most {NOTE_TAGS_MAX} tags.
            </p>
          )}
          <ul aria-label="All tags" className="grid max-h-64 overflow-y-auto">
            {visible.map((t) => {
              const chosen = value.includes(t.id);
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    aria-pressed={chosen}
                    disabled={!chosen && full}
                    onClick={() => toggle(t.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                    )}
                  >
                    <Check
                      className={cn("size-4", chosen ? "opacity-100" : "opacity-0")}
                      aria-hidden="true"
                    />
                    <span dir="auto" className="truncate">
                      {t.name}
                    </span>
                  </button>
                </li>
              );
            })}
            {tags.isSuccess && visible.length === 0 && !needle && (
              <li className="px-2 py-1.5 text-sm text-muted-foreground">No tags yet</li>
            )}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
