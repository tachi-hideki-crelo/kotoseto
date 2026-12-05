import { describe, expect, it } from "vitest";
import type { Context } from "../packages/api/src/context";
import { readGuides } from "../packages/api/src/guides";

// A context whose D1 query fails with the given error.
const failing = (error: unknown) =>
  ({
    user: { id: "u" },
    env: {
      DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => {
              throw error;
            },
          }),
        }),
      },
    },
  }) as unknown as Context;

describe("readGuides before migration 0028", () => {
  it("treats a missing table as no guide, also when D1 wraps the cause", async () => {
    expect(
      await readGuides(failing(new Error("no such table: user_guides")), "web"),
    ).toBeUndefined();
    expect(
      await readGuides(
        failing(
          new Error("D1_ERROR: query failed", {
            cause: new Error("no such table: user_guides: SQLITE_ERROR"),
          }),
        ),
        "web",
      ),
    ).toBeUndefined();
  });
  it("still fails on other errors", async () => {
    await expect(
      readGuides(failing(new Error("D1_ERROR: network")), "web"),
    ).rejects.toThrow("network");
  });
});
