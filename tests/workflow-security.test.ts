import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflowDir = ".github/workflows";
const secretBearingWorkflows = readdirSync(workflowDir)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({
    name,
    source: readFileSync(`${workflowDir}/${name}`, "utf8"),
  }))
  .filter(({ source }) => /\$\{\{\s*secrets\./.test(source));

it("finds the secret-bearing workflows", () => {
  expect(secretBearingWorkflows.map(({ name }) => name)).toEqual(
    expect.arrayContaining(["claude-review.yml", "deploy.yml"]),
  );
});

it.each(secretBearingWorkflows)(
  "pins action references and drops checkout credentials in $name",
  ({ source }) => {
    const refs = [...source.matchAll(/^\s+(?:-\s+)?uses:\s+[^\s@]+@(\S+)/gm)];
    expect(refs.length).toBeGreaterThan(0);
    for (const [, ref] of refs) expect(ref).toMatch(/^[0-9a-f]{40}$/);
    const checkouts = source.match(/uses:\s+actions\/checkout@/g) ?? [];
    const dropped = source.match(/persist-credentials:\s+false/g) ?? [];
    expect(dropped.length).toBe(checkouts.length);
  },
);
