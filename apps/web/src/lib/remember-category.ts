import type { QueryClient } from "@tanstack/react-query";
import {
  type Snapshot,
  type TaskCategory,
  withCategory,
} from "@taskroom/shared";

/** Shows a saved category everywhere at once, before the next refresh brings it. */
export function rememberCategory(client: QueryClient, saved: TaskCategory) {
  client.setQueryData<Snapshot | null>(
    ["workspace"],
    (snapshot) =>
      snapshot && {
        ...snapshot,
        categories: withCategory(snapshot.categories, saved),
      },
  );
}
