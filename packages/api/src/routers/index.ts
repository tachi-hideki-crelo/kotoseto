import { ORPCError, type RouterClient } from "@orpc/server";
import {
  accountDeletionInput,
  calendarSettingsSchema,
  categoryFieldsSchema,
  completedTaskVisibilitySchema,
  dateOnlySchema,
  guideNameSchema,
  idSchema,
  layoutPlatformSchema,
  layoutSaveSchema,
  MAX_PROJECT_CATEGORIES,
  type Notification,
  noteFieldsSchema,
  operationSchema,
  profileSaveSchema,
  projectEmojiSchema,
  REPORT_REASONS,
  recurringTaskEditSchema,
  SUMMARY_CARD_COMPAT_IDS,
  statusSchema,
  taskCreationSchema,
  taskDraftFieldsSchema,
  taskFieldsSchema,
  viewSchema,
} from "@taskroom/shared";
import { z } from "zod";
import { deleteAccount, prepareDeletion } from "../account";
import { manageSubscription, plusCheckout, refreshPlan } from "../billing";
import { addBlock, listBlocks, removeBlock } from "../blocks";
import {
  copyCategories,
  createCategory,
  deleteCategory,
  reorderCategories,
  updateCategory,
} from "../categories";
import {
  listChatThreads,
  readChatThread,
  searchChatThreads,
} from "../chat-threads";
import {
  readCompletionPreference,
  saveCompletionPreference,
} from "../completion-notifications";
import { deleteDraft, listDrafts, readDraft, saveDraft } from "../drafts";
import {
  addFriend,
  getFriend,
  invitationCandidates,
  listFriends,
  receivedInvitations,
  removeFriend,
} from "../friends";
import {
  calendarStatus,
  requestCalendarSync,
  restartCalendarCreation,
  saveCalendarSettings,
} from "../google-calendar";
import { dismissGuide } from "../guides";
import { protectedProcedure as p, runService } from "../index";
import {
  pushRegistrationSchema,
  readWidgets,
  registerPush,
  saveWidgetSlot,
  unregisterPush,
  widgetSlotSchema,
} from "../mobile";
import {
  createNote,
  deleteNote,
  listNotes,
  readNote,
  updateNote,
} from "../notes";
import { planStatus } from "../plan";
import { readProfile, saveProfile } from "../profile";
import {
  acceptInvitation,
  acceptReceivedInvitation,
  createInvitation,
  createProject,
  deleteProject,
  leaveProject,
  removeMember,
  resendInvitation,
  saveLayout,
  transferHost,
  updateProject,
} from "../projects";
import {
  deleteRecurringTask,
  listRecurringTasks,
  setRecurringActive,
  updateRecurringTask,
} from "../recurring";
import { createReport } from "../reports";
import {
  activeAttachmentLinkSql,
  attachmentCutoff,
  completedTaskHistory,
  createMessage,
  createTask,
  deleteMessage,
  deleteTask,
  editMessage,
  member,
  notify,
  readChat,
  readTaskSummaries,
  rows,
  setTaskStatus,
  snapshot,
  sql,
  taskForUser,
  taskSummaryDetails,
  updateTask,
} from "../services";
import { storageUsage } from "../storage";
import { tasksForDay } from "../task-day";
import { issueWidgetKey, widgetKeyRequestSchema } from "../widget-key";

const projectFields = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().max(500).default(""),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  emoji: projectEmojiSchema.optional(),
});
export const appRouter = {
  threads: {
    list: p
      .input(
        z
          .object({
            projectId: idSchema,
            before: z.number().int().positive().optional(),
          })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("chat.threads", context, () =>
          listChatThreads(context, input),
        ),
      ),
    get: p
      .input(
        z
          .object({
            projectId: idSchema,
            messageId: idSchema,
            before: z.number().int().positive().optional(),
          })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("chat.thread", context, () =>
          readChatThread(context, input),
        ),
      ),
    search: p
      .input(
        z
          .object({
            projectId: idSchema,
            query: z.string().trim().min(2).max(100),
          })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("chat.search", context, () =>
          searchChatThreads(context, input),
        ),
      ),
  },
  googleCalendar: {
    restartCreation: p
      .input(z.object({ version: z.number().int().positive() }).strict())
      .handler(({ context, input }) =>
        runService("calendar.restart", context, () =>
          restartCalendarCreation(context, input.version),
        ),
      ),
    status: p
      .input(z.object({}).strict())
      .handler(({ context }) =>
        runService("calendar.status", context, () => calendarStatus(context)),
      ),
    save: p
      .input(calendarSettingsSchema)
      .handler(({ context, input }) =>
        runService("calendar.save", context, () =>
          saveCalendarSettings(context, input),
        ),
      ),
    sync: p
      .input(z.object({}).strict())
      .handler(({ context }) =>
        runService("calendar.sync", context, () =>
          requestCalendarSync(context),
        ),
      ),
  },
  friends: {
    get: p
      .input(z.object({ id: idSchema }).strict())
      .handler(({ context, input }) =>
        runService("friend.get", context, () => getFriend(context, input)),
      ),
    list: p
      .input(
        z.object({
          cursor: z
            .object({
              createdAt: z.iso.datetime({ offset: true }),
              id: idSchema,
            })
            .optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("friend.list", context, () => listFriends(context, input)),
      ),
    candidates: p
      .input(
        z.object({
          cursor: z
            .object({
              createdAt: z.iso.datetime({ offset: true }),
              id: idSchema,
            })
            .optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("friend.candidates", context, () =>
          invitationCandidates(context, input),
        ),
      ),
    add: p
      .input(
        z.union([
          operationSchema.extend({ invitationId: idSchema }).strict(),
          operationSchema
            .extend({ projectId: idSchema, userId: idSchema })
            .strict(),
        ]),
      )
      .handler(({ context, input }) =>
        runService("friend.add", context, () => addFriend(context, input)),
      ),
    remove: p
      .input(operationSchema.extend({ id: idSchema }).strict())
      .handler(({ context, input }) =>
        runService("friend.remove", context, () =>
          removeFriend(context, input),
        ),
      ),
  },
  drafts: {
    list: p.handler(({ context }) =>
      runService("draft.list", context, () => listDrafts(context)),
    ),
    // One draft, to continue it without fetching the whole list.
    get: p
      .input(z.object({ id: idSchema }))
      .handler(({ context, input }) =>
        runService("draft.get", context, () => readDraft(context, input.id)),
      ),
    save: p
      .input(
        z
          .object({
            id: idSchema.optional(),
            version: z.number().int().positive().optional(),
            projectId: idSchema.nullable(),
            fields: taskDraftFieldsSchema,
            operationId: z.uuid(),
          })
          .refine((input) => !input.id === !input.version, {
            message: "下書きの版を指定してください",
          }),
      )
      .handler(({ context, input }) =>
        runService("draft.save", context, () => saveDraft(context, input)),
      ),
    delete: p
      .input(
        operationSchema.extend({
          id: idSchema,
          version: z.number().int().positive(),
        }),
      )
      .handler(({ context, input }) =>
        runService("draft.delete", context, () => deleteDraft(context, input)),
      ),
  },
  notes: {
    list: p
      .input(
        z.object({
          query: z.string().trim().max(100).optional(),
          cursor: z
            .object({
              updatedAt: z.iso.datetime({ offset: true }),
              id: idSchema,
            })
            .optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("note.list", context, () => listNotes(context, input)),
      ),
    get: p
      .input(z.object({ id: idSchema }))
      .handler(({ context, input }) =>
        runService("note.get", context, () => readNote(context, input.id)),
      ),
    create: p
      .input(noteFieldsSchema.safeExtend({ operationId: z.uuid() }))
      .handler(({ context, input }) =>
        runService("note.create", context, () => createNote(context, input)),
      ),
    update: p
      .input(
        noteFieldsSchema.safeExtend({
          id: idSchema,
          version: z.number().int().positive(),
          operationId: z.uuid(),
        }),
      )
      .handler(({ context, input }) =>
        runService("note.update", context, () => updateNote(context, input)),
      ),
    delete: p
      .input(
        operationSchema.extend({
          id: idSchema,
          version: z.number().int().positive(),
        }),
      )
      .handler(({ context, input }) =>
        runService("note.delete", context, () => deleteNote(context, input)),
      ),
    convert: p
      .input(
        taskCreationSchema.safeExtend({
          noteId: idSchema,
          noteVersion: z.number().int().positive(),
          projectId: idSchema,
          operationId: z.uuid(),
        }),
      )
      .handler(({ context, input }) =>
        runService("note.convert", context, () => {
          const { noteId, noteVersion, ...task } = input;
          return createTask(context, {
            ...task,
            sourceNoteId: noteId,
            sourceNoteVersion: noteVersion,
          });
        }),
      ),
  },
  blocks: {
    list: p.handler(({ context }) =>
      runService("block.list", context, () => listBlocks(context)),
    ),
    add: p
      .input(operationSchema.extend({ userId: idSchema }).strict())
      .handler(({ context, input }) =>
        runService("block.add", context, () => addBlock(context, input)),
      ),
    remove: p
      .input(operationSchema.extend({ userId: idSchema }).strict())
      .handler(({ context, input }) =>
        runService("block.remove", context, () => removeBlock(context, input)),
      ),
  },
  reports: {
    create: p
      .input(
        operationSchema
          .extend({
            targetUserId: idSchema,
            messageId: idSchema.optional(),
            reason: z.enum(REPORT_REASONS),
            note: z.string().trim().max(1000).default(""),
            block: z.boolean().default(false),
          })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("report.create", context, () =>
          createReport(context, input),
        ),
      ),
  },
  account: {
    prepareDeletion: p.handler(({ context }) =>
      runService("account.prepareDeletion", context, () =>
        prepareDeletion(context),
      ),
    ),
    delete: p
      .input(accountDeletionInput)
      .handler(({ context, input }) =>
        runService("account.delete", context, () =>
          deleteAccount(context, input),
        ),
      ),
  },
  profile: {
    get: p.handler(({ context }) =>
      runService("profile.get", context, () => readProfile(context)),
    ),
    save: p
      .input(profileSaveSchema)
      .handler(({ context, input }) =>
        runService("profile.save", context, () => saveProfile(context, input)),
      ),
  },
  storage: {
    usage: p.handler(({ context }) =>
      runService("storage.usage", context, () => storageUsage(context)),
    ),
  },
  plan: {
    status: p.handler(({ context }) =>
      runService("plan.status", context, () =>
        planStatus(context, storageUsage),
      ),
    ),
    checkout: p.handler(({ context }) =>
      runService("plan.checkout", context, () => plusCheckout(context)),
    ),
    refresh: p.handler(({ context }) =>
      runService("plan.refresh", context, () => refreshPlan(context)),
    ),
    manage: p.handler(({ context }) =>
      runService("plan.manage", context, () => manageSubscription(context)),
    ),
  },
  snapshot: p
    .input(
      z
        .object({
          completedHistory: z.boolean().optional(),
          platform: layoutPlatformSchema.optional(),
          summaryCardsVersion: z.literal(2).optional(),
        })
        .optional(),
    )
    .handler(({ context, input }) =>
      runService("snapshot", context, () =>
        snapshot(
          context,
          input?.completedHistory,
          input?.platform,
          input?.summaryCardsVersion,
        ),
      ),
    ),
  recurringTasks: {
    delete: p
      .input(
        operationSchema.extend({
          id: idSchema,
          version: z.number().int().positive(),
        }),
      )
      .handler(({ context, input }) =>
        runService("recurring.delete", context, () =>
          deleteRecurringTask(context, input),
        ),
      ),
    list: p
      .input(
        z.object({
          projectId: idSchema.optional(),
          cursor: idSchema.optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("recurring.list", context, () =>
          listRecurringTasks(context, input),
        ),
      ),
    setActive: p
      .input(
        operationSchema.extend({
          id: idSchema,
          version: z.number().int().positive(),
          active: z.boolean(),
        }),
      )
      .handler(({ context, input }) =>
        runService("recurring.active", context, () =>
          setRecurringActive(context, input),
        ),
      ),
    update: p
      .input(
        operationSchema.extend({
          id: idSchema,
          version: z.number().int().positive(),
          ...recurringTaskEditSchema.shape,
        }),
      )
      .handler(({ context, input }) =>
        runService("recurring.update", context, () =>
          updateRecurringTask(context, input),
        ),
      ),
  },
  tasks: {
    forDay: p
      .input(
        z.object({
          date: dateOnlySchema,
          projectId: idSchema.optional(),
          mine: z.boolean().default(false),
          view: viewSchema.optional(),
          query: z.string().trim().max(200).optional(),
          at: z.iso.datetime({ offset: true }).optional(),
          completedTaskVisibility: completedTaskVisibilitySchema.optional(),
          cursor: z
            .object({
              updatedAt: z.iso.datetime({ offset: true }),
              id: idSchema,
            })
            .optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("task.forDay", context, () => tasksForDay(context, input)),
      ),
    setStatus: p
      .input(
        operationSchema.extend({
          id: idSchema,
          version: z.number().int().positive(),
          status: statusSchema,
        }),
      )
      .handler(({ context, input }) =>
        runService("task.status", context, () => setTaskStatus(context, input)),
      ),
    summaryDetails: p
      .input(
        z.object({
          projectId: idSchema.optional(),
          mine: z.boolean().default(false),
          card: z.enum(SUMMARY_CARD_COMPAT_IDS),
          at: z.iso.datetime({ offset: true }).optional(),
          cursor: z
            .object({
              updatedAt: z.iso.datetime({ offset: true }),
              id: idSchema,
            })
            .optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("task.summaryDetails", context, () =>
          taskSummaryDetails(context, input),
        ),
      ),
    summary: p
      .input(
        z.object({
          projectId: idSchema.optional(),
          mine: z.boolean().default(false),
          at: z.iso.datetime({ offset: true }).optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("task.summary", context, async () => {
          const summaries = await readTaskSummaries(
            context,
            input.at ? new Date(input.at) : new Date(),
            input.projectId,
          );
          return input.mine ? summaries.mine : summaries.all;
        }),
      ),
    history: p
      .input(
        z.object({
          projectId: idSchema.optional(),
          mine: z.boolean().default(false),
          query: z.string().trim().max(100).optional(),
          cursor: z
            .object({
              completedAt: z.iso.datetime({ offset: true }),
              id: idSchema,
            })
            .optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("task.history", context, () =>
          completedTaskHistory(context, input),
        ),
      ),
    get: p.input(z.object({ id: idSchema })).handler(({ context, input }) =>
      runService("task.get", context, async () => {
        const task = await taskForUser(context, input.id);
        const attachments = await rows<import("@taskroom/shared").Attachment>(
          context,
          `SELECT a.id,a.project_id AS projectId,a.name,a.mime,a.size,a.created_at AS createdAt,l.target_type AS targetType,l.target_id AS targetId FROM attachments a JOIN attachment_links l ON l.attachment_id=a.id WHERE a.project_id=? AND l.target_type='task' AND l.target_id=? AND a.ready=1 AND ${activeAttachmentLinkSql}`,
          task.projectId,
          task.id,
          attachmentCutoff(),
          attachmentCutoff(),
        );
        return { task, attachments };
      }),
    ),
    create: p
      .input(
        taskCreationSchema.safeExtend({
          projectId: idSchema,
          operationId: z.uuid(),
          sourceMessageId: idSchema.optional(),
          // The draft this task was finished from; it is removed with the creation.
          draftId: idSchema.optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("task.create", context, () => createTask(context, input)),
      ),
    update: p
      .input(
        taskFieldsSchema.safeExtend({
          id: idSchema,
          version: z.number().int().positive(),
          operationId: z.uuid(),
          // Moves the task when it differs from the task's project.
          projectId: idSchema.optional(),
        }),
      )
      .handler(({ context, input }) =>
        runService("task.update", context, () => updateTask(context, input)),
      ),
    delete: p
      .input(
        operationSchema.extend({
          id: idSchema,
          version: z.number().int().positive(),
        }),
      )
      .handler(({ context, input }) =>
        runService("task.delete", context, () => deleteTask(context, input)),
      ),
  },
  categories: {
    create: p
      .input(
        operationSchema
          .extend(categoryFieldsSchema.shape)
          .extend({ projectId: idSchema })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("category.create", context, () =>
          createCategory(context, input),
        ),
      ),
    update: p
      .input(
        operationSchema
          .extend(categoryFieldsSchema.shape)
          .extend({ id: idSchema, version: z.number().int().positive() })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("category.update", context, () =>
          updateCategory(context, input),
        ),
      ),
    delete: p
      .input(operationSchema.extend({ id: idSchema }).strict())
      .handler(({ context, input }) =>
        runService("category.delete", context, () =>
          deleteCategory(context, input),
        ),
      ),
    reorder: p
      .input(
        operationSchema
          .extend({
            projectId: idSchema,
            ids: z
              .array(idSchema)
              .min(1)
              .max(MAX_PROJECT_CATEGORIES)
              .refine(
                (ids) => new Set(ids).size === ids.length,
                "選択項目が重複しています",
              ),
          })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("category.reorder", context, () =>
          reorderCategories(context, input),
        ),
      ),
    copy: p
      .input(
        operationSchema
          .extend({ fromProjectId: idSchema, projectId: idSchema })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("category.copy", context, () =>
          copyCategories(context, input),
        ),
      ),
  },
  projects: {
    delete: p
      .input(operationSchema.extend({ id: idSchema }))
      .handler(({ context, input }) =>
        runService("project.delete", context, () =>
          deleteProject(context, input),
        ),
      ),
    leave: p
      .input(operationSchema.extend({ projectId: idSchema }))
      .handler(({ context, input }) =>
        runService("project.leave", context, () =>
          leaveProject(context, input),
        ),
      ),
    create: p
      .input(
        projectFields.extend({ workspaceId: idSchema, operationId: z.uuid() }),
      )
      .handler(({ context, input }) =>
        runService("project.create", context, () =>
          createProject(context, input),
        ),
      ),
    update: p
      .input(projectFields.extend({ id: idSchema, operationId: z.uuid() }))
      .handler(({ context, input }) =>
        runService("project.update", context, () =>
          updateProject(context, input),
        ),
      ),
    removeMember: p
      .input(operationSchema.extend({ projectId: idSchema, userId: idSchema }))
      .handler(({ context, input }) =>
        runService("member.remove", context, () =>
          removeMember(context, input),
        ),
      ),
    transferHost: p
      .input(operationSchema.extend({ projectId: idSchema, userId: idSchema }))
      .handler(({ context, input }) =>
        runService("project.transferHost", context, () =>
          transferHost(context, input),
        ),
      ),
  },
  invitations: {
    received: p
      .input(z.object({}))
      .handler(({ context }) =>
        runService("invitation.received", context, () =>
          receivedInvitations(context),
        ),
      ),
    acceptReceived: p
      .input(operationSchema.extend({ id: idSchema }).strict())
      .handler(({ context, input }) =>
        runService("invitation.accept", context, () =>
          acceptReceivedInvitation(context, input),
        ),
      ),
    resend: p
      .input(z.object({ id: idSchema }).strict())
      .handler(({ context, input }) =>
        runService("invitation.resend", context, () =>
          resendInvitation(context, input),
        ),
      ),
    create: p
      .input(
        operationSchema
          .extend({
            projectId: idSchema,
            email: z.email().max(254).optional(),
            friendId: idSchema.optional(),
          })
          .strict()
          .refine((input) => Boolean(input.email) !== Boolean(input.friendId), {
            message: "メールアドレスまたはともだちを1人選択してください",
          }),
      )
      .handler(({ context, input }) =>
        runService("invitation.create", context, () =>
          createInvitation(context, input),
        ),
      ),
    accept: p
      .input(operationSchema.extend({ token: z.string().min(40).max(160) }))
      .handler(({ context, input }) =>
        runService("invitation.accept", context, () =>
          acceptInvitation(context, input),
        ),
      ),
  },
  messages: {
    read: p
      .input(z.object({ projectId: idSchema, throughId: idSchema }))
      .handler(({ context, input }) =>
        runService("message.read", context, () => readChat(context, input)),
      ),
    recent: p
      .input(z.object({ projectId: idSchema }))
      .handler(({ context, input }) =>
        runService("message.recent", context, async () => {
          await member(context, input.projectId);
          const messages = await rows<
            Omit<import("@taskroom/shared").Message, "mentions"> & {
              mentions: string;
            }
          >(
            context,
            "SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.deleted_at AS deletedAt,m.mentions,t.id AS taskId,mp.sequence FROM messages m JOIN message_positions mp ON mp.message_id=m.id LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.project_id=? AND EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=m.project_id AND pm.user_id=?) ORDER BY mp.sequence DESC LIMIT 50",
            input.projectId,
            context.user.id,
          );
          return messages.reverse().map((message) => ({
            ...message,
            mentions: JSON.parse(message.mentions) as string[],
          }));
        }),
      ),
    search: p
      .input(
        z.object({
          projectId: idSchema,
          query: z.string().trim().min(2).max(100),
        }),
      )
      .handler(({ context, input }) =>
        runService("message.search", context, async () => {
          await member(context, input.projectId);
          const results = await rows<
            Omit<import("@taskroom/shared").Message, "mentions"> & {
              mentions: string;
            }
          >(
            context,
            "SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.deleted_at AS deletedAt,m.mentions,t.id AS taskId,mp.sequence FROM messages m JOIN message_positions mp ON mp.message_id=m.id LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.project_id=? AND EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=m.project_id AND pm.user_id=?) AND m.deleted_at IS NULL AND instr(lower(m.body),lower(?))>0 ORDER BY m.created_at DESC,m.id DESC LIMIT 51",
            input.projectId,
            context.user.id,
            input.query,
          );
          return {
            messages: results.slice(0, 50).map((message) => ({
              ...message,
              mentions: JSON.parse(message.mentions) as string[],
            })),
            truncated: results.length > 50,
          };
        }),
      ),
    get: p.input(z.object({ id: idSchema })).handler(({ context, input }) =>
      runService("message.get", context, async () => {
        const record = await sql(
          context,
          "SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.deleted_at AS deletedAt,m.mentions,t.id AS taskId,mp.sequence FROM messages m JOIN message_positions mp ON mp.message_id=m.id LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.id=? AND m.deleted_at IS NULL",
          input.id,
        ).first<
          Omit<import("@taskroom/shared").Message, "mentions"> & {
            mentions: string;
          }
        >();
        if (!record) throw new ORPCError("NOT_FOUND");
        await member(context, record.projectId);
        const attachments = await rows<import("@taskroom/shared").Attachment>(
          context,
          `SELECT a.id,a.project_id AS projectId,a.name,a.mime,a.size,a.created_at AS createdAt,l.target_type AS targetType,l.target_id AS targetId FROM attachments a JOIN attachment_links l ON l.attachment_id=a.id WHERE a.project_id=? AND l.target_type='message' AND l.target_id=? AND a.ready=1 AND ${activeAttachmentLinkSql}`,
          record.projectId,
          record.id,
          attachmentCutoff(),
          attachmentCutoff(),
        );
        return {
          message: {
            ...record,
            mentions: JSON.parse(record.mentions) as string[],
          },
          attachments,
        };
      }),
    ),
    create: p
      .input(
        operationSchema
          .extend({
            projectId: idSchema,
            body: z.string().trim().max(10000),
            mentions: z.array(idSchema).max(20).default([]),
            attachmentIds: z.array(idSchema).max(5).default([]),
            rootMessageId: idSchema.optional(),
          })
          .refine(
            (v) => v.body.length > 0 || v.attachmentIds.length > 0,
            "メッセージか添付を入力してください",
          ),
      )
      .handler(({ context, input }) =>
        runService("message.create", context, () =>
          createMessage(context, input),
        ),
      ),
    edit: p
      .input(
        operationSchema.extend({
          id: idSchema,
          body: z.string().trim().min(1).max(10000),
          version: z.number().int().positive(),
        }),
      )
      .handler(({ context, input }) =>
        runService("message.edit", context, () => editMessage(context, input)),
      ),
    delete: p
      .input(
        operationSchema
          .extend({ id: idSchema, version: z.number().int().positive() })
          .strict(),
      )
      .handler(({ context, input }) =>
        runService("message.delete", context, () =>
          deleteMessage(context, input),
        ),
      ),
    older: p
      .input(
        z
          .object({
            projectId: idSchema,
            before: z.iso.datetime().optional(),
            beforeId: idSchema.optional(),
          })
          .refine(
            (v) => Boolean(v.before) === Boolean(v.beforeId),
            "日時と投稿IDを両方指定してください",
          ),
      )
      .handler(({ context, input }) =>
        runService("message.older", context, async () => {
          await member(context, input.projectId);
          return rows<{
            id: string;
            projectId: string;
            authorId: string;
            body: string;
            version: number;
            createdAt: string;
            updatedAt: string;
            taskId: string | null;
            sequence: number;
            mentions: string;
          }>(
            context,
            `SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.deleted_at AS deletedAt,m.mentions,t.id AS taskId,mp.sequence FROM messages m JOIN message_positions mp ON mp.message_id=m.id LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.project_id=?${input.before ? " AND (m.created_at<? OR (m.created_at=? AND m.id<?))" : ""} ORDER BY m.created_at DESC,m.id DESC LIMIT 50`,
            input.projectId,
            ...(input.before
              ? [input.before, input.before, input.beforeId]
              : []),
          ).then((r) =>
            r.reverse().map((m) => ({
              ...m,
              mentions: JSON.parse(m.mentions) as string[],
            })),
          );
        }),
      ),
  },
  guide: {
    dismiss: p
      .input(
        z.object({ guide: guideNameSchema, platform: layoutPlatformSchema }),
      )
      .handler(({ context, input }) =>
        runService("guide.dismiss", context, () =>
          dismissGuide(context, input),
        ),
      ),
  },
  layout: {
    save: p
      .input(
        operationSchema.extend({
          workspaceId: idSchema,
          layout: layoutSaveSchema,
          platform: layoutPlatformSchema.optional(),
          summaryCardsVersion: z.literal(2).optional(),
          version: z.number().int().nonnegative(),
        }),
      )
      .handler(({ context, input }) =>
        runService("layout.save", context, () => saveLayout(context, input)),
      ),
  },
  notifications: {
    completionProject: p
      .input(z.object({ projectId: idSchema }))
      .handler(({ context, input }) =>
        runService("notification.completionProject.read", context, () =>
          readCompletionPreference(context, input),
        ),
      ),
    completionTask: p
      .input(z.object({ taskId: idSchema }))
      .handler(({ context, input }) =>
        runService("notification.completionTask.read", context, () =>
          readCompletionPreference(context, input),
        ),
      ),
    saveCompletionProject: p
      .input(
        operationSchema.extend({
          projectId: idSchema,
          enabled: z.boolean(),
          version: z.number().int().nonnegative(),
        }),
      )
      .handler(({ context, input }) =>
        runService("notification.completionProject.save", context, () =>
          saveCompletionPreference(context, input),
        ),
      ),
    saveCompletionTask: p
      .input(
        operationSchema.extend({
          taskId: idSchema,
          enabled: z.boolean(),
          version: z.number().int().nonnegative(),
        }),
      )
      .handler(({ context, input }) =>
        runService("notification.completionTask.save", context, () =>
          saveCompletionPreference(context, input),
        ),
      ),
    get: p.input(z.object({ id: idSchema })).handler(({ context, input }) =>
      runService("notification.get", context, async () => {
        const notification = await sql(
          context,
          "SELECT n.id,n.project_id AS projectId,n.kind,n.task_id AS taskId,n.message_id AS messageId,n.title,n.read_at AS readAt,n.created_at AS createdAt FROM notifications n JOIN project_members m ON m.project_id=n.project_id AND m.user_id=n.user_id WHERE n.id=? AND n.user_id=?",
          input.id,
          context.user.id,
        ).first<Notification>();
        if (!notification) throw new ORPCError("NOT_FOUND");
        return { notification };
      }),
    ),
    read: p
      .input(z.object({ id: idSchema.optional() }))
      .handler(({ context, input }) =>
        runService("notification.read", context, async () => {
          await sql(
            context,
            `UPDATE notifications SET read_at=? WHERE user_id=?${input.id ? " AND id=?" : ""}`,
            new Date().toISOString(),
            context.user.id,
            ...(input.id ? [input.id] : []),
          ).run();
          notify(context, `user:${context.user.id}`);
          return { success: true };
        }),
      ),
  },
  push: {
    register: p
      .input(pushRegistrationSchema)
      .handler(({ context, input }) =>
        runService("push.register", context, () =>
          registerPush(context, input),
        ),
      ),
    unregister: p
      .input(z.object({ installationId: z.uuid() }))
      .handler(({ context, input }) =>
        runService("push.unregister", context, () =>
          unregisterPush(context, input.installationId),
        ),
      ),
  },
  widgets: {
    read: p.handler(({ context }) =>
      runService("widgets.read", context, () => readWidgets(context)),
    ),
    configure: p
      .input(widgetSlotSchema)
      .handler(({ context, input }) =>
        runService("widgets.configure", context, () =>
          saveWidgetSlot(context, input),
        ),
      ),
    issueKey: p
      .input(widgetKeyRequestSchema)
      .handler(({ context, input }) =>
        runService("widgets.issueKey", context, () =>
          issueWidgetKey(context, input),
        ),
      ),
  },
};
export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<AppRouter>;
