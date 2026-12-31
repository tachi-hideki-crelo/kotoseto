// Plain `?`-placeholder SQL shared by the author's own delete (deleteMessage)
// and the operator CLI, which inlines these into `wrangler d1 execute`. Keep
// them free of imports and runtime state.

// Order matters: the UPDATE must stay first so `atomic(..., true)` can check its
// affected rows. The template ends at `WHERE id=? AND deleted_at IS NULL`; the
// author's own delete appends its project, author and version conditions.
export const MESSAGE_DELETION_SQL = [
  "UPDATE messages SET body=?,mentions='[]',deleted_at=?,updated_at=?,version=version+1 WHERE id=? AND deleted_at IS NULL",
  "DELETE FROM attachment_links WHERE target_type='message' AND target_id=?",
  "DELETE FROM notifications WHERE message_id=?",
] as const satisfies readonly [string, string, string];

export const DELETED_MESSAGE_BODY = "このメッセージは削除されました。";

// Arguments for each statement of MESSAGE_DELETION_SQL, in order.
export function messageDeletionValues(
  messageId: string,
  now: string,
): unknown[][] {
  return [
    [DELETED_MESSAGE_BODY, now, now, messageId],
    [messageId],
    [messageId],
  ];
}

// Suspend an account. Arguments per statement, in order:
//   [suspendedAtMs, userId], [userId], [userId], [userId]
// Sessions go so a signed-in client is cut off at once; pending invitations the
// person sent are revoked so nothing from them can still be accepted.
export const SUSPEND_SQL: readonly string[] = [
  "UPDATE user SET suspended_at=? WHERE id=? AND deleted_at IS NULL AND suspended_at IS NULL",
  "DELETE FROM session WHERE user_id=?",
  "DELETE FROM widget_keys WHERE user_id=?",
  "UPDATE invitations SET revoked=1 WHERE inviter_id=? AND accepted_by IS NULL AND revoked=0",
];

// Lift a suspension. Arguments per statement: [userId], [userId]. A sign-in
// that passed the check just before the suspension can still have written a
// session after SUSPEND_SQL removed them, so the sessions go again here; only
// when the first statement lifted a suspension (changes(), as atomic() uses).
// A session written after this batch is a sign-in to an account that is no
// longer suspended, so it is left alone.
// Revoked invitations stay revoked. Widget keys went with the suspension, and
// a suspended account cannot get a new one.
export const UNSUSPEND_SQL: readonly string[] = [
  "UPDATE user SET suspended_at=NULL WHERE id=? AND suspended_at IS NOT NULL",
  "DELETE FROM session WHERE user_id=? AND changes()>0",
];
