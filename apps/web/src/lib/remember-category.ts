import type { QueryClient } from "@tanstack/react-query";
import type { Snapshot, TaskCategory } from "@taskroom/shared";

/** Shows a saved category everywhere at once, before the next refresh brings it. */
export function rememberCategory(client: QueryClient, saved: TaskCategory) {
  client.setQueryData<Snapshot | null>(["workspace"], (snapshot) => {
    if (!snapshot) return snapshot;
    const categories = snapshot.categories ?? [];
    return {
      ...snapshot,
      categories: categories.some(({ id }) => id === saved.id)
        ? categories.map((category) =>
            category.id === saved.id
              ? { ...saved, position: category.position }
              : category,
          )
        : [...categories, saved],
    };
  });
}
