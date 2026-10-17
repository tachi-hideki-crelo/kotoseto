import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

export function analysisProblem(value: unknown): string | null {
  const record = object(value);
  if (record?.status !== "analyzed") return "not-analyzed";
  const history = record.analysisHistory;
  if (!Array.isArray(history) || !history.length) return "no-history";
  const latest = object(history.at(-1));
  const refusal = object(latest?.refusal);
  if (refusal?.refused === true) return "refused";
  if (Array.isArray(refusal?.skipped) && refusal.skipped.length)
    return "source-skipped";
  const tokens = object(latest?.usage)?.outputTokens;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0)
    return "no-output";
  if (refusal?.refused !== false || !Array.isArray(refusal.skipped))
    return "missing-completion-check";
  return null;
}

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return files(path);
    return entry.isFile() && entry.name.endsWith(".json") ? [path] : [];
  });
}

export function validateResults(
  directory: string,
  runIds?: Set<string>,
  completedOnly = false,
  expectedFiles?: Set<string>,
): { checked: number; incomplete: number } {
  let checked = 0;
  let incomplete = 0;
  const remaining = new Set(expectedFiles);
  for (const path of files(directory)) {
    const record = object(JSON.parse(readFileSync(path, "utf8")));
    if (!record) throw new Error("Invalid DeepSec file record");
    const history = record.analysisHistory;
    const latest = Array.isArray(history) ? object(history.at(-1)) : null;
    const filePath = String(record.filePath);
    if (expectedFiles && !expectedFiles.has(filePath)) continue;
    const currentRun = !runIds || runIds.has(String(latest?.runId));
    if (!expectedFiles && !currentRun) continue;
    if (completedOnly && !["analyzed", "error"].includes(String(record.status)))
      continue;
    checked++;
    remaining.delete(filePath);
    if (currentRun && !analysisProblem(record)) continue;
    incomplete++;
    // Preserve findings/history and only correct the tool's false completion state.
    record.status = "error";
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  }
  // Deleted or missing result records cannot count as completed targets.
  checked += remaining.size;
  incomplete += remaining.size;
  return { checked, incomplete };
}

export function selectTargets(directory: string, priorityPaths: string[]) {
  const records = files(directory).map((path) => {
    const record = object(JSON.parse(readFileSync(path, "utf8")));
    if (
      typeof record?.filePath !== "string" ||
      isAbsolute(record.filePath) ||
      record.filePath.includes("\\") ||
      record.filePath.split("/").some((part) => ["", ".", ".."].includes(part))
    )
      throw new Error("Invalid DeepSec target path");
    return record as Record<string, unknown> & { filePath: string };
  });
  const priority = (path: string) => {
    const index = priorityPaths.findIndex((prefix) => path.startsWith(prefix));
    return index < 0 ? priorityPaths.length : index;
  };
  return records
    .filter((record) => ["pending", "error"].includes(String(record.status)))
    .sort(
      (a, b) =>
        priority(a.filePath) - priority(b.filePath) ||
        (Array.isArray(b.candidates) ? b.candidates.length : 0) -
          (Array.isArray(a.candidates) ? a.candidates.length : 0) ||
        a.filePath.localeCompare(b.filePath),
    )
    .slice(0, 5)
    .map((record) => record.filePath);
}

export function runReview(workspace: string, validateOnly = false): number {
  const data = join(workspace, "data/taskroom");
  const beforeResults = validateResults(
    join(data, "files"),
    undefined,
    !validateOnly,
  );
  const incompleteBefore = beforeResults.incomplete;
  if (incompleteBefore)
    console.error(
      `DeepSec: ${incompleteBefore} incomplete result(s) were marked for retry.`,
    );
  if (validateOnly) return incompleteBefore || !beforeResults.checked ? 1 : 0;
  const config = object(
    JSON.parse(readFileSync(join(data, "config.json"), "utf8")),
  );
  const priorities = config?.priorityPaths ?? [];
  if (
    !Array.isArray(priorities) ||
    priorities.some((path) => typeof path !== "string")
  )
    throw new Error("Invalid DeepSec priority paths");
  // Freeze the requested scope independently of successful analysisHistory.
  const targets = selectTargets(join(data, "files"), priorities as string[]);
  if (!targets.length) return 1;
  const runs = join(data, "runs");
  const before = new Set(readdirSync(runs));
  const temporary = mkdtempSync(join(tmpdir(), "deepsec-review-targets-"));
  let child: ReturnType<typeof spawnSync>;
  try {
    const manifest = join(temporary, "files.json");
    writeFileSync(manifest, JSON.stringify(targets));
    child = spawnSync(
      process.execPath,
      [
        join(workspace, "node_modules/deepsec/dist/cli.mjs"),
        "process",
        "--project-id",
        "taskroom",
        "--concurrency",
        "1",
        "--batch-size",
        "1",
        "--manifest",
        manifest,
      ],
      { cwd: workspace, stdio: "inherit" },
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  if (child.error) throw child.error;
  const created = readdirSync(runs)
    .filter((name) => name.endsWith(".json") && !before.has(name))
    .map((name) => name.slice(0, -5));
  const afterResults = validateResults(
    join(data, "files"),
    new Set(created),
    false,
    new Set(targets),
  );
  const incompleteAfter = afterResults.incomplete;
  if (incompleteAfter)
    console.error(
      `DeepSec: ${incompleteAfter} result(s) lack a completed source review. This is not a clean review.`,
    );
  return child.status === 0 && afterResults.checked > 0 && !incompleteAfter
    ? 0
    : 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = runReview(
      resolve(dirname(fileURLToPath(import.meta.url)), ".."),
      process.argv.includes("--validate-only"),
    );
  } catch {
    console.error(
      "DeepSec review validation failed. No clean result was confirmed.",
    );
    process.exitCode = 1;
  }
}
