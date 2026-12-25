"use client";

/**
 * Avatar upload, replace and remove (T131; FR-PROFILE-03; spec US6 scenario 2). The image is
 * private: the API returns a 60 s signed URL, used at once to show it. Without an avatar a
 * placeholder is shown. Pre-checks (JPEG/PNG/WebP, ≤ 2 MB) save a round trip; the API decides.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, UserRound } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import {
  AVATAR_ACCEPT,
  AVATAR_PRECHECK_MESSAGES,
  AVATAR_REFUSED_MESSAGE,
  type Profile,
  precheckAvatar,
  profileApi,
  profileKeys,
} from "@/lib/api/profile";

function failureReason(error: unknown): string {
  if (error instanceof ApiError) {
    // The precheck already caught the wrong extension, size and empty files, so a 415 here is
    // about the type or the contents. Image-specific wording, not the API's generic text (US6
    // review round 2).
    if (error.status === 413) return AVATAR_PRECHECK_MESSAGES.tooLarge;
    if (error.status === 415) return AVATAR_REFUSED_MESSAGE;
    if (error.kind === "network") return "Check your connection, then try again.";
    if (error.kind === "rateLimited") return "Too many requests, try again shortly.";
  }
  return "MyNotes couldn't update the avatar right now. Try again in a moment.";
}

export function AvatarUploader({ profile }: { profile: Profile }) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  // A signed URL that fails to load (expired, removed elsewhere): show the placeholder.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);

  const onSaved = (updated: Profile) => {
    queryClient.setQueryData(profileKeys.all, updated);
    setError(null);
  };
  const upload = useMutation({
    mutationFn: (file: File) => profileApi.putAvatar(file),
    onSuccess: (updated) => {
      onSaved(updated);
      toast.success("Avatar updated");
    },
    onError: (err) => setError(failureReason(err)),
  });
  const remove = useMutation({
    mutationFn: () => profileApi.removeAvatar(),
    onSuccess: (updated) => {
      onSaved(updated);
      toast.success("Avatar removed");
    },
    onError: (err) => setError(failureReason(err)),
  });
  const busy = upload.isPending || remove.isPending;

  function choose(file: File | undefined) {
    if (inputRef.current) inputRef.current.value = ""; // the same file may be chosen again
    if (!file) return;
    const reason = precheckAvatar(file);
    if (reason) {
      setError(reason);
      return;
    }
    upload.mutate(file);
  }

  const url = profile.avatar_url && profile.avatar_url !== brokenUrl ? profile.avatar_url : null;
  const broken = profile.avatar_url !== null && url === null;

  return (
    <div className="flex flex-wrap items-center gap-4">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL
        <img
          src={url}
          alt="Your avatar"
          className="size-20 rounded-full border object-cover"
          onError={() => setBrokenUrl(url)}
        />
      ) : (
        <div
          role="img"
          aria-label={broken ? "Avatar couldn't be loaded" : "No avatar"}
          className="flex size-20 items-center justify-center rounded-full border bg-muted text-muted-foreground"
        >
          <UserRound className="size-10" aria-hidden="true" />
        </div>
      )}
      <div className="grid gap-2">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            disabled={busy}
            aria-describedby={error ? errorId : undefined}
            onClick={() => inputRef.current?.click()}
          >
            {upload.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            {profile.avatar_url ? "Replace avatar" : "Upload avatar"}
          </Button>
          {profile.avatar_url && (
            <Button
              type="button"
              variant="ghost"
              className="h-11 md:h-9"
              disabled={busy}
              onClick={() => remove.mutate()}
            >
              {remove.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              Remove avatar
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">JPEG, PNG or WebP, up to 2 MB.</p>
        {error && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={AVATAR_ACCEPT}
          aria-label="Choose avatar image"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => choose(event.target.files?.[0])}
        />
      </div>
    </div>
  );
}
