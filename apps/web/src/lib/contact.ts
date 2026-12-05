import { contactFormUrl } from "@taskroom/shared";

// The browser's user agent is the only environment the web can tell; it names
// no person.
export function webContactUrl() {
  return contactFormUrl(`Web / ${navigator.userAgent}`);
}
