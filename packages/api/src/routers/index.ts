import { ORPCError, type RouterClient } from "@orpc/server";
import {
  idSchema,
  layoutSchema,
  operationSchema,
  taskFieldsSchema,
} from "@taskroom/shared";
import { z } from "zod";
import { protectedProcedure as p, runService } from "../index";
import {
  acceptInvitation,
  createInvitation,
  createProject,
  removeMember,
  saveLayout,
  updateProject,
} from "../projects";
import {
  activeAttachmentLinkSql,
  attachmentCutoff,
  createMessage,
  createTask,
  deleteTask,
  editMessage,
  member,
  notify,
  rows,
  snapshot,
  sql,
  updateTask,
} from "../services";

const projectFields = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().max(500).default(""),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export const appRouter = {
  snapshot: p.handler(({ context }) =>
    runService("snapshot", context, () => snapshot(context)),
  ),
  tasks: {
    create: p
      .input(
        taskFieldsSchema.safeExtend({
          projectId: idSchema,
          operationId: z.uuid(),
          sourceMessageId: idSchema.optional(),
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
  projects: {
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
  },
  invitations: {
    create: p
      .input(
        operationSchema.extend({
          projectId: idSchema,
          email: z.email().max(254),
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
    get: p.input(z.object({ id: idSchema })).handler(({ context, input }) =>
      runService("message.get", context, async () => {
        const record = await sql(
          context,
          "SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.mentions,t.id AS taskId FROM messages m LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.id=?",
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
            mentions: string;
          }>(
            context,
            `SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.mentions,t.id AS taskId FROM messages m LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.project_id=?${input.before ? " AND (m.created_at<? OR (m.created_at=? AND m.id<?))" : ""} ORDER BY m.created_at DESC,m.id DESC LIMIT 50`,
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
  layout: {
    save: p
      .input(
        operationSchema.extend({
          workspaceId: idSchema,
          layout: layoutSchema,
          version: z.number().int().nonnegative(),
        }),
      )
      .handler(({ context, input }) =>
        runService("layout.save", context, () => saveLayout(context, input)),
      ),
  },
  notifications: {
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
};
export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<AppRouter>;
