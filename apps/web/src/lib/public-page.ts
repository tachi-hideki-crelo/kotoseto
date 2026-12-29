import { useEffect } from "react";

/**
 * For a page that opens without signing in: its title, its own address as the
 * canonical one (index.html names the top page, on the domain that counts
 * whatever host this is opened on), and the jump to the hash. The page renders
 * after load, so the browser cannot do that jump itself.
 */
export function usePublicPage(title: string) {
  useEffect(() => {
    if (location.hash)
      // Not decoded: the ids are ASCII, and a malformed hash would throw.
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);
  useEffect(() => {
    const canonical = document.querySelector<HTMLLinkElement>(
      'link[rel="canonical"]',
    );
    const before = { title: document.title, href: canonical?.href };
    document.title = `${title} — コトセト`;
    if (canonical)
      // No lookbehind: Safari before 16.4 would not parse the whole bundle.
      canonical.href =
        new URL(canonical.href).origin +
        location.pathname.replace(/(.)\/$/, "$1");
    return () => {
      document.title = before.title;
      if (canonical && before.href) canonical.href = before.href;
    };
  }, [title]);
}
