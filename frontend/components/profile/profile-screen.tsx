"use client";

/**
 * `/app/profile`: profile and account settings (T131; FR-PROFILE-01..06; frontend-spec §11).
 * Avatar, email and display name, then the account deletion area.
 */
import { useQuery } from "@tanstack/react-query";

import { AvatarUploader } from "@/components/profile/avatar-uploader";
import { DeleteAccountDialog } from "@/components/profile/delete-account-dialog";
import { ProfileForm } from "@/components/profile/profile-form";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { profileApi, profileKeys } from "@/lib/api/profile";

export function ProfileScreen() {
  const query = useQuery({
    queryKey: profileKeys.all,
    queryFn: ({ signal }) => profileApi.get(signal),
    // The avatar URL lives 60 s: fetch a fresh one whenever the page opens, and don't keep an
    // old copy around longer than the URL lives (US6 review).
    refetchOnMount: "always",
    gcTime: 50_000,
    refetchOnWindowFocus: false,
  });
  const profile = query.data;

  return (
    <main className="mx-auto grid w-full max-w-2xl gap-8 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
      {!profile && query.isError ? (
        <div role="alert" className="grid justify-items-start gap-2">
          <p className="font-medium">Can&apos;t load your profile</p>
          <p className="text-sm text-muted-foreground">Check your connection, then try again.</p>
          <Button onClick={() => void query.refetch()}>Try again</Button>
        </div>
      ) : !profile ? (
        <div className="grid gap-4" aria-busy="true" aria-label="Loading profile">
          <Skeleton className="size-20 rounded-full" />
          <Skeleton className="h-9 w-full max-w-md" />
        </div>
      ) : (
        <>
          <section aria-labelledby="avatar-heading" className="grid gap-3">
            <h2 id="avatar-heading" className="text-lg font-medium">
              Avatar
            </h2>
            <AvatarUploader profile={profile} />
          </section>
          <section aria-labelledby="details-heading" className="grid gap-3">
            <h2 id="details-heading" className="text-lg font-medium">
              Details
            </h2>
            {/* Keyed by the saved name, so a save elsewhere resets the field. */}
            <ProfileForm key={profile.display_name ?? ""} profile={profile} />
          </section>
          <section
            aria-labelledby="account-heading"
            className="grid justify-items-start gap-3 rounded-lg border border-destructive/40 p-4"
          >
            <h2 id="account-heading" className="text-lg font-medium">
              Delete account
            </h2>
            <p className="text-sm text-muted-foreground">
              Permanently remove your account, notes, tags, attachments and avatar.
            </p>
            <DeleteAccountDialog />
          </section>
        </>
      )}
    </main>
  );
}
