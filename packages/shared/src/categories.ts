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
export const NO_CATEGORY_LABEL = "カテゴリなし";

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

/** Names what opens a task, for where the name replaces what is shown there. */
export function openTaskLabel(
  task: { title: string; categoryIds?: readonly string[] },
  categories: readonly TaskCategory[] | undefined,
): string {
  const names = categoriesOf(task.categoryIds, categories)
    .map(({ name }) => name)
    .join("、");
  return `${task.title}の詳細を開く${names ? `（カテゴリ：${names}）` : ""}`;
}

/** The list with a category just saved, until the next snapshot brings it. A change does not move it. */
export function withCategory(
  categories: readonly TaskCategory[] | undefined,
  saved: TaskCategory,
): TaskCategory[] {
  const list = categories ?? [];
  return list.some(({ id }) => id === saved.id)
    ? list.map((category) =>
        category.id === saved.id
          ? { ...saved, position: category.position }
          : category,
      )
    : [...list, saved];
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

/** Equal for the same picks, in whichever order: to tell whether a form changed. */
export const pickedKey = (picked: readonly string[] = []) =>
  [...picked].sort().join();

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

/** One line to choose in a filter: the categories of one name, in whichever project. */
export interface CategoryChoice
  extends Pick<TaskCategory, "name" | "emoji" | "color"> {
  // The first of `ids`, which stands for the choice.
  value: string;
  ids: string[];
  // Whether the projects looked at have it. Others are offered only while
  // they are selected, to be taken out.
  here: boolean;
}
export const MAX_FILTER_CATEGORIES = 200;

/** What to choose from in a filter on `projectIds` (none: every project). `projects` gives the order, and the first of a name its look. */
export function categoryChoices(
  selected: readonly string[],
  projectIds: readonly string[],
  projects: readonly { id: string }[],
  categories: readonly TaskCategory[],
): CategoryChoice[] {
  const choices = new Map<string, CategoryChoice>();
  for (const project of projects)
    for (const category of categories) {
      if (category.projectId !== project.id) continue;
      const here = !projectIds.length || projectIds.includes(project.id);
      const key = categoryNameKey(category.name);
      const choice = choices.get(key);
      if (choice) {
        choice.ids.push(category.id);
        choice.here ||= here;
      } else
        choices.set(key, {
          value: category.id,
          ids: [category.id],
          name: category.name,
          emoji: category.emoji,
          color: category.color,
          here,
        });
    }
  return [...choices.values()].filter(
    ({ ids, here }) => here || ids.some((id) => selected.includes(id)),
  );
}

/**
 * The category IDs to save for the chosen values. All of a name, so that
 * deleting one of them does not end the filter. Of `saved`, those that are not
 * in `categories` stay beside a choice: they may be newer than the list. Up to
 * MAX_FILTER_CATEGORIES values are all kept; further IDs of their names only
 * as far as there is room.
 */
export function chosenCategoryIds(
  values: readonly string[],
  choices: readonly CategoryChoice[],
  saved: readonly string[] = [],
  categories: readonly TaskCategory[] = [],
): string[] {
  if (!values.length) return [];
  const chosen = choices.filter(({ value }) => values.includes(value));
  return [
    ...(values.includes(NO_CATEGORY) ? [NO_CATEGORY] : []),
    // One of each name first: that is enough to select by it.
    ...chosen.map(({ value }) => value),
    ...chosen.flatMap(({ ids }) => ids.slice(1)),
    ...saved.filter(
      (id) =>
        id !== NO_CATEGORY &&
        !categories.some((category) => category.id === id),
    ),
  ].slice(0, MAX_FILTER_CATEGORIES);
}

/** The names a filter selects by, or none without a filter. */
export function categoryFilterNames(
  selected: readonly string[],
  categories: readonly TaskCategory[],
): string[] {
  if (!selected.length) return [];
  const names = new Map<string, string>();
  for (const { id, name } of categories) {
    const key = categoryNameKey(name);
    if (selected.includes(id) && !names.has(key)) names.set(key, name);
  }
  return [
    ...names.values(),
    ...(selected.includes(NO_CATEGORY) ? [NO_CATEGORY_LABEL] : []),
  ];
}

/**
 * What a task added from a filtered view starts with. When the filter comes to
 * a single category in the view's projects, the task has it. Its project is
 * the view's only one, or else the first of `projects` as in any new task;
 * only when that one lacks the category, the view's first that has it.
 */
export function taskStartFromFilter(
  selected: readonly string[],
  projectIds: readonly string[],
  projects: readonly { id: string }[],
  categories: readonly TaskCategory[],
): { projectId?: string; categoryIds: string[] } {
  const filter = categoryFilter(selected, categories);
  const found = projects
    .filter(({ id }) => !projectIds.length || projectIds.includes(id))
    .flatMap((project) =>
      categories.filter(
        ({ id, projectId }) => projectId === project.id && filter?.ids.has(id),
      ),
    );
  const names = new Set(found.map(({ name }) => categoryNameKey(name)));
  const usual =
    projectIds.length === 1
      ? undefined
      : categories.find(
          ({ name, projectId }) =>
            projectId === projects[0]?.id && names.has(categoryNameKey(name)),
        );
  const category =
    names.size === 1 && !filter?.none ? (usual ?? found[0]) : undefined;
  return {
    projectId:
      category?.projectId ??
      (projectIds.length === 1 ? projectIds[0] : undefined),
    categoryIds: category ? [category.id] : [],
  };
}
