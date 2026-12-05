import type { Snapshot } from "@taskroom/shared";
import { welcomeCards } from "@taskroom/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WelcomeGuide } from "../apps/web/src/components/WelcomeGuide";
import {
  forgetGuideRequest,
  markWelcomeSeen,
  rememberGuideRequest,
  shouldOpenWelcome,
} from "../apps/web/src/lib/welcome-guide";

describe("welcomeCards", () => {
  it("has the four cards in order on both platforms", () => {
    for (const platform of ["web", "mobile"] as const)
      expect(welcomeCards(platform).map((card) => card.title)).toEqual([
        "コトセトへようこそ",
        "プロジェクト",
        "タスクとビュー",
        "チャットとメモ",
      ]);
  });
  it("tells each platform where to create a project", () => {
    expect(welcomeCards("web")[1].body).toContain(
      "左のメニューの「プロジェクト」の＋から作れます。",
    );
    expect(welcomeCards("mobile")[1].body).toContain(
      "ホームの上の「＋ 作成」から作れます。",
    );
    expect(welcomeCards("web")[1].body.join("")).not.toContain("＋ 作成");
  });
});

describe("shouldOpenWelcome", () => {
  const snapshot = (guides?: Snapshot["guides"]) =>
    ({ guides }) as unknown as Snapshot;
  const open = (
    overrides: Partial<Parameters<typeof shouldOpenWelcome>[0]> = {},
  ) =>
    shouldOpenWelcome({
      snapshot: snapshot({ welcome: false }),
      online: true,
      fromCache: false,
      href: "http://127.0.0.1/",
      ...overrides,
    });
  it("opens for someone who has not closed it, on a plain home URL", () => {
    expect(open()).toBe(true);
  });
  it("stays closed when seen, unknown, offline, cached or signed out", () => {
    expect(open({ snapshot: snapshot({ welcome: true }) })).toBe(false);
    expect(open({ snapshot: snapshot(undefined) })).toBe(false);
    expect(open({ snapshot: null })).toBe(false);
    expect(open({ online: false })).toBe(false);
    expect(open({ fromCache: true })).toBe(false);
  });
  it("leaves the screen to a link that opens something else", () => {
    for (const path of [
      "/?task=1",
      "/?project=p",
      "/?settings=google-calendar",
      "/?message=m&project=p",
      "/?tab=chat",
      "/#invite=t",
      "/reset-password?token=t",
    ])
      expect(open({ href: `http://127.0.0.1${path}` }), path).toBe(false);
  });
  // After Google or Apple sign-in the page comes back to a plain "/" and the
  // invitation is restored from sessionStorage, not the URL.
  it("leaves the screen to an invitation kept from before signing in", () => {
    expect(open({ pendingInvite: true })).toBe(false);
  });
});

// The help page's /?guide=welcome link: signing in with Google or Apple
// returns to a plain "/", so the request is kept in sessionStorage.
describe("rememberGuideRequest", () => {
  const storage = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  };
  it("keeps the request across signing in until it is used", () => {
    const kept = storage();
    expect(rememberGuideRequest("http://127.0.0.1/?guide=welcome", kept)).toBe(
      true,
    );
    expect(rememberGuideRequest("http://127.0.0.1/", kept)).toBe(true);
    forgetGuideRequest(kept);
    expect(rememberGuideRequest("http://127.0.0.1/", kept)).toBe(false);
  });
  it("is not a request on a plain URL", () => {
    expect(
      rememberGuideRequest("http://127.0.0.1/?guide=other", storage()),
    ).toBe(false);
  });
});

describe("markWelcomeSeen", () => {
  it("marks the welcome guide and keeps any other guide", () => {
    const data = {
      guides: { welcome: false, other: false },
    } as unknown as Snapshot;
    expect(markWelcomeSeen(data)?.guides).toEqual({
      welcome: true,
      other: false,
    });
    expect(markWelcomeSeen(null)).toBeNull();
  });
});

describe("WelcomeGuide", () => {
  const render = (hasProjects: boolean, initialIndex: number) =>
    renderToStaticMarkup(
      createElement(WelcomeGuide, {
        hasProjects,
        initialIndex,
        onClose: () => {},
      }),
    );
  it("starts on the first card with skip and next", () => {
    const html = render(false, 0);
    expect(html).toContain("はじめての方へ");
    expect(html).toContain("コトセトへようこそ");
    expect(html).toContain("1 / 4");
    expect(html).toContain("スキップ");
    expect(html).toContain("次へ");
    expect(html).not.toContain("戻る");
  });
  it("offers to create a project on the last card when there is none", () => {
    const html = render(false, 3);
    expect(html).toContain("4 / 4");
    expect(html).toContain("プロジェクトを作成");
    expect(html).toContain("あとで");
    expect(html).not.toContain("はじめる");
  });
  it("just starts on the last card when there are projects", () => {
    const html = render(true, 3);
    expect(html).toContain("はじめる");
    expect(html).not.toContain("プロジェクトを作成");
    expect(html).toContain("戻る");
  });
});
