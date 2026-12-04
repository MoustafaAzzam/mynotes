import { expect } from "@playwright/test";

/** Local Mailpit (the Supabase stack's mail catcher). Never used against a real mail server. */
const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

interface MailpitSummary {
  ID: string;
  Subject: string;
  Created: string;
}

/**
 * Waits for the newest mail to `to` received after `since` and returns the first link in it
 * that points at the Supabase verify endpoint (confirmation, recovery).
 */
export async function waitForAuthLink(to: string, since: Date): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const query = encodeURIComponent(`to:"${to}"`);
        const res = await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`);
        if (!res.ok) return undefined;
        const body = (await res.json()) as { messages: MailpitSummary[] };
        const fresh = body.messages.find((m) => new Date(m.Created) >= since);
        if (!fresh) return undefined;
        const message = await fetch(`${MAILPIT_URL}/api/v1/message/${fresh.ID}`);
        const { HTML, Text } = (await message.json()) as { HTML: string; Text: string };
        const match = `${HTML}\n${Text}`.match(
          /https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/,
        );
        link = match?.[0].replaceAll("&amp;", "&");
        return link;
      },
      { message: `auth email to ${to}`, timeout: 20_000, intervals: [500, 1000] },
    )
    .toBeTruthy();
  return link as string;
}

/** A unique address per test run and project, so runs never collide. */
export function uniqueEmail(prefix: string, project: string): string {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return `${prefix}-${project}-${stamp}@test.local`.toLowerCase();
}
