import { expect, it } from "vitest";
import {
  editorProjectId,
  projectChoices,
} from "../apps/native/src/lib/task-project";
import { taskDraftFromSource } from "../apps/native/src/lib/task-source";

const projects = [{ id: "a" }, { id: "b" }, { id: "c" }];

it("starts on the first project when the all-projects view creates a task, but keeps the user's pick", () => {
  const base = { waitingForSource: false, editing: false, choices: projects };
  expect(editorProjectId(base)).toBe("a");
  expect(editorProjectId({ ...base, chosenProjectId: "c" })).toBe("c");
});

it("keeps an existing task's or chat post's project fixed and waits for the post to load", () => {
  const base = { waitingForSource: false, editing: false, choices: projects };
  expect(
    editorProjectId({ ...base, taskProjectId: "b", chosenProjectId: "c" }),
  ).toBe("b");
  expect(
    editorProjectId({ ...base, sourceProjectId: "b", chosenProjectId: "c" }),
  ).toBe("b");
  expect(editorProjectId({ ...base, waitingForSource: true })).toBeUndefined();
  expect(editorProjectId({ ...base, editing: true })).toBeUndefined();
});

it("offers only a multi-project view's projects, falling back to all when none match", () => {
  expect(projectChoices(projects, undefined)).toEqual(projects);
  expect(projectChoices(projects, "a,c")).toEqual([{ id: "a" }, { id: "c" }]);
  expect(projectChoices(projects, "gone")).toEqual(projects);
  expect(
    editorProjectId({
      waitingForSource: false,
      editing: false,
      choices: projectChoices(projects, "b,c"),
    }),
  ).toBe("b");
});

it("turns a chat post into an empty title and the whole post as the description", () => {
  expect(taskDraftFromSource({ body: "最初の行\n二行目" })).toEqual({
    title: "",
    description: "最初の行\n二行目",
  });
  expect(taskDraftFromSource(undefined)).toEqual({
    title: "",
    description: "",
  });
});
