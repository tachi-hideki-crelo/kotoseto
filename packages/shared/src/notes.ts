import { z } from "zod";

export const NOTE_PAGE_SIZE = 50;
export const noteFieldsSchema = z
  .object({
    // タイトルは空でもよい（タスクに変換するときだけ必要）。
    title: z.string().trim().max(200),
    body: z.string().max(10000, "メモは10,000文字までです").default(""),
  })
  // 内容のないメモは作れない：タイトルか本文のどちらかは必要。
  .refine((note) => note.title !== "" || note.body.trim() !== "", {
    message: "タイトルか本文を入力してください",
  });
export const UNTITLED_NOTE = "無題のメモ";
export type NoteFields = z.infer<typeof noteFieldsSchema>;
export interface NoteSummary {
  id: string;
  title: string;
  preview: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface Note extends Omit<NoteSummary, "preview"> {
  body: string;
  taskId: string | null;
}
export const NOTE_EXPORT_FORMATS = {
  txt: { label: "テキスト (.txt)", mime: "text/plain;charset=utf-8" },
  md: { label: "Markdown (.md)", mime: "text/markdown;charset=utf-8" },
  html: { label: "HTML (.html)", mime: "text/html;charset=utf-8" },
  json: { label: "JSON (.json)", mime: "application/json;charset=utf-8" },
} as const;
export type NoteExportFormat = keyof typeof NOTE_EXPORT_FORMATS;
export function noteExport(
  note: Pick<Note, "title" | "body" | "createdAt" | "updatedAt">,
  format: NoteExportFormat,
) {
  const escaped = (value: string) =>
    value.replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char] ?? char,
    );
  const contents =
    format === "json"
      ? JSON.stringify(
          {
            title: note.title,
            body: note.body,
            createdAt: note.createdAt,
            updatedAt: note.updatedAt,
          },
          null,
          2,
        )
      : format === "html"
        ? `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escaped(note.title)}</title><style>body{max-width:800px;margin:48px auto;padding:0 24px;font:16px/1.8 system-ui,sans-serif;color:#222}h1{font-size:28px;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}</style></head><body><h1>${escaped(note.title)}</h1><pre>${escaped(note.body)}</pre></body></html>`
        : `${format === "md" ? "# " : ""}${note.title}\n\n${note.body}\n`;
  // User text is never used as a path. Preserve a readable, bounded filename.
  const sanitized = note.title
    .split("")
    .map((char) =>
      char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? "_" : char,
    )
    .join("")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/^\.+|[. ]+$/g, "")
    .trim();
  const name =
    Array.from(sanitized).reduce(
      (name, char) => (name.length + char.length <= 64 ? name + char : name),
      "",
    ) || "メモ";
  return {
    name: `${name}.${format}`,
    mime: NOTE_EXPORT_FORMATS[format].mime,
    contents,
  };
}
