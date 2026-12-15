/**
 * T126 — the profile page (FR-PROFILE-01..06; spec US6 scenarios 1-4; ui-states #16):
 * profile shown with email and placeholder, display-name edit, avatar upload/replace/remove
 * with pre-checks, and account deletion that needs DELETE typed and then signs out.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProfileScreen } from "@/components/profile/profile-screen";
import { ApiError } from "@/lib/api/client";
import { type Profile, profileKeys } from "@/lib/api/profile";
import { resetLeaveDeletedAccount } from "@/lib/auth/leave-deleted-account";
import { resetForcedLeave } from "@/lib/navigation/forced-leave";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  updateDisplayName: vi.fn(),
  putAvatar: vi.fn(),
  removeAvatar: vi.fn(),
  requestDeletion: vi.fn(),
}));
vi.mock("@/lib/api/profile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/profile")>()),
  profileApi: api,
}));
vi.mock("@/lib/api", () => ({ getApiClient: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/app/profile" }));
const session = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("@/lib/session-context", () => ({ useSession: () => session }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SIGNED = "https://storage.test/object/sign/profile-avatars/x?token=t";

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: USER_ID,
    email: "a@test.local",
    display_name: "User A",
    avatar_url: null,
    created_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function renderScreen(initial: Profile = profile()) {
  api.get.mockResolvedValue(initial);
  render(<ProfileScreen />, { wrapper });
  await screen.findByRole("heading", { name: "Details" });
}

function image(name: string, size = 1024, type = "image/png") {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
}

async function choose(file: File) {
  await userEvent.upload(screen.getByLabelText("Choose avatar image"), file, {
    applyAccept: false,
  });
}

const locationReplace = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  session.signOut.mockResolvedValue(undefined);
  resetLeaveDeletedAccount();
  resetForcedLeave();
  vi.stubGlobal("location", { ...window.location, replace: locationReplace });
});
afterEach(() => vi.unstubAllGlobals());

describe("viewing", () => {
  it("shows the email, the display name and a placeholder without an avatar", async () => {
    await renderScreen();
    expect(screen.getByText("a@test.local")).toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toHaveValue("User A");
    expect(screen.getByRole("img", { name: "No avatar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload avatar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove avatar" })).not.toBeInTheDocument();
  });

  it("shows the avatar through its signed URL", async () => {
    await renderScreen(profile({ avatar_url: SIGNED }));
    expect(screen.getByRole("img", { name: "Your avatar" })).toHaveAttribute("src", SIGNED);
    expect(screen.getByRole("button", { name: "Replace avatar" })).toBeInTheDocument();
  });

  it("offers a retry when the profile can't be loaded", async () => {
    api.get.mockRejectedValueOnce(new ApiError({ kind: "network", status: 0 }));
    render(<ProfileScreen />, { wrapper });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Can't load your profile");
    api.get.mockResolvedValue(profile());
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Display name")).toHaveValue("User A");
  });

  it("shows loading, not the same error, while Try again runs (round 4)", async () => {
    api.get.mockRejectedValueOnce(new ApiError({ kind: "network", status: 0 }));
    render(<ProfileScreen />, { wrapper });
    const alert = await screen.findByRole("alert");
    api.get.mockReturnValue(new Promise<Profile>(() => undefined));
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Loading profile")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the saved profile and offers a retry when a refresh fails (round 4)", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(profileKeys.all, profile(), { updatedAt: Date.now() - 55_000 });
    api.get.mockRejectedValueOnce(new ApiError({ kind: "network", status: 0 }));
    render(
      <QueryClientProvider client={client}>
        <ProfileScreen />
      </QueryClientProvider>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't refresh your profile");
    expect(screen.getByLabelText("Display name")).toHaveValue("User A");
    api.get.mockResolvedValue(profile({ display_name: "Fresh" }));
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Display name")).toHaveValue("Fresh");
  });
});

describe("display name", () => {
  it("saves the trimmed name only on Save", async () => {
    await renderScreen();
    const save = screen.getByRole("button", { name: "Save name" });
    expect(save).toBeDisabled();
    const input = screen.getByLabelText("Display name");
    await userEvent.clear(input);
    await userEvent.type(input, "  Mostafa  ");
    expect(api.updateDisplayName).not.toHaveBeenCalled();
    api.updateDisplayName.mockResolvedValue(profile({ display_name: "Mostafa" }));
    await userEvent.click(save);
    expect(api.updateDisplayName).toHaveBeenCalledWith("Mostafa");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Name saved"));
    expect(screen.getByLabelText("Display name")).toHaveValue("Mostafa");
  });

  it("an empty field removes the name", async () => {
    await renderScreen();
    await userEvent.clear(screen.getByLabelText("Display name"));
    api.updateDisplayName.mockResolvedValue(profile({ display_name: null }));
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(api.updateDisplayName).toHaveBeenCalledWith(null);
  });

  it("refuses more than 80 characters before sending", async () => {
    await renderScreen();
    const input = screen.getByLabelText("Display name");
    await userEvent.clear(input);
    await userEvent.type(input, "x".repeat(81));
    expect(input).toHaveAttribute("aria-invalid", "true");
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(api.updateDisplayName).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("at most 80 characters");
  });

  it("counts characters as the API does (an emoji or a decomposed accent is one)", async () => {
    await renderScreen();
    const input = screen.getByLabelText("Display name");
    await userEvent.clear(input);
    await userEvent.type(input, "😀".repeat(50) + "é".repeat(30));
    expect(input).not.toHaveAttribute("aria-invalid");
    api.updateDisplayName.mockResolvedValue(profile({ display_name: "ok" }));
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(api.updateDisplayName).toHaveBeenCalledOnce();
  });

  it("trims as the API does: normalize first, Python's whitespace (round 2)", async () => {
    await renderScreen();
    const input = screen.getByLabelText("Display name");
    // U+001F is whitespace to Python (stripped) but not to JS trim().
    fireEvent.change(input, { target: { value: "" + "a".repeat(80) } });
    expect(input).not.toHaveAttribute("aria-invalid");
    // U+FEFF is not whitespace to Python: 81 characters, too long.
    fireEvent.change(input, { target: { value: "﻿" + "a".repeat(80) } });
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  it("shows the server's validation message", async () => {
    await renderScreen();
    await userEvent.type(screen.getByLabelText("Display name"), "!");
    api.updateDisplayName.mockRejectedValue(
      new ApiError({
        kind: "validation",
        status: 422,
        details: { fields: [{ field: "display_name", message: "Enter a name, or remove it." }] },
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a name, or remove it.");
  });
});

describe("avatar", () => {
  it("uploads an image and shows it", async () => {
    await renderScreen();
    api.putAvatar.mockResolvedValue(profile({ avatar_url: SIGNED }));
    const chosen = image("me.png");
    await choose(chosen);
    expect(api.putAvatar).toHaveBeenCalledWith(chosen);
    expect(await screen.findByRole("img", { name: "Your avatar" })).toHaveAttribute("src", SIGNED);
    expect(screen.getByRole("button", { name: "Remove avatar" })).toBeInTheDocument();
  });

  it.each([
    ["anim.gif", 1024, "Choose a JPEG, PNG or WebP image."],
    ["logo.svg", 1024, "Choose a JPEG, PNG or WebP image."],
    ["big.jpg", 2 * 1024 * 1024 + 1, "The image is larger than 2 MB."],
    ["empty.webp", 0, "The file is empty."],
  ])("refuses %s before uploading", async (name, size, message) => {
    await renderScreen();
    await choose(image(name, size));
    expect(api.putAvatar).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(message);
  });

  it("explains a refusal from the server", async () => {
    await renderScreen();
    api.putAvatar.mockRejectedValue(new ApiError({ kind: "validation", status: 415 }));
    await choose(image("me.png"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a JPEG, PNG or WebP");
    expect(screen.getByRole("img", { name: "No avatar" })).toBeInTheDocument();
  });

  it("uses image wording for refusals, not the API's generic text (round 2)", async () => {
    await renderScreen();
    api.putAvatar.mockRejectedValue(
      new ApiError({
        kind: "validation",
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
        message: "The request is too large.",
      }),
    );
    await choose(image("me.png"));
    expect(await screen.findByRole("alert")).toHaveTextContent("The image is larger than 2 MB.");

    api.putAvatar.mockRejectedValue(
      new ApiError({
        kind: "validation",
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "The file's contents don't match its type.",
      }),
    );
    await choose(image("me.png"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Choose a JPEG, PNG or WebP image whose contents match its file type.",
      ),
    );
  });

  it("never shows a cached avatar URL that may have expired; waits for a fresh one", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(profileKeys.all, profile({ avatar_url: SIGNED + "&old" }), {
      updatedAt: Date.now() - 55_000,
    });
    let resolve: (p: Profile) => void = () => undefined;
    api.get.mockReturnValue(new Promise<Profile>((r) => (resolve = r)));
    render(
      <QueryClientProvider client={client}>
        <ProfileScreen />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText("Loading profile")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Your avatar" })).not.toBeInTheDocument();
    resolve(profile({ avatar_url: SIGNED }));
    expect(await screen.findByRole("img", { name: "Your avatar" })).toHaveAttribute("src", SIGNED);
  });

  it("a later refetch never replaces the page, so typed input survives (round 3)", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    api.get.mockResolvedValue(profile({ avatar_url: SIGNED }));
    render(
      <QueryClientProvider client={client}>
        <ProfileScreen />
      </QueryClientProvider>,
    );
    const input = await screen.findByLabelText("Display name");
    await userEvent.clear(input);
    await userEvent.type(input, "Typed");
    const later = Date.now() + 60_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      api.get.mockReturnValue(new Promise<Profile>(() => undefined));
      void client.refetchQueries({ queryKey: profileKeys.all });
      await waitFor(() => expect(client.isFetching()).toBe(1));
      expect(screen.queryByLabelText("Loading profile")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Display name")).toHaveValue("Typed");
    } finally {
      now.mockRestore();
    }
  });

  it("says so when the avatar can't be loaded (not 'No avatar')", async () => {
    await renderScreen(profile({ avatar_url: SIGNED }));
    fireEvent.error(screen.getByRole("img", { name: "Your avatar" }));
    expect(screen.getByRole("img", { name: "Avatar couldn't be loaded" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "No avatar" })).not.toBeInTheDocument();
  });

  it("removes the avatar and shows the placeholder again", async () => {
    await renderScreen(profile({ avatar_url: SIGNED }));
    api.removeAvatar.mockResolvedValue(profile());
    await userEvent.click(screen.getByRole("button", { name: "Remove avatar" }));
    expect(await screen.findByRole("img", { name: "No avatar" })).toBeInTheDocument();
    expect(api.removeAvatar).toHaveBeenCalledOnce();
  });
});

describe("account deletion", () => {
  async function openDialog() {
    await renderScreen();
    await userEvent.click(screen.getByRole("button", { name: "Delete account" }));
    return screen.getByRole("alertdialog", { name: "Delete your account?" });
  }

  it("needs DELETE typed exactly, then signs out", async () => {
    const dialog = await openDialog();
    expect(dialog).toHaveTextContent("backups expire on their own retention schedule");
    const confirm = within(dialog).getByRole("button", { name: "Delete account" });
    const input = within(dialog).getByLabelText("Type DELETE to confirm");
    expect(confirm).toBeDisabled();
    await userEvent.type(input, "delete");
    expect(confirm).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, "DELETE");
    expect(confirm).toBeEnabled();

    api.requestDeletion.mockResolvedValue({ status: "requested", requested_at: "x" });
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(locationReplace).toHaveBeenCalledWith("/login?error=account_deleted"),
    );
    expect(api.requestDeletion).toHaveBeenCalledOnce();
    expect(session.signOut).toHaveBeenCalledOnce();
  });

  it("a failed sign-out after the deletion still leaves and never says it failed", async () => {
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Type DELETE to confirm"), "DELETE");
    api.requestDeletion.mockResolvedValue({ status: "requested", requested_at: "x" });
    session.signOut.mockRejectedValue(new Error("storage unavailable"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    await waitFor(() =>
      expect(locationReplace).toHaveBeenCalledWith("/login?error=account_deleted"),
    );
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("an existing request (ACCOUNT_DELETED) leaves once, through the shared path", async () => {
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Type DELETE to confirm"), "DELETE");
    api.requestDeletion.mockRejectedValue(
      new ApiError({ kind: "accountDeleted", status: 401, code: "ACCOUNT_DELETED" }),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    await waitFor(() =>
      expect(locationReplace).toHaveBeenCalledWith("/login?error=account_deleted"),
    );
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    // The gate gets the same answer; the shared path runs once for both (US6 review).
    expect(session.signOut).toHaveBeenCalledOnce();
    expect(locationReplace).toHaveBeenCalledOnce();
  });

  it("keeps the dialog open with a reason when the request fails", async () => {
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Type DELETE to confirm"), "DELETE");
    api.requestDeletion.mockRejectedValue(new ApiError({ kind: "network", status: 0 }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Check your connection");
    expect(session.signOut).not.toHaveBeenCalled();
    expect(locationReplace).not.toHaveBeenCalled();
  });

  it("Cancel changes nothing", async () => {
    const dialog = await openDialog();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.type(within(dialog).getByLabelText("Type DELETE to confirm"), "DELETE");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(api.requestDeletion).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(screen.getByLabelText("Type DELETE to confirm")).toHaveValue("");
  });
});
