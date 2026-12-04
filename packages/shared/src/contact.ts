// Contact goes through the owner's Google Form, so it spends none of the
// Resend quota. Web and the app pre-fill only the environment (platform and
// versions); nothing that identifies the person goes into the URL.
export const CONTACT_EMAIL = "info@crelo.dev";

// From the form's "Get pre-filled link". Placeholders until the owner shares
// it; they must be replaced before release.
export const CONTACT_FORM = {
  formId: "PLACEHOLDER_FORM_ID",
  environmentEntry: "entry.0",
} as const;

export const CONTACT_ENVIRONMENT_MAX = 200;

export function contactFormUrl(environment: string) {
  // Cut by code point: a half surrogate pair makes encodeURIComponent throw.
  const value = encodeURIComponent(
    Array.from(environment).slice(0, CONTACT_ENVIRONMENT_MAX).join(""),
  );
  return `https://docs.google.com/forms/d/e/${CONTACT_FORM.formId}/viewform?usp=pp_url&${CONTACT_FORM.environmentEntry}=${value}`;
}
