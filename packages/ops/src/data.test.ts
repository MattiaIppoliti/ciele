import { describe, expect, it } from "vitest";
import type { Role } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { listMemorySubjectsPageOp } from "./data";
import type { OperationContext } from "./operation";

const ctx = (): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId: DEMO_MEMBER.userId,
  role: "admin" as Role,
  db: getMockDb(),
});

describe("listMemorySubjectsPageOp", () => {
  it("refuses a cursor it did not hand out as invalid input, before the Db throws on it", () => {
    for (const cursor of ["x", "%00", "null", "{}", "[1,2]", '["2026-01-01T00:00:00Z"]', '"ab"']) {
      const parsed = listMemorySubjectsPageOp.input.safeParse({ limit: 50, cursor });
      expect(parsed.success, cursor).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe("Invalid cursor");
    }
  });

  it("reads a page with no cursor, and the next one with the cursor a page returned", async () => {
    const first = listMemorySubjectsPageOp.input.parse({ limit: 50, cursor: null });
    await expect(listMemorySubjectsPageOp.run(ctx(), first)).resolves.toMatchObject({ items: expect.any(Array) });
    const next = listMemorySubjectsPageOp.input.parse({
      limit: 50,
      cursor: JSON.stringify(["2026-01-01T00:00:00.000Z", "subject-1"]),
    });
    await expect(listMemorySubjectsPageOp.run(ctx(), next)).resolves.toMatchObject({ items: expect.any(Array) });
  });
});
