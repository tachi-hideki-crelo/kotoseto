import { API_ORIGIN } from "./auth";

// apps/web/public/turnstile.html. Workers Assets redirects it to
// "/turnstile" (html_handling auto-trailing-slash), so both URLs are the
// page; loading the file name keeps it working if that setting changes.
export const TURNSTILE_PAGE = `${API_ORIGIN}/turnstile.html`;
const PAGE_URLS = [TURNSTILE_PAGE, `${API_ORIGIN}/turnstile`];

export function onTurnstilePage(url: string | undefined) {
  return (
    !!url &&
    PAGE_URLS.some((page) => url === page || url.startsWith(`${page}?`))
  );
}
