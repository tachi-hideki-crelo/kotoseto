ALTER TABLE session ADD COLUMN email_confirmed integer NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE TABLE login_confirmation_challenges (
  session_id text PRIMARY KEY NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  nonce text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  delivered integer NOT NULL DEFAULT 0 CHECK (delivered IN (0, 1)),
  sent_at integer NOT NULL,
  expires_at integer NOT NULL
);
