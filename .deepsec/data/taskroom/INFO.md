# Kotoseto / taskroom

## What this codebase does

Kotoseto is an invite-only team task manager with project chat, private
attachments, personal notes, notifications, and Google Calendar integration.
A Bun monorepo contains React Web/PWA and Expo clients, a Hono Cloudflare
Worker, oRPC services, Better Auth, and Drizzle schemas for D1 (SQLite).
Private files use R2; Durable Objects publish synchronization notifications.

## Auth shape

- `createAuth` configures Better Auth for Google and email login. Application
  access also requires a verified email and session confirmation in D1.
- `getIdentity` and `contextFor` resolve server-side identity. `isLocal` permits
  demo identities only when both development mode and a loopback host match.
- `protectedProcedure` checks authentication; `member` checks project membership;
  `taskForUser` resolves the owning project before checking membership.
- `projectHost` / `projectHostGuard` restrict host operations. `projectGuard`
  and `writeGuard` include current membership in guarded database writes.
- `validOrigin` and `rateLimit` guard Worker mutations; API responses use
  `Cache-Control: no-store`. These do not replace resource authorization.

## Threat model

The highest-impact failures expose another project's messages, private files,
personal notes, or linked calendar credentials. A member must not edit/delete
another author's messages, acquire host privileges, reuse another user's
operation ID, or retain access after session or membership revocation.
Untrusted input includes chat text, mentions, uploads, invite tokens, OAuth
callbacks, and native requests. Evaluate each entry point at its server boundary.

## Project-specific patterns to flag

- In `packages/api/src/services.ts`, mutations must preserve operation-ID
  replay ownership, optimistic versions, and the final D1 batch guard.
- Message edits/deletes require both current membership and `authorId` equality;
  soft-deleted messages must not expose original text, mentions, or attachments.
- In `apps/server/src/files.ts`, attachment reads need membership and an active
  reference/retention check; uploads must keep quota and ready-state guards.
- In `apps/server/src/sync.ts`, forwarded identity headers originate at the
  Worker boundary; inspect that boundary before trusting them in a Durable Object.
- Personal notes, client caches, and calendar integrations have user-specific
  ownership; project membership alone does not grant access to those resources.
- Workspace membership and project membership are separate. The owner explicitly
  retains workspace membership and project-creation rights after leaving or
  removal from the last project. Existing project data still requires membership.
- Departure clears the user's assignment in both existing tasks and recurring
  templates, and stops schedules they created, within the guarded transaction.

## Known false-positives

- Demo identities and `/api/dev/session` are intentional only behind the
  `isLocal` environment-and-host gate. A missing gate is still a real issue.
- Local seed/test accounts are synthetic. Inspect production reachability
  before treating development fixtures as authentication bypasses.
- Raw D1 SQL uses bound values; dynamic placeholders and guarded SQL fragments
  are expected. Verify every interpolated fragment instead of blanket suppression.
- Better Auth's `requireEmailVerification: false` is paired with the separate
  session confirmation gate; verify all application entry points enforce it.
- `/api/config`, health, and native release metadata are intentionally public;
  that exception does not extend to snapshots, project data, or private files.
