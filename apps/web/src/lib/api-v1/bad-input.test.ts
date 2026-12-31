import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineOperation } from "@ciele/ops";
import { runApiOperation } from "./run";
import { apiKeySecretHint, generateApiKeySecret, hashApiKeySecret } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { GET as listMemorySubjects } from "@/app/api/v1/memories/subjects/route";
import { PUT as setDirectAccess } from "@/app/api/v1/sources/[id]/direct-access/route";
import { PUT as setLinks } from "@/app/api/v1/sources/[id]/links/route";

/**
 * A caller's mistake is a 422 with a reason, never a thrown error: a 500 tells
 * a script nothing it can act on and reads as an outage. Each case here was a
 * 500 found by sending the API malformed input.
 */

async function ownerKey() {
  const secret = generateApiKeySecret();
  await getMockDb().createApiKey(DEMO_ORG.id, {
    name: "bad input key",
    role: "owner",
    roleId: "builtin:owner",
    secretHash: hashApiKeySecret(secret),
    secretHint: apiKeySecretHint(secret),
    createdBy: DEMO_MEMBER.userId,
  });
  return secret;
}

const put = (url: string, secret: string, body: string) =>
  new Request(url, {
    method: "PUT",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body,
  });

describe("/api/v1 malformed input", () => {
  it("refuses a `null` body on a Source's links and Direct access", async () => {
    const secret = await ownerKey();
    const params = { params: Promise.resolve({ id: "no-such-source" }) };
    for (const res of [
      await setLinks(put("http://t.local/api/v1/sources/no-such-source/links", secret, "null"), params),
      await setDirectAccess(put("http://t.local/api/v1/sources/no-such-source/direct-access", secret, "null"), params),
    ]) {
      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe("invalid_input");
    }
  });

  it("answers an id the database cannot read as invalid input, not as a server error", async () => {
    const secret = await ownerKey();
    // What the Db adapter throws when a Member id is an email: Postgres 22P02.
    const refused = Object.assign(new Error('invalid input syntax for type uuid: "bob@example.com"'), {
      code: "22P02",
    });
    const run = (thrown: unknown) =>
      runApiOperation(
        new Request("http://t.local/api/v1/members/bob@example.com", {
          method: "DELETE",
          headers: { authorization: `Bearer ${secret}` },
        }),
        defineOperation({
          name: "test.members.remove",
          effect: "read",
          agents: "offered",
          capability: "member",
          input: z.object({}),
          entities: () => [],
          run: async () => {
            throw thrown;
          },
        }),
        {},
      );

    const outcome = await run(refused);
    expect(outcome).toBeInstanceOf(Response);
    expect((outcome as Response).status).toBe(422);
    const body = await (outcome as Response).json();
    expect(body.error.code).toBe("invalid_input");
    // The database's own words name a column type; they stay on the server.
    expect(JSON.stringify(body)).not.toContain("uuid");

    // Any other database failure is still a failure, the same code included
    // when the value is not an id: that one is the server's mistake.
    await expect(run(Object.assign(new Error("deadlock detected"), { code: "40P01" }))).rejects.toThrow(
      "deadlock detected",
    );
    await expect(
      run(Object.assign(new Error('invalid input value for enum org_role: "superuser"'), { code: "22P02" })),
    ).rejects.toThrow("invalid input value for enum");
  });

  it("refuses a memory subject cursor it did not hand out", async () => {
    const secret = await ownerKey();
    const res = await listMemorySubjects(
      new Request("http://t.local/api/v1/memories/subjects?cursor=x", {
        headers: { authorization: `Bearer ${secret}` },
      }),
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatchObject({ code: "invalid_input", message: "Invalid cursor" });
  });
});
