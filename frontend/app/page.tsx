import { redirect } from "next/navigation";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** `/` (T051; research R21): signed in → `/app`, otherwise → `/login`. */
export default async function Home(): Promise<never> {
  const {
    data: { user },
  } = await (await createSupabaseServerClient()).auth.getUser();
  redirect(user ? "/app" : "/login");
}
