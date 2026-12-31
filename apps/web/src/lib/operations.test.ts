import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { OperationError, defineOperation, updateAssistantOp } from "@ciele/ops";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/authz", () => ({ requireMember: vi.fn() }));
vi.mock("@/lib/op-ports", () => ({ webOperationPorts: () => ({}) }));

import { actionErrorMessage } from "@/lib/action-error";
import { requireMember } from "@/lib/authz";
import { runOperation } from "./operations";

/** What a production browser holds after an action threw: a fixed sentence and the digest. */
function asReceived(thrown: unknown): Error {
  const digest = (thrown as { digest?: string }).digest ?? "1234567890";
  return Object.assign(new Error("The specific message is omitted in production builds"), { digest });
}

const thrownBy = (run: () => Promise<unknown>) =>
  runOperation(
    defineOperation({
      name: "test.refuse",
      effect: "read",
      agents: "offered",
      capability: "member",
      input: z.object({}),
      entities: () => [],
      run,
    }),
    {},
  ).then(
    () => {
      throw new Error("the operation did not throw");
    },
    (error: unknown) => error,
  );

describe("runOperation", () => {
  beforeEach(() => {
    vi.mocked(requireMember).mockResolvedValue({
      db: getMockDb(),
      organizationId: DEMO_ORG.id,
      capabilities: [],
      session: { organization: DEMO_ORG, userId: "u-1", email: "a@example.com", role: "admin", profile: null },
    } as never);
  });

  it("sends an operation's refusal to the Member in its own words", async () => {
    const thrown = await thrownBy(async () => {
      throw new OperationError("conflict", "A Role called Admin already exists");
    });
    expect(thrown).toBeInstanceOf(OperationError);
    expect(actionErrorMessage(asReceived(thrown), "Could not save the role")).toBe(
      "A Role called Admin already exists",
    );
  });

  it("keeps an unexpected failure's message on the server", async () => {
    const thrown = await thrownBy(async () => {
      throw new Error('insert or update on table "org_roles" violates foreign key constraint');
    });
    expect((thrown as { digest?: string }).digest).toBeUndefined();
    expect(actionErrorMessage(asReceived(thrown), "Could not save the role")).toBe("Could not save the role");
  });

  describe("an input the operation refuses", () => {
    const refused = (input: z.ZodType<unknown>, raw: unknown) =>
      runOperation(
        defineOperation({
          name: "test.input",
          effect: "read",
          agents: "offered",
          capability: "member",
          input,
          entities: () => [],
          run: async () => null,
        }),
        raw,
      ).then(
        () => {
          throw new Error("the operation took the input");
        },
        (error: unknown) => error,
      );
    const shown = async (input: z.ZodType<unknown>, raw: unknown) =>
      actionErrorMessage(asReceived(await refused(input, raw)), "Could not save");

    it("reaches the Member in the words the schema was written with", async () => {
      expect(await shown(z.object({ name: z.string().min(1, "A Role needs a name") }), { name: "" })).toBe(
        "A Role needs a name",
      );
      expect(await shown(z.object({ n: z.number().refine((n) => n > 3, "Choose more than 3") }), { n: 1 })).toBe(
        "Choose more than 3",
      );
      const added = z.array(z.string()).superRefine((ids, ctx) => {
        if (ids.length > 1) ctx.addIssue({ code: "custom", message: "Choose one" });
      });
      expect(await shown(added, ["a", "b"])).toBe("Choose one");
      // Zod's own issue comes first and is passed over.
      expect(
        await shown(z.object({ id: z.string().min(3), name: z.string().min(1, "Name it") }), { id: "a", name: "" }),
      ).toBe("Name it");
    });

    it("falls back when the only words are the library's", async () => {
      expect(await shown(z.object({ kind: z.enum(["secret_kind"]) }), { kind: "x" })).toBe("Could not save");
      expect(await shown(z.object({ n: z.number().refine((n) => n > 3) }), { n: 1 })).toBe("Could not save");
      expect(await shown(z.object({ a: z.string() }).strict(), { a: "", b: 1 })).toBe("Could not save");
    });

    it("keeps an issue forwarded from a nested parse out of the console", async () => {
      expect(await shown(updateAssistantOp.input, { id: "a", patch: { tools: { evaluationModels: { answer: {} } } } })).toBe(
        "Could not save",
      );
      expect(await shown(updateAssistantOp.input, { id: "a", patch: { allowedDomains: ["not a domain"] } })).toContain(
        "is not a domain",
      );
    });

    it("stays the ZodError the actions that read its issues expect", async () => {
      const thrown = await refused(z.object({ name: z.string().min(1, "Name it") }), { name: "" });
      expect(thrown).toBeInstanceOf(z.ZodError);
      expect((thrown as z.ZodError).issues.map((issue) => issue.message)).toEqual(["Name it"]);
    });
  });
});
