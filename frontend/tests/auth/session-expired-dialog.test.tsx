/**
 * T052 — session-expired overlay (ui-states #17): the page underneath stays mounted, the
 * dialog cannot be dismissed, and an inline sign-in closes it.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SessionExpiredDialog } from "@/components/auth/session-expired-dialog";

const session = {
  user: { id: "u1", email: "me@test.local" },
  sessionExpired: true,
  switchingAccount: false,
  clearSessionExpired: vi.fn(),
  recheckSession: vi.fn(),
};
vi.mock("@/lib/session-context", () => ({ useSession: () => session }));

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const auth = { signInWithPassword: vi.fn(), signInWithOAuth: vi.fn() };
vi.mock("@/lib/supabase/client", () => ({ getSupabaseBrowserClient: () => ({ auth }) }));

function Draft() {
  const [text, setText] = useState("");
  return <textarea aria-label="Draft" value={text} onChange={(e) => setText(e.target.value)} />;
}

beforeEach(() => {
  session.sessionExpired = true;
  session.switchingAccount = false;
  session.clearSessionExpired.mockReset();
  session.recheckSession.mockReset().mockResolvedValue(undefined);
  auth.signInWithPassword.mockReset();
  router.replace.mockReset();
});

describe("SessionExpiredDialog", () => {
  it("stays closed while the session is valid", () => {
    session.sessionExpired = false;
    render(<SessionExpiredDialog />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("overlays the page without unmounting it, with the email prefilled", async () => {
    render(
      <>
        <Draft />
        <SessionExpiredDialog />
      </>,
    );
    const dialog = await screen.findByRole("alertdialog", {
      name: /session expired — sign in to continue/i,
    });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toHaveValue("me@test.local");
    // The draft is still in the DOM (hidden from assistive tech by the modal, not removed).
    expect(document.querySelector('textarea[aria-label="Draft"]')).not.toBeNull();
    // Google is offered for password-less accounts, in a new tab so the draft stays put.
    expect(screen.getByRole("button", { name: /continue with google.*new tab/i })).toBeVisible();
    expect(screen.queryByRole("link", { name: /create an account/i })).not.toBeInTheDocument();
  });

  it("cannot be dismissed with Escape", async () => {
    render(<SessionExpiredDialog />);
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(session.clearSessionExpired).not.toHaveBeenCalled();
  });

  it("opens Google in a new tab that ends on /auth/done", async () => {
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    auth.signInWithOAuth.mockResolvedValue({
      data: { url: "https://auth.test/google" },
      error: null,
    });
    render(<SessionExpiredDialog />);
    await userEvent.click(await screen.findByRole("button", { name: /google.*new tab/i }));
    await waitFor(() => expect(tab.location.href).toBe("https://auth.test/google"));
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=%2Fauth%2Fdone&via=google`,
        skipBrowserRedirect: true,
      },
    });
  });

  it("picks up a sign-in from another tab on focus or on request", async () => {
    render(<SessionExpiredDialog />);
    await screen.findByRole("alertdialog");
    window.dispatchEvent(new Event("focus"));
    expect(session.recheckSession).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: /signed in in another tab/i }));
    expect(session.recheckSession).toHaveBeenCalledTimes(2);
  });

  it("stays up as 'Switching account' while the page reloads for another account", async () => {
    session.switchingAccount = true;
    render(<SessionExpiredDialog />);
    expect(await screen.findByRole("alertdialog", { name: /switching account/i })).toBeVisible();
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();
  });

  it("closes after signing in inline, without navigating", async () => {
    auth.signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    render(<SessionExpiredDialog />);
    await userEvent.type(await screen.findByLabelText(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(session.clearSessionExpired).toHaveBeenCalled());
    expect(router.replace).not.toHaveBeenCalled();
  });
});
