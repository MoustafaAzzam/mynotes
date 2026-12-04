/**
 * T064 — `useUnsavedChangesGuard` (research R8; FR-NOTE-05; ui-states #11): beforeunload,
 * link interception, the guarded router and the Back-button sentinel, with Stay / Discard.
 */
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DiscardChangesDialog } from "@/components/feedback/discard-changes-dialog";
import { useUnsavedChangesGuard } from "@/lib/hooks/useUnsavedChangesGuard";

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  forward: vi.fn(),
};
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const SENTINEL = "__mynotesUnsavedGuard";

function sentinelOnTop(): boolean {
  const state = window.history.state as Record<string, unknown> | null;
  return Boolean(state && SENTINEL in state);
}

/** A page with the guard, a link and the dialog, like the editor screen. */
function Page({ dirty }: { dirty: boolean }) {
  const guard = useUnsavedChangesGuard(dirty);
  return (
    <>
      <a href="/app/other">Other page</a>
      <a href="/app/other" target="_blank">
        New tab
      </a>
      <a href="https://example.com/">Outside</a>
      <button onClick={() => guard.router.push("/app/settings")}>Go to settings</button>
      <DiscardChangesDialog
        open={guard.confirmOpen}
        onStay={guard.stay}
        onDiscard={guard.discard}
      />
    </>
  );
}

beforeEach(() => {
  window.history.replaceState(null, "", "/app/notes/1");
  vi.clearAllMocks();
});

afterEach(() => {
  // Leave a clean history entry for the next test.
  window.history.replaceState(null, "", "/app/notes/1");
});

/** Stop jsdom from "navigating" when a link click is not intercepted, and record it. */
function watchDefaultNavigation() {
  const navigated = vi.fn();
  const onClick = (event: MouseEvent) => {
    if (!event.defaultPrevented) navigated((event.target as HTMLElement).textContent);
    event.preventDefault();
  };
  document.addEventListener("click", onClick);
  return { navigated, stop: () => document.removeEventListener("click", onClick) };
}

describe("beforeunload", () => {
  function fireBeforeUnload() {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event;
  }

  it("asks the browser to confirm only while dirty", () => {
    const { rerender } = renderHook(({ dirty }) => useUnsavedChangesGuard(dirty), {
      initialProps: { dirty: false },
    });
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
    rerender({ dirty: true });
    expect(fireBeforeUnload().defaultPrevented).toBe(true);
    rerender({ dirty: false });
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
  });

  it("stops asking after Discard", async () => {
    render(<Page dirty />);
    await userEvent.click(screen.getByRole("button", { name: "Go to settings" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
  });
});

describe("link interception", () => {
  it("lets links through while clean", async () => {
    const watch = watchDefaultNavigation();
    render(<Page dirty={false} />);
    await userEvent.click(screen.getByRole("link", { name: "Other page" }));
    expect(watch.navigated).toHaveBeenCalledWith("Other page");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    watch.stop();
  });

  it("asks before following an in-app link while dirty; Stay keeps the page", async () => {
    const watch = watchDefaultNavigation();
    render(<Page dirty />);
    await userEvent.click(screen.getByRole("link", { name: "Other page" }));
    expect(watch.navigated).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" });
    expect(dialog).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(router.push).not.toHaveBeenCalled();
    watch.stop();
  });

  it("Discard follows the link", async () => {
    const watch = watchDefaultNavigation();
    render(<Page dirty />);
    await userEvent.click(screen.getByRole("link", { name: "Other page" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/other"));
    watch.stop();
  });

  it("does not intercept new-tab, modified or external links", async () => {
    const watch = watchDefaultNavigation();
    render(<Page dirty />);
    await userEvent.click(screen.getByRole("link", { name: "New tab" }));
    await userEvent.click(screen.getByRole("link", { name: "Outside" }));
    const user = userEvent.setup();
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("link", { name: "Other page" }));
    await user.keyboard("{/Control}");
    expect(watch.navigated).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    watch.stop();
  });
});

describe("guarded router", () => {
  it("navigates at once while clean", async () => {
    render(<Page dirty={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Go to settings" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/settings"));
  });

  it("asks while dirty: Stay cancels, Discard navigates", async () => {
    render(<Page dirty />);
    await userEvent.click(screen.getByRole("button", { name: "Go to settings" }));
    await userEvent.click(await screen.findByRole("button", { name: "Stay" }));
    expect(router.push).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Go to settings" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/settings"));
  });
});

describe("Back button (popstate sentinel)", () => {
  it("adds a sentinel entry while dirty and removes it when clean again", async () => {
    const { rerender } = renderHook(({ dirty }) => useUnsavedChangesGuard(dirty), {
      initialProps: { dirty: false },
    });
    expect(sentinelOnTop()).toBe(false);
    rerender({ dirty: true });
    expect(sentinelOnTop()).toBe(true);
    rerender({ dirty: false });
    await waitFor(() => expect(sentinelOnTop()).toBe(false));
  });

  it("Back while dirty asks; Stay restores the sentinel; Discard goes back", async () => {
    render(<Page dirty />);
    expect(sentinelOnTop()).toBe(true);

    act(() => window.history.back());
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(sentinelOnTop()).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(sentinelOnTop()).toBe(true);

    act(() => window.history.back());
    await screen.findByRole("alertdialog");
    const back = vi.spyOn(window.history, "back");
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(back).toHaveBeenCalledTimes(1);
  });
});
