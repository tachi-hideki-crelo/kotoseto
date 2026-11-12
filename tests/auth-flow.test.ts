import { SUSPENDED_MESSAGE } from "@taskroom/shared";
import { describe, expect, it, vi } from "vitest";
import { AuthFlow, AuthRequestError } from "../packages/shared/src/auth-flow";

function setup() {
  let required = true;
  const authenticated = vi.fn(async () => {}),
    cancel = vi.fn(async () => {}),
    google = vi.fn(async () => {}),
    apple = vi.fn(async () => {});
  const request = vi.fn(async (path: string) => {
    if (path === "/confirmation/verify") {
      required = false;
      return { confirmed: true };
    }
    if (path.startsWith("/confirmation/"))
      return {
        required,
        email: "te***@example.test",
        delivered: path.endsWith("/send"),
        retryAfter: path.endsWith("/send") ? 60 : 0,
      };
    return {};
  });
  const flow = new AuthFlow({
    request,
    authenticated,
    cancel,
    google,
    apple,
    resetRedirect: "https://example.test/reset-password",
  });
  return { flow, request, authenticated, cancel, google, apple };
}
describe("shared Web and native authentication flow", () => {
  it("keeps the server's resend cooldown even when email delivery fails", async () => {
    const { flow, request, authenticated } = setup();
    await flow.load();
    request.mockRejectedValueOnce(
      new AuthRequestError(503, "確認メールを送信できませんでした。"),
    );
    request.mockResolvedValueOnce({
      required: true,
      email: "te***@example.test",
      delivered: false,
      retryAfter: 60,
    });
    await flow.resend();
    expect(flow.state.confirmation?.retryAfter).toBe(60);
    expect(flow.state.error).toBe("確認メールを送信できませんでした。");
    expect(authenticated).not.toHaveBeenCalled();
  });
  it("does not claim a mail was sent when the server skipped the resend", async () => {
    const { flow, request } = setup();
    await flow.load();
    request.mockResolvedValueOnce({
      required: true,
      email: "te***@example.test",
      delivered: true,
      retryAfter: 42,
      sent: false,
    } as never);
    await flow.resend();
    expect(flow.state.notice).toBeNull();
    expect(flow.state.confirmation?.retryAfter).toBe(42);
    request.mockResolvedValueOnce({
      required: true,
      email: "te***@example.test",
      delivered: true,
      retryAfter: 60,
      sent: true,
    } as never);
    await flow.resend();
    expect(flow.state.notice).toBe("確認メールを送信しました。");
  });
  it.each(["verify", "resend"] as const)(
    "returns to login with a clear message when the pending login expired during %s",
    async (action) => {
      const { flow, request, authenticated } = setup();
      await flow.load();
      expect(flow.state.mode).toBe("confirm");
      request.mockRejectedValueOnce(
        new AuthRequestError(401, "ログインをやり直してください。"),
      );
      if (action === "verify") await flow.verify("123456");
      else await flow.resend();
      expect(flow.state.mode).toBe("login");
      expect(flow.state.confirmation).toBeNull();
      expect(flow.state.error).toContain("ログインの有効期限が切れました");
      expect(authenticated).not.toHaveBeenCalled();
    },
  );
  it.each(["login", "register"] as const)(
    "stops at confirmation after %s until a code is verified",
    async (mode) => {
      const { flow, request, authenticated } = setup();
      flow.mode(mode);
      await flow.credentials(
        "test@example.test",
        "test-password-123",
        "テスト",
      );
      expect(request.mock.calls.map(([path]) => path)).toEqual([
        mode === "login" ? "/sign-in/email" : "/sign-up/email",
        "/confirmation/status",
        "/confirmation/send",
      ]);
      expect(flow.state.mode).toBe("confirm");
      expect(flow.state.confirmation?.retryAfter).toBe(60);
      expect(authenticated).not.toHaveBeenCalled();
      await flow.verify("123456");
      expect(authenticated).toHaveBeenCalledTimes(1);
    },
  );
  it("sends the Turnstile token only with a sign-up", async () => {
    for (const mode of ["register", "login"] as const) {
      const { flow, request } = setup();
      flow.mode(mode);
      await flow.credentials(
        "test@example.test",
        "test-password-123",
        "テスト",
        "turnstile-token",
      );
      expect((request.mock.calls[0] as unknown[])[2]).toEqual(
        mode === "register"
          ? { "x-turnstile-token": "turnstile-token" }
          : undefined,
      );
    }
  });
  it("reports whether credentials were sent, so an unspent Turnstile token is kept", async () => {
    const { flow, request } = setup();
    flow.mode("register");
    expect(
      await flow.credentials("test@example.test", "short", "テスト", "token"),
    ).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(
      await flow.credentials(
        "test@example.test",
        "test-password-123",
        "テスト",
        "token",
      ),
    ).toBe(true);
  });
  it("names the field that is wrong when registering", async () => {
    const { flow, request } = setup();
    flow.mode("register");
    for (const [password, name, error] of [
      ["test-password-123", " ", "名前を入力してください。"],
      [
        "test-password-123",
        "あ".repeat(121),
        "名前は120文字以内で入力してください。",
      ],
      ["short", "テスト", "パスワードは10〜128文字で入力してください。"],
      [
        "a".repeat(129),
        "テスト",
        "パスワードは10〜128文字で入力してください。",
      ],
    ]) {
      await flow.credentials("test@example.test", password, name, "token");
      expect(flow.state.error).toBe(error);
    }
    expect(request).not.toHaveBeenCalled();
    await flow.newPassword("reset-token", "short");
    expect(flow.state.error).toBe(
      "パスワードは10〜128文字で入力してください。",
    );
  });
  it("applies confirmation to Google, and reloads an existing pending session without signing in again", async () => {
    const { flow, google, authenticated } = setup();
    await flow.google();
    expect(google).toHaveBeenCalledTimes(1);
    expect(authenticated).not.toHaveBeenCalled();
    expect(flow.state.mode).toBe("confirm");
    const pending = setup();
    await pending.flow.load();
    expect(pending.flow.state.mode).toBe("confirm");
    expect(pending.google).not.toHaveBeenCalled();
  });
  it("runs Apple like Google: begin, the transport, then the confirmation check", async () => {
    const order: string[] = [];
    const { request, authenticated, cancel } = setup();
    const flow = new AuthFlow({
      request: async (path: string) => {
        order.push(path);
        return request(path);
      },
      begin: async () => {
        order.push("begin");
      },
      apple: async () => {
        order.push("apple");
      },
      authenticated,
      cancel,
      google: async () => {},
      resetRedirect: "https://example.test/reset-password",
    });
    await flow.apple();
    expect(order.slice(0, 3)).toEqual([
      "begin",
      "apple",
      "/confirmation/status",
    ]);
    expect(flow.state.mode).toBe("confirm");
  });
  it("does nothing when the transport has no Apple support", async () => {
    const { request, authenticated, cancel } = setup();
    const begin = vi.fn(async () => {});
    const flow = new AuthFlow({
      request,
      begin,
      authenticated,
      cancel,
      google: async () => {},
      resetRedirect: "https://example.test/reset-password",
    });
    await flow.apple();
    expect(begin).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(flow.state.mode).toBe("login");
  });
  it("serializes credential submissions without retaining credentials in form state", async () => {
    const { flow, request } = setup();
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    request.mockImplementationOnce(async () => {
      await blocked;
      return {};
    });
    const first = flow.credentials(
      "test@example.test",
      "test-password-123",
      "Test",
    );
    await flow.credentials("test@example.test", "test-password-123", "Test");
    expect(request).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(JSON.stringify(flow.state)).not.toContain("test-password-123");
    expect(JSON.stringify(flow.state)).not.toContain("test@example.test");
  });
  it("keeps a failed confirmation retryable and never reports authenticated", async () => {
    const { flow, request, authenticated } = setup();
    await flow.load();
    request.mockRejectedValueOnce(
      new AuthRequestError(400, "コードが違います。"),
    );
    await flow.verify("123456");
    expect(flow.state.error).toBe("コードが違います。");
    expect(flow.state.busy).toBe(false);
    expect(authenticated).not.toHaveBeenCalled();
    await flow.verify("123456");
    expect(authenticated).toHaveBeenCalledTimes(1);
  });
  it("does not expose raw provider/DB errors or enter confirmation on a failed login", async () => {
    const { flow, request, authenticated } = setup();
    request.mockRejectedValueOnce(
      new AuthRequestError(500, "secret-token=private"),
    );
    await flow.credentials("test@example.test", "password-123", "Test");
    expect(flow.state.mode).toBe("login");
    expect(flow.state.error).not.toContain("private");
    expect(authenticated).not.toHaveBeenCalled();
  });
  it("does not mention invitations when a login is forbidden", async () => {
    const { flow, request } = setup();
    request.mockRejectedValueOnce(new AuthRequestError(403, "Forbidden"));
    await flow.credentials("test@example.test", "test-password-123", "Test");
    expect(flow.state.error).toBe(
      "このアカウントではログインできません。別の方法でお試しください。",
    );
  });
  it("shows the suspended message from a refused password sign-in", async () => {
    const { flow, request, authenticated } = setup();
    request.mockRejectedValueOnce(new AuthRequestError(403, SUSPENDED_MESSAGE));
    await flow.credentials("test@example.test", "test-password-123", "Test");
    expect(flow.state.error).toBe(SUSPENDED_MESSAGE);
    expect(flow.state.mode).toBe("login");
    expect(authenticated).not.toHaveBeenCalled();
  });
  it("lets a user cancel a provisional session before switching methods", async () => {
    const { flow, cancel } = setup();
    await flow.load();
    flow.mode("register");
    expect(flow.state.mode).toBe("confirm");
    await flow.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(flow.state.mode).toBe("login");
    expect(flow.state.confirmation).toBeNull();
  });
});
