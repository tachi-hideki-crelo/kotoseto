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
  return (
    name
      .normalize("NFKC")
      .replace(UNSEEN, "")
      // Again: an invisible character can keep カ and its ゛ from joining.
      .normalize("NFKC")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
  );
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

/** The categories with these IDs, in the order of `categories` (Snapshot.categories). Deleted ones are left out. */
export function categoriesOf(
  ids: readonly string[] | undefined,
  categories: readonly TaskCategory[] | undefined,
): TaskCategory[] {
  if (!ids?.length) return [];
  return (categories ?? []).filter((category) => ids.includes(category.id));
}

// The category of `own` a pick stands for: itself, or the one of its name.
function sameCategory(
  picked: TaskCategory,
  own: readonly TaskCategory[],
): TaskCategory | undefined {
  return (
    own.find((category) => category.id === picked.id) ??
    own.find(
      (category) =>
        categoryNameKey(category.name) === categoryNameKey(picked.name),
    )
  );
}

/**
 * What a task has of the picked categories when it is in `projectId`: `ids` to
 * save, the picks `missing` there, and the categories there that found no
 * place (`over`): the ones picked in this project come first, then those of
 * the same name as a pick made in another. A form keeps the picks, so that
 * going back to the first project brings them back. IDs not in `categories`
 * stay: they may be newer than the list, and the server drops those that are
 * gone.
 */
export function categoriesInProject(
  picked: readonly string[],
  categories: readonly TaskCategory[],
  projectId: string,
): { ids: string[]; missing: TaskCategory[]; over: TaskCategory[] } {
  const own = categories.filter((category) => category.projectId === projectId);
  const unknown: string[] = [];
  const missing: TaskCategory[] = [];
  const here = new Set<TaskCategory>();
  const byName = new Set<TaskCategory>();
  for (const id of picked) {
    const category = categories.find((item) => item.id === id);
    const match = category && sameCategory(category, own);
    if (!category) unknown.push(id);
    else if (!match) missing.push(category);
    else (match.id === id ? here : byName).add(match);
  }
  const found = [...new Set([...here, ...byName])];
  return {
    ids: [
      ...found.slice(0, MAX_TASK_CATEGORIES).map(({ id }) => id),
      ...unknown,
    ].slice(0, MAX_TASK_CATEGORIES),
    missing,
    over: found.slice(MAX_TASK_CATEGORIES),
  };
}

/** The picks after choosing a category of `projectId`, or taking it out again. A fourth is not added. */
export function togglePickedCategory(
  picked: readonly string[],
  id: string,
  categories: readonly TaskCategory[],
  projectId: string,
): string[] {
  const own = categories.filter((category) => category.projectId === projectId);
  const standsFor = (pick: string) => {
    const category = categories.find((item) => item.id === pick);
    return category && sameCategory(category, own)?.id;
  };
  const { ids, over } = categoriesInProject(picked, categories, projectId);
  if (ids.includes(id)) {
    // Nor does one that had no place slip into the one set free. Its pick goes
    // for good: what was last seen as chosen holds in every project.
    const out = new Set([id, ...over.map((category) => category.id)]);
    return picked.filter((pick) => !out.has(standsFor(pick) ?? ""));
  }
  const known = ids.filter((item) => own.some(({ id }) => id === item));
  if (known.length >= MAX_TASK_CATEGORIES) return [...picked];
  // IDs that are not in the list give way only as far as needed: they come
  // last in categoriesInProject.
  return [...picked, id];
}
