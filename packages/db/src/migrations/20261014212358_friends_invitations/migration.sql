-- Additive migration: preserve invitations and their tokens without rebuilding the table.
ALTER TABLE invitations ADD COLUMN inviter_id TEXT REFERENCES user(id);
--> statement-breakpoint
ALTER TABLE invitations ADD COLUMN inviter_name TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE invitations ADD COLUMN project_name TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE invitations ADD COLUMN mail_status TEXT NOT NULL DEFAULT 'legacy' CHECK(mail_status IN ('legacy','pending','sending','sent','failed'));
--> statement-breakpoint
ALTER TABLE invitations ADD COLUMN mail_attempted_at TEXT;
--> statement-breakpoint
UPDATE invitations SET inviter_id=(SELECT host_id FROM projects WHERE id=invitations.project_id), inviter_name=COALESCE((SELECT name FROM user WHERE id=(SELECT host_id FROM projects WHERE id=invitations.project_id)),''), project_name=COALESCE((SELECT name FROM projects WHERE id=invitations.project_id),'');
--> statement-breakpoint
CREATE INDEX invitation_sender_idx ON invitations(inviter_id,created_at,id);
--> statement-breakpoint
CREATE INDEX invitation_recipient_idx ON invitations(email,accepted_by,revoked,expires_at);
--> statement-breakpoint
CREATE TABLE friends (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  contact_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  CHECK(contact_user_id IS NULL OR contact_user_id!=user_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX friend_owner_email_idx ON friends(user_id,email);
--> statement-breakpoint
CREATE INDEX friend_owner_idx ON friends(user_id,created_at,id);
--> statement-breakpoint
CREATE INDEX friend_contact_idx ON friends(contact_user_id);
