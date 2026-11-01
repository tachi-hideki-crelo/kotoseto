import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { expect, it } from "vitest";
import { PERSONAL_TABLES } from "../packages/api/src/account";
import * as schema from "../packages/db/src/schema";

// References to user that account deletion keeps on purpose, and why.
const KEPT: Record<string, string> = {
  "messages.author_id": "posts stay, shown as 退会したユーザー",
  "attachments.uploader_id": "attachments stay with their posts and tasks",
  "tasks.assignee_id": "cleared by departure in the projects left",
  "recurring_tasks.creator_id": "stopped by departure in the projects left",
  "invitations.inviter_id": "kept with inviter_name anonymized",
  "workspaces.owner_id": "the owner account cannot be deleted",
  "projects.host_id": "hosted projects are transferred or deleted first",
  "project_members.user_id": "removed by departure or project deletion",
  "friends.contact_user_id": "set to NULL explicitly",
  "reports.reporter_id": "reports stay as operator records; SET NULL on delete",
  "reports.target_user_id":
    "reports stay as operator records; SET NULL on delete",
  "user_blocks.blocker_id":
    "rows deleted explicitly on account deletion (both sides)",
  "user_blocks.blocked_id":
    "rows deleted explicitly on account deletion (both sides)",
};

it("handles every table that references user", () => {
  const references = (Object.values(schema) as unknown[])
    .filter((value): value is SQLiteTable => value instanceof SQLiteTable)
    .flatMap((table) => {
      const config = getTableConfig(table);
      return config.foreignKeys
        .map((key) => key.reference())
        .filter((ref) => getTableConfig(ref.foreignTable).name === "user")
        .flatMap((ref) => ref.columns.map((c) => `${config.name}.${c.name}`));
    });
  // Sanity check that the scan sees both kinds of reference.
  expect(references).toContain("personal_notes.user_id");
  expect(references).toContain("messages.author_id");
  const deleted = new Set<string>(PERSONAL_TABLES.map((t) => `${t}.user_id`));
  const unhandled = references.filter((r) => !deleted.has(r) && !(r in KEPT));
  expect(unhandled).toEqual([]);
});
