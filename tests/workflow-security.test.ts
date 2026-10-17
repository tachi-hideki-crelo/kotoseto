import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("pins secret-bearing action references and the Pullfrog CLI source", () => {
  const workflow = readFileSync(".github/workflows/pullfrog.yml", "utf8");
  const refs = [...workflow.matchAll(/^\s+uses:\s+[^\s@]+@(\S+)/gm)];
  expect(refs.length).toBeGreaterThan(0);
  for (const [, ref] of refs) expect(ref).toMatch(/^[0-9a-f]{40}$/);
  expect(workflow).toContain('PULLFROG_FORCE_LOCAL_CLI: "1"');
  expect(workflow).toContain("persist-credentials: false");
});
