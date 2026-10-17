import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  analysisProblem,
  runReview,
  selectTargets,
  validateResults,
} from "../.deepsec/scripts/review";

const reviewed = {
  filePath: "sample.ts",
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

it.each([
  { analysisHistory: [] },
  {
    analysisHistory: [
      { ...reviewed.analysisHistory[0], runId: "older-review" },
    ],
  },
])(
  "rejects a mixed run when a failed target has no new history: %j",
  ({ analysisHistory }) => {
    const directory = mkdtempSync(join(tmpdir(), "deepsec-review-test-"));
    try {
      writeFileSync(join(directory, "sample.json"), JSON.stringify(reviewed));
      const failed = join(directory, "failed.json");
      writeFileSync(
        failed,
        JSON.stringify({
          filePath: "failed.ts",
          status: "error",
          analysisHistory,
        }),
      );
      expect(
        validateResults(
          directory,
          new Set(["synthetic-review"]),
          false,
          new Set(["sample.ts", "failed.ts"]),
        ),
      ).toEqual({ checked: 2, incomplete: 1 });
      expect(JSON.parse(readFileSync(failed, "utf8")).status).toBe("error");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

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

it("rejects stale successes and missing records in the fixed target scope", () => {
  const directory = mkdtempSync(join(tmpdir(), "deepsec-review-test-"));
  try {
    writeFileSync(join(directory, "sample.json"), JSON.stringify(reviewed));
    expect(
      validateResults(
        directory,
        new Set(["new-review"]),
        false,
        new Set(["sample.ts", "missing.ts"]),
      ),
    ).toEqual({ checked: 2, incomplete: 2 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("fixes at most five pending/error targets without including completed or active work", () => {
  const directory = mkdtempSync(join(tmpdir(), "deepsec-review-test-"));
  try {
    for (let index = 0; index < 8; index++)
      writeFileSync(
        join(directory, `${index}.json`),
        JSON.stringify({
          filePath: index ? `other/${index}.ts` : "server/main.ts",
          status:
            index === 7
              ? "processing"
              : index === 6
                ? "analyzed"
                : index === 5
                  ? "error"
                  : "pending",
          candidates: Array.from({ length: index }),
        }),
      );
    expect(selectTargets(directory, ["server/"])).toEqual([
      "server/main.ts",
      "other/5.ts",
      "other/4.ts",
      "other/3.ts",
      "other/2.ts",
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("returns failure for a zero-exit CLI with one successful and one early-failed target", () => {
  const workspace = mkdtempSync(join(tmpdir(), "deepsec-review-process-test-"));
  const data = join(workspace, "data/taskroom");
  const cli = join(workspace, "node_modules/deepsec/dist");
  try {
    for (const directory of [join(data, "files"), join(data, "runs"), cli])
      mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(data, "config.json"),
      JSON.stringify({ priorityPaths: [] }),
    );
    writeFileSync(
      join(data, "files/success.json"),
      JSON.stringify({
        filePath: "success.ts",
        status: "pending",
        analysisHistory: [],
      }),
    );
    writeFileSync(
      join(data, "files/failure.json"),
      JSON.stringify({
        ...reviewed,
        filePath: "failure.ts",
        status: "pending",
      }),
    );
    writeFileSync(
      join(cli, "cli.mjs"),
      `
      import { readFileSync, writeFileSync } from "node:fs";
      const targetPath = process.argv[process.argv.indexOf("--manifest") + 1];
      const targets = JSON.parse(readFileSync(targetPath, "utf8"));
      if (targets.length !== 2 || !targets.includes("failure.ts") || !targets.includes("success.ts")) process.exit(2);
      const base = "data/taskroom/";
      const success = JSON.parse(readFileSync(base + "files/success.json", "utf8"));
      success.status = "analyzed";
      success.analysisHistory = [{ runId: "new-run", usage: { outputTokens: 10 }, refusal: { refused: false, skipped: [] } }];
      writeFileSync(base + "files/success.json", JSON.stringify(success));
      const failure = JSON.parse(readFileSync(base + "files/failure.json", "utf8"));
      failure.status = "error";
      writeFileSync(base + "files/failure.json", JSON.stringify(failure));
      writeFileSync(base + "runs/new-run.json", JSON.stringify({ runId: "new-run", phase: "done", stats: { filesProcessed: 1 } }));
    `,
    );
    expect(runReview(workspace)).toBe(1);
    const failed = JSON.parse(
      readFileSync(join(data, "files/failure.json"), "utf8"),
    );
    expect(failed.status).toBe("error");
    expect(failed.analysisHistory).toEqual(reviewed.analysisHistory);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
