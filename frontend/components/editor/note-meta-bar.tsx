"use client";

/**
 * Pin toggle, color picker and tags for the editor draft (T092; FR-NOTE-09, FR-NOTE-10,
 * FR-TAG-02). Every change here only edits the draft: the editor becomes dirty and the change
 * is saved with the note (research R7).
 */
import { Pin } from "lucide-react";
import { useId } from "react";

import { TagPicker } from "@/components/tags/tag-picker";
import { Button } from "@/components/ui/button";
import { isNoteColor, NOTE_COLORS, type NoteColor } from "@/lib/note-colors";
import { cn } from "@/lib/utils";

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function NoteMetaBar({
  isPinned,
  color,
  tagIds,
  tagNames,
  onPinnedChange,
  onColorChange,
  onTagsChange,
}: {
  isPinned: boolean;
  color: NoteColor | null;
  tagIds: string[];
  tagNames: Record<string, string>;
  onPinnedChange: (isPinned: boolean) => void;
  onColorChange: (color: NoteColor | null) => void;
  onTagsChange: (tagIds: string[]) => void;
}) {
  const colorId = useId();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-pressed={isPinned}
        onClick={() => onPinnedChange(!isPinned)}
        className={cn(isPinned && "bg-accent")}
      >
        <Pin className={cn("size-4", isPinned && "fill-current")} aria-hidden="true" />
        {isPinned ? "Pinned" : "Pin note"}
      </Button>
      <div className="flex items-center gap-2 text-sm">
        <label htmlFor={colorId} className="text-muted-foreground">
          Color
        </label>
        <select
          id={colorId}
          value={color ?? ""}
          onChange={(e) => onColorChange(isNoteColor(e.target.value) ? e.target.value : null)}
          className="h-8 rounded-md border bg-background px-2 text-sm"
        >
          <option value="">None</option>
          {NOTE_COLORS.map((c) => (
            <option key={c} value={c}>
              {capitalize(c)}
            </option>
          ))}
        </select>
      </div>
      <TagPicker value={tagIds} names={tagNames} onChange={onTagsChange} />
    </div>
  );
}
