import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { analysisProblem, validateResults } from "../.deepsec/scripts/review";

const reviewed = {
  status: "analyzed",
  analysisHistory: [
    {
      runId: "synthetic-review",
      findingCount: 0,
      usage: { outputTokens: 500 },
      refusal: { refused: false, skipped: [] },
    },
  ],
};

it("rejects an apparently clean result when source reads were skipped", () => {
  expect(
    analysisProblem({
      ...reviewed,
      analysisHistory: [
        {
          ...reviewed.analysisHistory[0],
          refusal: {
            refused: false,
            skipped: [{ filePath: "sample.ts", reason: "sandbox unavailable" }],
          },
        },
      ],
    }),
  ).toBe("source-skipped");
});

it("rejects missing output, refusals and missing completion evidence", () => {
  const latest = reviewed.analysisHistory[0];
  expect(
    analysisProblem({
      ...reviewed,
      analysisHistory: [{ ...latest, usage: { outputTokens: 0 } }],
    }),
  ).toBe("no-output");
  expect(
    analysisProblem({
      ...reviewed,
      analysisHistory: [{ ...latest, refusal: { refused: true, skipped: [] } }],
    }),
  ).toBe("refused");
  expect(
    analysisProblem({
      ...reviewed,
      analysisHistory: [{ ...latest, refusal: undefined }],
    }),
  ).toBe("missing-completion-check");
});

it("accepts completed source review evidence and rejects unprocessed records", () => {
  expect(analysisProblem(reviewed)).toBeNull();
  expect(analysisProblem({ ...reviewed, status: "pending" })).toBe(
    "not-analyzed",
  );
  expect(analysisProblem({ ...reviewed, analysisHistory: [] })).toBe(
    "no-history",
  );
});

it("does not validate pending files or empty runs as completed source reviews", () => {
  const directory = mkdtempSync(join(tmpdir(), "deepsec-review-test-"));
  try {
    expect(validateResults(directory)).toEqual({ checked: 0, incomplete: 0 });
    const path = join(directory, "sample.json");
    writeFileSync(
      path,
      JSON.stringify({ status: "pending", analysisHistory: [] }),
    );
    expect(validateResults(directory)).toEqual({ checked: 1, incomplete: 1 });
    expect(JSON.parse(readFileSync(path, "utf8")).status).toBe("error");
    writeFileSync(path, JSON.stringify(reviewed));
    expect(validateResults(directory, new Set(["different-run"]))).toEqual({
      checked: 0,
      incomplete: 0,
    });
    expect(validateResults(directory, new Set(["synthetic-review"]))).toEqual({
      checked: 1,
      incomplete: 0,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
