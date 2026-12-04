import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AccountMenu } from "@/components/auth/account-menu";
import { SessionExpiredDialog } from "@/components/auth/session-expired-dialog";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Protected shell for `/app/**` (T051; research R21). The middleware already redirects
 * anonymous visitors; checking here too keeps the shell safe if the matcher ever changes.
 * This is UX only: the API authorises every request itself (Art. III.1).
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const {
    data: { user },
  } = await (await createSupabaseServerClient()).auth.getUser();
  if (!user) redirect("/login?next=%2Fapp");

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <span className="text-base font-semibold tracking-tight">MyNotes</span>
        <AccountMenu email={user.email ?? ""} />
      </header>
      <div className="flex flex-1 flex-col">{children}</div>
      <SessionExpiredDialog />
    </div>
  );
}
