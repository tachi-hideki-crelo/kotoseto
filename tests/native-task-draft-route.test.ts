import { describe, expect, it } from "vitest";
import {
  draftLoadKey,
  draftRouteState,
  isNotFound,
  isRetryableFetchError,
} from "../apps/native/src/lib/task-draft-route";

const ready = { hasData: true, loading: false, error: null };
const base = {
  draftId: "draft-1",
  userId: "user-1",
  sessionPending: false,
  workspace: ready,
};
const key = draftLoadKey("draft-1", "user-1") ?? "";

describe("opening a saved draft in the task editor", () => {
  it("is not involved without a draft in the route", () => {
    expect(
      draftRouteState({ ...base, draftId: undefined, loaded: null }),
    ).toEqual({ kind: "none" });
  });

  it("waits for the session, then asks a signed-out person to sign in", () => {
    expect(
      draftRouteState({
        ...base,
        userId: null,
        sessionPending: true,
        loaded: null,
      }).kind,
    ).toBe("loading");
    expect(draftRouteState({ ...base, userId: null, loaded: null })).toEqual({
      kind: "error",
      message:
        "下書きを開くには、ログインしてください。ログインすると、この画面で自動的に開きます。",
      gone: false,
      retry: false,
    });
  });

  it("keeps an open draft while the session is checked again", () => {
    expect(
      draftRouteState({
        ...base,
        sessionPending: true,
        loaded: { key, draft: {} },
      }).kind,
    ).toBe("ready");
  });

  it("never uses a draft loaded for someone else", () => {
    const other = { key: draftLoadKey("draft-1", "user-2") ?? "", draft: {} };
    expect(draftRouteState({ ...base, loaded: other }).kind).toBe("loading");
    expect(draftLoadKey("draft-1", null)).toBeUndefined();
  });

  it("shows a fetch error, or offers a new task when the draft is gone", () => {
    expect(
      draftRouteState({
        ...base,
        loaded: { key, draft: null, error: "通信できません", retryable: true },
      }),
    ).toEqual({
      kind: "error",
      message: "通信できません",
      gone: false,
      retry: true,
    });
    expect(
      draftRouteState({ ...base, loaded: { key, draft: null } }),
    ).toMatchObject({ kind: "error", gone: true, retry: false });
    expect(isNotFound({ code: "NOT_FOUND" })).toBe(true);
    expect(isNotFound({ code: "CONFLICT" })).toBe(false);
    expect(isNotFound(null)).toBe(false);
    // Trying again is offered only where it may help.
    expect(
      draftRouteState({
        ...base,
        loaded: { key, draft: null, error: "入力が正しくありません" },
      }),
    ).toMatchObject({ kind: "error", retry: false });
    expect(isRetryableFetchError(new TypeError("Network request failed"))).toBe(
      true,
    );
    expect(isRetryableFetchError({ code: "SERVICE_UNAVAILABLE" })).toBe(true);
    expect(isRetryableFetchError({ code: "BAD_REQUEST" })).toBe(false);
    expect(isRetryableFetchError({ code: "FORBIDDEN" })).toBe(false);
    // An abort or timeout carries a number code: no answer, so try again.
    expect(isRetryableFetchError({ code: 20, name: "AbortError" })).toBe(true);
  });

  it("waits for the workspace, and stops waiting once it fails", () => {
    const loaded = { key, draft: {} };
    expect(draftRouteState({ ...base, loaded }).kind).toBe("ready");
    expect(
      draftRouteState({
        ...base,
        loaded,
        workspace: { hasData: false, loading: true, error: null },
      }).kind,
    ).toBe("loading");
    expect(
      draftRouteState({
        ...base,
        loaded,
        workspace: { hasData: false, loading: false, error: "失敗しました" },
      }),
    ).toEqual({
      kind: "error",
      message: "失敗しました",
      gone: false,
      retry: false,
    });
    // Offline with nothing kept: no error text, still not an endless wait.
    expect(
      draftRouteState({
        ...base,
        loaded,
        workspace: { hasData: false, loading: false, error: null },
      }),
    ).toMatchObject({ kind: "error", gone: false });
  });
});
