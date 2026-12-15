"use client";

/**
 * Display name and email (T131; FR-PROFILE-01, -02, -04). The email comes from the identity
 * provider and is read-only here. The name is saved only on Save; an empty field removes it.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/client";
import {
  DISPLAY_NAME_MAX,
  type Profile,
  profileApi,
  profileKeys,
  stripLikePython,
} from "@/lib/api/profile";

function failureReason(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === "validation") {
      return error.details.fields?.[0]?.message ?? "This name can't be used.";
    }
    if (error.kind === "network") return "Check your connection, then try again.";
    if (error.kind === "rateLimited") return "Too many requests, try again shortly.";
  }
  return "MyNotes couldn't save the name right now. Try again in a moment.";
}

export function ProfileForm({ profile }: { profile: Profile }) {
  const queryClient = useQueryClient();
  const nameId = useId();
  const errorId = useId();
  const [name, setName] = useState(profile.display_name ?? "");
  const [error, setError] = useState<string | null>(null);

  // Normalized, trimmed and counted as the API does (NFC, then Python's whitespace strip, then
  // code points: an emoji is one, é typed as e + accent is one; US6 review rounds 1 and 2).
  const trimmed = stripLikePython(name.normalize("NFC"));
  const unchanged = trimmed === (profile.display_name ?? "");
  const tooLong = [...trimmed].length > DISPLAY_NAME_MAX;

  const save = useMutation({
    mutationFn: () => profileApi.updateDisplayName(trimmed === "" ? null : trimmed),
    onSuccess: (updated) => {
      queryClient.setQueryData(profileKeys.all, updated);
      setName(updated.display_name ?? "");
      setError(null);
      toast.success("Name saved");
    },
    onError: (err) => setError(failureReason(err)),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (tooLong) {
      setError(`The name can be at most ${DISPLAY_NAME_MAX} characters.`);
      return;
    }
    save.mutate();
  }

  const shownError = error ?? (tooLong ? `At most ${DISPLAY_NAME_MAX} characters.` : null);

  return (
    <form onSubmit={onSubmit} className="grid max-w-md gap-4" noValidate>
      <div className="grid gap-1.5">
        <span className="text-sm font-medium">Email</span>
        <p className="text-sm text-muted-foreground" dir="auto">
          {profile.email || "—"}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>Display name</Label>
        <Input
          id={nameId}
          value={name}
          dir="auto"
          autoComplete="name"
          className="h-11 md:h-9"
          aria-invalid={shownError ? true : undefined}
          aria-describedby={shownError ? errorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
        />
        {shownError && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {shownError}
          </p>
        )}
      </div>
      <div>
        <Button type="submit" className="h-11 md:h-9" disabled={unchanged || save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
          Save name
        </Button>
      </div>
    </form>
  );
}
