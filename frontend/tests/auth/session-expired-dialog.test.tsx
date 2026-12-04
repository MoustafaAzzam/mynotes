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
  reloadNow: vi.fn(),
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
  session.recheckSession.mockReset().mockResolvedValue("signedOut");
  session.reloadNow.mockReset();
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

  it("starts only one Google sign-in on a double click", async () => {
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    let resolve: (v: unknown) => void = () => {};
    auth.signInWithOAuth.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<SessionExpiredDialog />);
    const google = await screen.findByRole("button", { name: /google.*new tab/i });
    await userEvent.dblClick(google);
    expect(auth.signInWithOAuth).toHaveBeenCalledTimes(1);
    resolve({ data: { url: "https://auth.test/google" }, error: null });
    await waitFor(() => expect(tab.location.href).toBe("https://auth.test/google"));
  });

  it("says to allow pop-ups when the new tab is blocked", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<SessionExpiredDialog />);
    await userEvent.click(await screen.findByRole("button", { name: /google.*new tab/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/allow pop-ups/i);
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("picks up a sign-in from another tab on focus or on request", async () => {
    render(<SessionExpiredDialog />);
    await screen.findByRole("alertdialog");
    window.dispatchEvent(new Event("focus"));
    expect(session.recheckSession).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: /signed in in another tab/i }));
    expect(session.recheckSession).toHaveBeenCalledTimes(2);
    // Still no session: say so instead of silently doing nothing.
    expect(await screen.findByRole("status")).toHaveTextContent(/still signed out/i);
  });

  it("says when the recheck couldn't reach the server", async () => {
    session.recheckSession.mockResolvedValue("error");
    render(<SessionExpiredDialog />);
    await userEvent.click(await screen.findByRole("button", { name: /signed in in another tab/i }));
    expect(await screen.findByRole("status")).toHaveTextContent(/can't reach mynotes/i);
  });

  it("starts fresh each time it opens (no stale feedback)", async () => {
    const { rerender } = render(<SessionExpiredDialog />);
    await userEvent.click(await screen.findByRole("button", { name: /signed in in another tab/i }));
    expect(await screen.findByRole("status")).toHaveTextContent(/still signed out/i);
    session.sessionExpired = false;
    rerender(<SessionExpiredDialog />);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    session.sessionExpired = true;
    rerender(<SessionExpiredDialog />);
    await screen.findByRole("alertdialog");
    expect(screen.queryByText(/still signed out/i)).not.toBeInTheDocument();
  });

  it("covers the page during an account switch with a single Reload", async () => {
    session.switchingAccount = true;
    render(<SessionExpiredDialog />);
    const cover = await screen.findByRole("alertdialog", {
      name: /a different account signed in/i,
    });
    expect(cover).toHaveTextContent(/unsaved changes on it are lost/i);
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: /^reload$/i }));
    expect(session.reloadNow).toHaveBeenCalled();
  });

  it("tells the user a Google tab is already open", async () => {
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    auth.signInWithOAuth.mockResolvedValue({ data: { url: "https://auth.test/g" }, error: null });
    render(<SessionExpiredDialog />);
    await userEvent.click(await screen.findByRole("button", { name: /google.*new tab/i }));
    expect(await screen.findByText(/open in another tab/i)).toHaveTextContent(
      /starting again cancels that tab/i,
    );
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
