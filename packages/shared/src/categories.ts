import { z } from "zod";

// What people sort a project's tasks by. Everyone in the project shares them.
export interface TaskCategory {
  id: string;
  projectId: string;
  name: string;
  emoji: string;
  color: string;
  position: number;
  version: number;
}
export const MAX_TASK_CATEGORIES = 3;
export const MAX_PROJECT_CATEGORIES = 30;
// In a filter's category IDs: tasks without a category.
export const NO_CATEGORY = "none";

// What takes no ink: format characters, those a font leaves out, and the blank
// braille pattern.
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** Equal for two names that read the same: width, case, runs of spaces and invisible characters do not count. */
export function categoryNameKey(name: string): string {
  return name
    .normalize("NFKC")
    .replace(UNSEEN, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
export const categoryNameSchema = z
  .string()
  .trim()
  .min(1, "カテゴリの名前を入力してください")
  // Characters as the database counts them: 𠮷 is one, not two.
  .refine((name) => [...name].length <= 20, "カテゴリの名前は20文字までです")
  // No line breaks, control characters or marks that turn the text around.
  .regex(
    /^[^\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]*$/u,
    "カテゴリの名前に使えない文字が入っています",
  )
  .refine(
    (name) => /[^\p{C}\p{Z}\p{M}]/u.test(categoryNameKey(name)),
    "カテゴリの名前を入力してください",
  );

/**
 * What a filter's category IDs select, or null for no filtering. Categories of
 * the same name count as one, in whichever project they are. IDs that are not
 * in `categories` (deleted, or of a project the person has left) are ignored.
 */
export function categoryFilter(
  selected: readonly string[],
  categories: readonly TaskCategory[],
): { none: boolean; ids: ReadonlySet<string> } | null {
  const none = selected.includes(NO_CATEGORY);
  const chosen = new Set(selected);
  const names = new Set(
    categories
      .filter((category) => chosen.has(category.id))
      .map((category) => categoryNameKey(category.name)),
  );
  if (!none && !names.size) return null;
  return {
    none,
    ids: new Set(
      categories
        .filter((category) => names.has(categoryNameKey(category.name)))
        .map((category) => category.id),
    ),
  };
}
