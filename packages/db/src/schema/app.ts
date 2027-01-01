import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { taskCompletionSql, taskExpirySql } from "../task-retention";
import { user } from "./auth";

export const profileAvatars = sqliteTable(
  "profile_avatars",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    mime: text({ enum: ["image/jpeg", "image/png", "image/webp"] }).notNull(),
    size: integer().notNull(),
    objectKey: text("object_key").notNull().unique(),
    hash: text().notNull(),
    ready: integer().notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("profile_avatar_user_idx").on(t.userId, t.createdAt),
    check(
      "profile_avatar_mime",
      sql`${t.mime} IN ('image/jpeg','image/png','image/webp')`,
    ),
    check("profile_avatar_size", sql`${t.size}>0 AND ${t.size}<=2097152`),
    check("profile_avatar_ready", sql`${t.ready} IN (0,1,2)`),
  ],
);
export const userProfiles = sqliteTable(
  "user_profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text(),
    avatarId: text("avatar_id").references(() => profileAvatars.id, {
      onDelete: "set null",
    }),
    version: integer().notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check(
      "profile_name",
      sql`${t.name} IS NULL OR length(${t.name}) BETWEEN 1 AND 60`,
    ),
    check("profile_version", sql`${t.version}>0`),
  ],
);

export const workspaces = sqliteTable("workspaces", {
  id: text().primaryKey(),
  name: text().notNull(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => user.id),
});
export const workspaceMembers = sqliteTable(
  "workspace_members",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);
export const projects = sqliteTable(
  "projects",
  {
    id: text().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    hostId: text("host_id").references(() => user.id),
    name: text().notNull(),
    description: text().notNull().default(""),
    color: text().notNull(),
    emoji: text(),
    createdAt: text("created_at").notNull(),
    // How long completed tasks are kept, following the host's plan.
    retentionTier: text("retention_tier", { enum: ["free", "plus"] })
      .notNull()
      .default("free"),
    retentionGraceUntil: text("retention_grace_until"),
    // The last stage the host was emailed about.
    retentionMail: text("retention_mail", { enum: ["start", "soon"] }),
    // When a mail to the host last failed; those hosts are tried last.
    retentionMailFailedAt: text("retention_mail_failed_at"),
    // When the members were told the date in retention_grace_until for the
    // second time. The grace never ends before that.
    retentionWarnedAt: text("retention_warned_at"),
  },
  (t) => [index("project_host_idx").on(t.hostId)],
);
// Per-host attachment quota override; hosts without a row use the default.
export const storageLimits = sqliteTable(
  "storage_limits",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    bytes: integer().notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [check("storage_limit_bytes_positive", sql`${t.bytes} > 0`)],
);
// Plus purchases and grants. A user is on Plus while any row is active and
// unexpired.
export const subscriptions = sqliteTable(
  "subscriptions",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    source: text({ enum: ["manual", "revenuecat"] }).notNull(),
    active: integer().notNull(),
    expiresAt: text("expires_at"),
    trial: integer({ mode: "boolean" }).notNull().default(false),
    store: text({ enum: ["stripe", "app_store", "play_store"] }),
    willRenew: integer("will_renew", { mode: "boolean" })
      .notNull()
      .default(false),
    updatedAt: text("updated_at").notNull(),
    // What to tell the user about a purchase: see PlanNotice.
    notice: text({ enum: ["payment", "contracts"] }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.source] }),
    check("subscription_source", sql`${t.source} IN ('manual','revenuecat')`),
  ],
);
// Deleted accounts whose billing on the Web may still have to be stopped. No
// reference to user: little more than the ID is kept, and only until that is
// done. known: a purchase was on record, so RevenueCat must have the customer.
export const billingClosures = sqliteTable("billing_closures", {
  userId: text("user_id").primaryKey(),
  createdAt: text("created_at").notNull(),
  attempts: integer().notNull().default(0),
  nextAttemptAt: text("next_attempt_at").notNull(),
  known: integer().notNull().default(0),
});
export const projectMembers = sqliteTable(
  "project_members",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    role: text({ enum: ["admin", "member"] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index("member_user_idx").on(t.userId),
  ],
);
// What people sort a project's tasks by, shared by everyone in it.
export const taskCategories = sqliteTable(
  "task_categories",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text().notNull(),
    // categoryNameKey(name): names that read the same are one category.
    nameKey: text("name_key").notNull(),
    emoji: text().notNull(),
    color: text().notNull(),
    position: integer().notNull(),
    version: integer().notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("task_category_name_unique").on(t.projectId, t.nameKey),
    check("task_category_name", sql`length(${t.name}) BETWEEN 1 AND 20`),
    check("task_category_emoji", sql`length(${t.emoji}) BETWEEN 1 AND 16`),
    check("task_category_position", sql`${t.position}>=0`),
    check("task_category_version", sql`${t.version}>0`),
  ],
);
export const recurringTasks = sqliteTable(
  "recurring_tasks",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    creatorId: text("creator_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    template: text("template_json").notNull(),
    unit: text({ enum: ["day", "week", "month", "year"] }).notNull(),
    interval: integer().notNull(),
    advanceDays: integer("advance_days").notNull(),
    active: integer().notNull().default(1),
    nextOccurrence: integer("next_occurrence").notNull(),
    nextAddDate: text("next_add_date"),
    version: integer().notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("recurring_project_idx").on(t.projectId, t.createdAt),
    index("recurring_due_idx").on(t.active, t.nextAddDate),
    check("recurring_template_json", sql`json_valid(${t.template})`),
    check("recurring_unit", sql`${t.unit} IN ('day','week','month','year')`),
    check(
      "recurring_interval",
      sql`${t.interval} BETWEEN 1 AND 999 AND (${t.unit}!='year' OR ${t.interval}=1)`,
    ),
    check("recurring_advance", sql`${t.advanceDays} BETWEEN 0 AND 365`),
    check("recurring_active", sql`${t.active} IN (0,1)`),
    check("recurring_cursor", sql`${t.nextOccurrence}>0`),
    check("recurring_version", sql`${t.version}>0`),
  ],
);
export const tasks = sqliteTable(
  "tasks",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    title: text().notNull(),
    description: text().notNull().default(""),
    status: text({ enum: ["todo", "in_progress", "done"] }).notNull(),
    priority: text({
      enum: ["none", "low", "medium", "high", "urgent"],
    }).notNull(),
    assigneeId: text("assignee_id").references(() => user.id),
    startDate: text("start_date"),
    startAt: text("start_at"),
    dueDate: text("due_date"),
    dueAt: text("due_at"),
    remindAt: text("remind_at"),
    version: integer().notNull().default(1),
    sourceMessageId: text("source_message_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
    recurringTaskId: text("recurring_task_id").references(
      () => recurringTasks.id,
      { onDelete: "set null" },
    ),
    recurringOccurrence: integer("recurring_occurrence"),
    // Up to three IDs of the project's task_categories. Migration 0033 checks
    // the form; a check here would make Drizzle rebuild the table.
    categoryIds: text("category_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
  },
  (t) => [
    index("task_project_idx").on(t.projectId),
    index("task_reminder_idx").on(t.remindAt, t.status),
    index("task_history_idx").on(
      t.projectId,
      t.status,
      sql.raw(taskCompletionSql),
      t.id,
    ),
    index("task_retention_idx").on(t.status, sql.raw(taskExpirySql), t.id),
    uniqueIndex("task_source_unique").on(t.sourceMessageId),
    uniqueIndex("task_recurring_occurrence_unique").on(
      t.recurringTaskId,
      t.recurringOccurrence,
    ),
  ],
);
export const personalNotes = sqliteTable(
  "personal_notes",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text().notNull(),
    body: text().notNull().default(""),
    version: integer().notNull().default(1),
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("note_user_updated_idx").on(t.userId, t.updatedAt, t.id),
    check("note_title", sql`length(${t.title}) BETWEEN 0 AND 200`),
    check("note_body", sql`length(${t.body})<=10000`),
    check("note_version", sql`${t.version}>0`),
  ],
);
// Unfinished new tasks a person saved to come back to, on any of their
// devices. Only the form's text and choices are kept, never attachments.
// A deleted project's drafts keep their input and lose the project
// (project_id ON DELETE SET NULL).
export const taskDrafts = sqliteTable(
  "task_drafts",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    data: text().notNull(),
    version: integer().notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("task_draft_user_idx").on(t.userId, t.updatedAt, t.id),
    check(
      "task_draft_data",
      sql`json_valid(${t.data}) AND length(${t.data})<=100000`,
    ),
    check("task_draft_version", sql`${t.version}>0`),
  ],
);
// Which first-run guides a person has closed, per layout platform (web or
// mobile), so a guide shows once per platform and never again on a new
// device. The guide name is checked by the API, not here, so new guides need
// no migration.
export const userGuides = sqliteTable(
  "user_guides",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: text().notNull(),
    guide: text().notNull(),
    seenAt: text("seen_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.platform, t.guide] }),
    check("user_guide_platform", sql`${t.platform} IN ('web','mobile')`),
  ],
);
export const projectCompletionPreferences = sqliteTable(
  "project_completion_preferences",
  {
    userId: text("user_id").notNull(),
    projectId: text("project_id").notNull(),
    enabled: integer().notNull().default(0),
    version: integer().notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.projectId] }),
    foreignKey({
      columns: [t.projectId, t.userId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }).onDelete("cascade"),
    check("project_completion_enabled", sql`${t.enabled} IN (0,1)`),
    check("project_completion_version", sql`${t.version}>0`),
  ],
);
export const taskCompletionPreferences = sqliteTable(
  "task_completion_preferences",
  {
    userId: text("user_id").notNull(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    enabled: integer().notNull(),
    version: integer().notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.taskId] }),
    index("task_completion_task_idx").on(t.taskId),
    index("task_completion_member_idx").on(t.projectId, t.userId),
    foreignKey({
      columns: [t.projectId, t.userId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }).onDelete("cascade"),
    check("task_completion_enabled", sql`${t.enabled} IN (0,1)`),
    check("task_completion_version", sql`${t.version}>0`),
  ],
);
export const messages = sqliteTable(
  "messages",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id),
    body: text().notNull(),
    mentions: text().notNull().default("[]"),
    version: integer().notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [
    index("message_project_date_idx").on(t.projectId, t.createdAt),
    index("message_author_idx").on(t.authorId, t.projectId),
    uniqueIndex("message_id_project_unique").on(t.id, t.projectId),
  ],
);
export const messageReplies = sqliteTable(
  "message_replies",
  {
    messageId: text("message_id").primaryKey(),
    rootMessageId: text("root_message_id").notNull(),
    projectId: text("project_id").notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.messageId, t.projectId],
      foreignColumns: [messages.id, messages.projectId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.rootMessageId, t.projectId],
      foreignColumns: [messages.id, messages.projectId],
    }).onDelete("cascade"),
    check("message_reply_not_self", sql`${t.messageId} != ${t.rootMessageId}`),
    index("message_reply_root_idx").on(t.rootMessageId, t.messageId),
  ],
);
// A database trigger assigns stable arrival positions, including for older clients.
export const messagePositions = sqliteTable("message_positions", {
  sequence: integer().primaryKey({ autoIncrement: true }),
  messageId: text("message_id")
    .notNull()
    .unique()
    .references(() => messages.id, { onDelete: "cascade" }),
});
export const chatReadStates = sqliteTable(
  "chat_read_states",
  {
    userId: text("user_id").notNull(),
    projectId: text("project_id").notNull(),
    lastReadSequence: integer("last_read_sequence").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.projectId] }),
    foreignKey({
      columns: [t.projectId, t.userId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }).onDelete("cascade"),
    check("chat_read_sequence_nonnegative", sql`${t.lastReadSequence} >= 0`),
  ],
);
export const attachments = sqliteTable(
  "attachments",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    uploaderId: text("uploader_id")
      .notNull()
      .references(() => user.id),
    name: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    objectKey: text("object_key").notNull(),
    hash: text().notNull(),
    ready: integer().notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("attachment_project_idx").on(t.projectId),
    index("attachment_object_key_idx").on(t.objectKey),
  ],
);
// Survives project/attachment removal so failed R2 deletions can be retried.
export const fileDeletions = sqliteTable(
  "file_deletions",
  {
    objectKey: text("object_key").primaryKey().notNull(),
    createdAt: text("created_at").notNull(),
    size: integer().notNull().default(0),
  },
  (t) => [index("file_deletion_created_idx").on(t.createdAt, t.objectKey)],
);
export const attachmentLinks = sqliteTable(
  "attachment_links",
  {
    attachmentId: text("attachment_id")
      .notNull()
      .references(() => attachments.id, { onDelete: "cascade" }),
    targetType: text("target_type", { enum: ["task", "message"] }).notNull(),
    targetId: text("target_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.attachmentId, t.targetType, t.targetId] }),
    index("attachment_target_idx").on(t.targetType, t.targetId),
  ],
);
export const pageLayouts = sqliteTable(
  "page_layouts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    data: text().notNull(),
    version: integer().notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceId] })],
);
// Mobile display preferences have independent versions and never overwrite Web.
export const mobilePageLayouts = sqliteTable(
  "mobile_page_layouts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    data: text().notNull(),
    version: integer().notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceId] })],
);
export const notifications = sqliteTable(
  "notifications",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    kind: text({
      enum: ["assignment", "mention", "due", "completion", "host", "retention"],
    }).notNull(),
    taskId: text("task_id"),
    messageId: text("message_id"),
    // Who the notification came from; plain text on purpose (no foreign key).
    actorId: text("actor_id"),
    title: text().notNull(),
    eventKey: text("event_key").notNull().unique(),
    readAt: text("read_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("notification_user_idx").on(t.userId, t.createdAt)],
);
export const pushDevices = sqliteTable(
  "push_devices",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    token: text().notNull().unique(),
    platform: text({ enum: ["ios", "android"] }).notNull(),
    registeredAt: text("registered_at").notNull(),
  },
  (t) => [
    index("push_device_user_idx").on(t.userId),
    index("push_device_session_idx").on(t.sessionId),
  ],
);
export const pushDeliveries = sqliteTable(
  "push_deliveries",
  {
    notificationId: text("notification_id")
      .notNull()
      .references(() => notifications.id, { onDelete: "cascade" }),
    deviceId: text("device_id")
      .notNull()
      .references(() => pushDevices.id, { onDelete: "cascade" }),
    state: text().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: text("next_attempt_at").notNull(),
    receiptId: text("receipt_id"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.notificationId, t.deviceId] }),
    index("push_delivery_retry_idx").on(t.state, t.nextAttemptAt),
    index("push_delivery_receipt_idx").on(t.state, t.updatedAt),
  ],
);
export const widgetSlots = sqliteTable(
  "widget_slots",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    slot: integer().notNull(),
    kind: text({ enum: ["calendar", "project", "mine", "notes"] }).notNull(),
    projectId: text("project_id").references(() => projects.id),
    assignee: text({ enum: ["all", "me", "unassigned"] }).notNull(),
    period: text({ enum: ["all", "today", "week", "month", "none"] }).notNull(),
    priority: text({
      enum: ["all", "none", "low", "medium", "high", "urgent"],
    }).notNull(),
    sort: text({ enum: ["due", "priority", "updated"] })
      .notNull()
      .default("due"),
    // A user-chosen widget title. Null keeps the title derived from the kind.
    name: text(),
    // A memo widget shows an "add memo" button when set.
    addButton: integer("add_button", { mode: "boolean" })
      .notNull()
      .default(false),
    // The categories whose tasks the widget shows; none for all. Checked like
    // tasks.category_ids.
    categoryIds: text("category_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.slot] })],
);
// What a home screen widget shows its requests with (packages/api/src/widget-key.ts).
// session_id is not a foreign key: a login that merely expires keeps its keys.
// Triggers in migration 0032 delete the keys with a session that is ended early
// and when the password changes; Drizzle does not know about them.
export const widgetKeys = sqliteTable(
  "widget_keys",
  {
    // A random id of the installation, which has two and uses them in turn.
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    // SHA-256 of the key. The key itself is never stored.
    keyHash: text("key_hash").notNull().unique(),
    platform: text({ enum: ["ios", "android"] }).notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [
    index("widget_key_user_idx").on(t.userId),
    index("widget_key_session_idx").on(t.sessionId),
  ],
);
export const invitations = sqliteTable(
  "invitations",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    email: text().notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: text("expires_at").notNull(),
    acceptedBy: text("accepted_by"),
    revoked: integer().notNull().default(0),
    inviterId: text("inviter_id").references(() => user.id),
    inviterName: text("inviter_name").notNull().default(""),
    projectName: text("project_name").notNull().default(""),
    mailStatus: text("mail_status", {
      enum: ["legacy", "pending", "sending", "sent", "failed"],
    })
      .notNull()
      .default("legacy"),
    mailAttemptedAt: text("mail_attempted_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("invitation_sender_idx").on(t.inviterId, t.createdAt, t.id),
    index("invitation_recipient_idx").on(
      t.email,
      t.acceptedBy,
      t.revoked,
      t.expiresAt,
    ),
    check(
      "invitation_mail_status",
      sql`${t.mailStatus} IN ('legacy','pending','sending','sent','failed')`,
    ),
  ],
);
export const friends = sqliteTable(
  "friends",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    email: text().notNull(),
    contactUserId: text("contact_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("friend_owner_email_idx").on(t.userId, t.email),
    index("friend_owner_idx").on(t.userId, t.createdAt, t.id),
    index("friend_contact_idx").on(t.contactUserId),
    check(
      "friend_not_self",
      sql`${t.contactUserId} IS NULL OR ${t.contactUserId}!=${t.userId}`,
    ),
  ],
);
export const userBlocks = sqliteTable(
  "user_blocks",
  {
    blockerId: text("blocker_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    blockedId: text("blocked_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index("user_block_blocked_idx").on(t.blockedId),
    check("user_block_not_self", sql`${t.blockerId}<>${t.blockedId}`),
  ],
);
export const reports = sqliteTable(
  "reports",
  {
    id: text().primaryKey(),
    reporterId: text("reporter_id").references(() => user.id, {
      onDelete: "set null",
    }),
    targetUserId: text("target_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // No foreign keys: a report outlives the post and project it points at.
    messageId: text("message_id"),
    projectId: text("project_id"),
    reason: text({
      enum: ["spam", "harassment", "inappropriate", "other"],
    }).notNull(),
    note: text().notNull().default(""),
    snapshot: text().notNull(),
    status: text({ enum: ["open", "resolved", "dismissed"] })
      .notNull()
      .default("open"),
    resolution: text().notNull().default(""),
    createdAt: text("created_at").notNull(),
    closedAt: text("closed_at"),
  },
  (t) => [
    index("report_status_idx").on(t.status, t.createdAt),
    index("report_reporter_idx").on(t.reporterId, t.createdAt),
    check(
      "report_reason",
      sql`${t.reason} IN ('spam','harassment','inappropriate','other')`,
    ),
    check("report_status", sql`${t.status} IN ('open','resolved','dismissed')`),
  ],
);
export const operations = sqliteTable(
  "operations",
  {
    id: text().primaryKey(),
    userId: text("user_id").notNull(),
    kind: text().notNull(),
    fingerprint: text().notNull(),
    result: text().notNull(),
    guard: integer().notNull().default(1),
    createdAt: text("created_at").notNull(),
  },
  (t) => [check("operation_guard", sql`${t.guard} = 1`)],
);
export const rateLimits = sqliteTable("request_limits", {
  key: text().primaryKey(),
  count: integer().notNull(),
  expiresAt: integer("expires_at").notNull(),
});
