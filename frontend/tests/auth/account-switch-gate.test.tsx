/** T055 review round 4 — the account-switch cover replaces the whole page. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AccountSwitchGate } from "@/components/auth/account-switch-gate";

const session = { switchingAccount: false, reloadNow: vi.fn() };
vi.mock("@/lib/session-context", () => ({ useSession: () => session }));

beforeEach(() => {
  session.switchingAccount = false;
  session.reloadNow.mockReset();
});

describe("AccountSwitchGate", () => {
  it("renders the page normally", () => {
    render(<AccountSwitchGate>page content</AccountSwitchGate>);
    expect(screen.getByText("page content")).toBeInTheDocument();
  });

  it("replaces the page during a switch, with a single Reload", async () => {
    session.switchingAccount = true;
    render(<AccountSwitchGate>page content</AccountSwitchGate>);
    expect(screen.queryByText("page content")).not.toBeInTheDocument();
    const cover = screen.getByRole("alertdialog", { name: /a different account signed in/i });
    expect(cover).toHaveTextContent(/unsaved changes on it are lost/i);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: /^reload$/i }));
    expect(session.reloadNow).toHaveBeenCalled();
  });
});
