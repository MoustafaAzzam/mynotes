/**
 * T043 — auth form behaviour (FR-AUTH-01, -02, -03, -05; spec US1 scenario 8; ui-states #8).
 * Supabase and the router are mocked; the forms are tested through what the user sees.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { LoginForm } from "@/components/auth/login-form";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { SignupForm } from "@/components/auth/signup-form";

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const auth = {
  signInWithPassword: vi.fn(),
  signInWithOAuth: vi.fn(),
  signUp: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
};
vi.mock("@/lib/supabase/client", () => ({ getSupabaseBrowserClient: () => ({ auth }) }));

const ORIGIN = window.location.origin;

function authError(code: string, message = "error", status = 400) {
  return { data: { user: null, session: null }, error: { code, message, status } };
}
const ok = { data: { user: { id: "u1" }, session: {} }, error: null };

beforeEach(() => {
  for (const fn of [...Object.values(router), ...Object.values(auth)]) fn.mockReset();
});

function field(label: RegExp) {
  return screen.getByLabelText(label) as HTMLInputElement;
}

function expectFieldError(input: HTMLInputElement, message: RegExp) {
  expect(input).toHaveAttribute("aria-invalid", "true");
  const describedBy = input.getAttribute("aria-describedby") ?? "";
  const error = screen.getByText(message);
  expect(describedBy.split(" ")).toContain(error.id);
}

describe("LoginForm", () => {
  it("has labelled fields and a Google button", () => {
    render(<LoginForm />);
    expect(field(/^email$/i)).toHaveAttribute("type", "email");
    expect(field(/^password$/i)).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: /continue with google/i })).toBeInTheDocument();
  });

  it("validates the email format and does not call Supabase", async () => {
    render(<LoginForm />);
    await userEvent.type(field(/^email$/i), "not-an-email");
    await userEvent.type(field(/^password$/i), "whatever1");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    expectFieldError(field(/^email$/i), /enter a valid email address/i);
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("requires a password", async () => {
    render(<LoginForm />);
    await userEvent.type(field(/^email$/i), "a@test.local");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    expectFieldError(field(/^password$/i), /enter your password/i);
  });

  it.each(["invalid_credentials", "user_not_found", "unexpected"])(
    "shows the same generic error for %s (no account enumeration)",
    async (code) => {
      auth.signInWithPassword.mockResolvedValue(authError(code));
      render(<LoginForm />);
      await userEvent.type(field(/^email$/i), "a@test.local");
      await userEvent.type(field(/^password$/i), "wrongpass1");
      await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/incorrect email or password/i);
      expect(router.replace).not.toHaveBeenCalled();
    },
  );

  it("disables the submit button while signing in", async () => {
    let resolve: (v: unknown) => void = () => {};
    auth.signInWithPassword.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<LoginForm />);
    await userEvent.type(field(/^email$/i), "a@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    const button = screen.getByRole("button", { name: /signing in/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    resolve(ok);
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
  });

  it("goes to a safe `next` after signing in", async () => {
    auth.signInWithPassword.mockResolvedValue(ok);
    render(<LoginForm next="/app/notes/123" />);
    await userEvent.type(field(/^email$/i), "a@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/app/notes/123"));
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: "a@test.local",
      password: "password123",
    });
  });

  it("ignores an unsafe `next` (open redirect)", async () => {
    auth.signInWithPassword.mockResolvedValue(ok);
    render(<LoginForm next="https://evil.example/steal" />);
    await userEvent.type(field(/^email$/i), "a@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/app"));
  });

  it("calls onSuccess instead of navigating when embedded (session-expired dialog)", async () => {
    auth.signInWithPassword.mockResolvedValue(ok);
    const onSuccess = vi.fn();
    render(<LoginForm onSuccess={onSuccess} defaultEmail="a@test.local" />);
    expect(field(/^email$/i)).toHaveValue("a@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("explains an unconfirmed email with a way to resend", async () => {
    auth.signInWithPassword.mockResolvedValue(authError("email_not_confirmed"));
    render(<LoginForm />);
    await userEvent.type(field(/^email$/i), "a@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/confirm your email/i);
    expect(screen.getByRole("link", { name: /resend/i })).toHaveAttribute(
      "href",
      "/auth/verify?email=a%40test.local",
    );
  });

  it("starts Google sign-in through /auth/callback with the safe next", async () => {
    auth.signInWithOAuth.mockResolvedValue({ data: {}, error: null });
    render(<LoginForm next="/app/notes/9" />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: `${ORIGIN}/auth/callback?next=%2Fapp%2Fnotes%2F9&via=google` },
    });
  });

  it("explains a Google sign-in that didn't finish", () => {
    render(<LoginForm initialError="google" />);
    expect(screen.getByRole("alert")).toHaveTextContent(/google sign-in didn't finish/i);
  });
});

describe("SignupForm", () => {
  it("requires a password of at least 8 characters", async () => {
    render(<SignupForm />);
    await userEvent.type(field(/^email$/i), "new@test.local");
    await userEvent.type(field(/^password$/i), "short");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    expectFieldError(field(/^password$/i), /at least 8 characters/i);
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("signs up with the callback URL and goes to /auth/verify", async () => {
    auth.signUp.mockResolvedValue(ok);
    render(<SignupForm />);
    await userEvent.type(field(/^email$/i), "new@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/auth/verify?email=new%40test.local"),
    );
    expect(auth.signUp).toHaveBeenCalledWith({
      email: "new@test.local",
      password: "password123",
      options: { emailRedirectTo: `${ORIGIN}/auth/callback?next=%2Fapp` },
    });
  });

  it("shows the provider's password rule when it rejects the password", async () => {
    auth.signUp.mockResolvedValue(authError("weak_password", "Password is too weak", 422));
    render(<SignupForm />);
    await userEvent.type(field(/^email$/i), "new@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() => expectFieldError(field(/^password$/i), /password is too weak/i));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("puts a server-rejected email on the email field", async () => {
    auth.signUp.mockResolvedValue(authError("email_address_invalid", "x", 400));
    render(<SignupForm />);
    await userEvent.type(field(/^email$/i), "new@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() => expectFieldError(field(/^email$/i), /enter a valid email address/i));
  });

  it("does not blame the connection for a server fault", async () => {
    auth.signUp.mockResolvedValue(authError("unexpected_failure", "x", 500));
    render(<SignupForm />);
    await userEvent.type(field(/^email$/i), "new@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/something went wrong on our side/i);
    expect(alert).not.toHaveTextContent(/connection/i);
  });

  it("blames the connection when the request never got an answer", async () => {
    auth.signUp.mockResolvedValue(authError("", "Failed to fetch", 0));
    render(<SignupForm />);
    await userEvent.type(field(/^email$/i), "new@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/check your connection/i);
  });

  it("reports rate limiting in plain words", async () => {
    auth.signUp.mockResolvedValue(authError("over_email_send_rate_limit", "x", 429));
    render(<SignupForm />);
    await userEvent.type(field(/^email$/i), "new@test.local");
    await userEvent.type(field(/^password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/too many attempts/i);
  });
});

describe("ForgotPasswordForm", () => {
  it("validates the email", async () => {
    render(<ForgotPasswordForm />);
    await userEvent.type(field(/^email$/i), "nope");
    await userEvent.click(screen.getByRole("button", { name: /send reset link/i }));
    expectFieldError(field(/^email$/i), /enter a valid email address/i);
  });

  it("always shows the same confirmation (no account enumeration)", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    render(<ForgotPasswordForm />);
    await userEvent.type(field(/^email$/i), "who@test.local");
    await userEvent.click(screen.getByRole("button", { name: /send reset link/i }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      /if an account exists for who@test\.local/i,
    );
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("who@test.local", {
      redirectTo: `${ORIGIN}/auth/callback?next=%2Fauth%2Freset-password`,
    });
  });
});

describe("ResetPasswordForm", () => {
  it("requires matching passwords of at least 8 characters", async () => {
    render(<ResetPasswordForm />);
    await userEvent.type(field(/^new password$/i), "short");
    await userEvent.type(field(/^confirm new password$/i), "short");
    await userEvent.click(screen.getByRole("button", { name: /update password/i }));
    expectFieldError(field(/^new password$/i), /at least 8 characters/i);

    await userEvent.clear(field(/^new password$/i));
    await userEvent.type(field(/^new password$/i), "newpassword1");
    await userEvent.clear(field(/^confirm new password$/i));
    await userEvent.type(field(/^confirm new password$/i), "newpassword2");
    await userEvent.click(screen.getByRole("button", { name: /update password/i }));
    expectFieldError(field(/^confirm new password$/i), /passwords don't match/i);
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("updates the password and enters the app", async () => {
    auth.updateUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    render(<ResetPasswordForm />);
    await userEvent.type(field(/^new password$/i), "newpassword1");
    await userEvent.type(field(/^confirm new password$/i), "newpassword1");
    await userEvent.click(screen.getByRole("button", { name: /update password/i }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/app"));
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "newpassword1" });
  });

  it("explains a reused password", async () => {
    auth.updateUser.mockResolvedValue(authError("same_password", "x", 422));
    render(<ResetPasswordForm />);
    await userEvent.type(field(/^new password$/i), "password123");
    await userEvent.type(field(/^confirm new password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /update password/i }));
    await waitFor(() => expectFieldError(field(/^new password$/i), /different from your current/i));
  });

  it("sends a session without a fresh reset link to request one", async () => {
    auth.updateUser.mockResolvedValue(authError("current_password_required", "x", 400));
    render(<ResetPasswordForm />);
    await userEvent.type(field(/^new password$/i), "password123");
    await userEvent.type(field(/^confirm new password$/i), "password123");
    await userEvent.click(screen.getByRole("button", { name: /update password/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/needs a fresh reset link/i);
    expect(screen.getByRole("link", { name: /request a new link/i })).toHaveAttribute(
      "href",
      "/auth/forgot-password",
    );
    expect(router.replace).not.toHaveBeenCalled();
  });
});
