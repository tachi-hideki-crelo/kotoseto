import type { Project } from "@taskroom/shared";

// Projects the task editor offers when creating a task. A view that spans
// several projects passes their ids so unrelated projects are not offered.
export function projectChoices<T extends Pick<Project, "id">>(
  projects: T[],
  allowedIds: string | undefined,
): T[] {
  const allowed = new Set(allowedIds?.split(",").filter(Boolean));
  const choices = allowed.size
    ? projects.filter((project) => allowed.has(project.id))
    : projects;
  return choices.length ? choices : projects;
}

// An existing task or a chat post fixes the project. Otherwise the user's pick,
// then the route's project, then the first available project apply.
export function editorProjectId({
  taskProjectId,
  sourceProjectId,
  chosenProjectId,
  waitingForSource,
  editing,
  choices,
}: {
  taskProjectId?: string;
  sourceProjectId?: string;
  chosenProjectId?: string;
  waitingForSource: boolean;
  editing: boolean;
  choices: Pick<Project, "id">[];
}): string | undefined {
  return (
    taskProjectId ??
    sourceProjectId ??
    chosenProjectId ??
    (editing || waitingForSource ? undefined : choices[0]?.id)
  );
}
