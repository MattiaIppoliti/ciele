import { z } from "zod";
import type { EmailAddress } from "@agent-hub/core";
import { emailLocalPart } from "@agent-hub/core";
import { requireAssistant } from "./assistants";
import { describeAuditChange } from "./audit";
import { schemaLag } from "./export-schedules";
import { OperationError, defineOperation, type OperationContext } from "./operation";

const EMAIL_ADDRESS = { withheld: "A deployment that did not set email up shows the address nowhere, chats included." };

/**
 * The Email Address of an Assistant: mail to it becomes Conversations. Written
 * through the host's port, because the name must be ours: somebody who could
 * choose it would take `billing` or a known brand.
 */

export type EmailAddressState =
  /** Not set up on this deployment, or not migrated yet: show nothing. */
  | { available: false }
  | { available: true; address: string | null; enabled: boolean };

const input = z.object({ assistantId: z.string().min(1) });
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => LETTERS[byte % LETTERS.length]).join("");

const read = async (ctx: OperationContext, assistantId: string): Promise<EmailAddress | null> =>
  (await ctx.db.table("emailAddresses").list({ organizationId: ctx.organizationId, assistantId }, { limit: 1 }))[0] ?? null;

function requirePort(ctx: OperationContext) {
  const port = ctx.ports?.inboundEmail;
  if (!port) throw new OperationError("invalid_input", "Email is not set up on this deployment");
  return port;
}

/** Another try for the rare name somebody else already has. */
async function withFreshName<T>(ctx: OperationContext, write: (localPart: string) => Promise<T>): Promise<T> {
  const organization = await ctx.db.getOrganizationBrand(ctx.organizationId);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write(emailLocalPart(organization?.name ?? "", random()));
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

const state = (ctx: OperationContext, row: EmailAddress | null): EmailAddressState => {
  const domain = ctx.ports?.inboundEmail?.domain;
  if (!domain) return { available: false };
  return { available: true, address: row && `${row.localPart}@${domain}`, enabled: row?.enabled ?? false };
};

export const getEmailAddressOp = defineOperation({
  name: "emailAddresses.get",
  capability: "assistants:view",
  effect: "read",
  agents: EMAIL_ADDRESS,
  input,
  entities: () => [],
  run: async (ctx, { assistantId }): Promise<EmailAddressState> => {
    if (!ctx.ports?.inboundEmail) return { available: false };
    await requireAssistant(ctx, assistantId);
    try {
      return state(ctx, await read(ctx, assistantId));
    } catch (error) {
      if (schemaLag(error)) return { available: false };
      throw error;
    }
  },
});

export const setEmailAddressOp = defineOperation({
  name: "emailAddresses.set",
  capability: "assistants:publish",
  effect: "consequential",
  agents: EMAIL_ADDRESS,
  input: input.extend({ enabled: z.boolean() }),
  entities: ({ assistantId }) => [{ kind: "assistantEditor" as const, assistantId }],
  run: async (ctx, { assistantId, enabled }): Promise<EmailAddressState> => {
    const port = requirePort(ctx);
    const assistant = await requireAssistant(ctx, assistantId);
    const before = await read(ctx, assistantId);
    let row = before;
    if (!row && enabled) {
      row = await withFreshName(ctx, async (localPart) => {
        // Two people can turn it on at once: the second takes the first's.
        const raced = await read(ctx, assistantId);
        return (
          raced ??
          port.createAddress({ organizationId: ctx.organizationId, assistantId, localPart, createdBy: ctx.userId || null })
        );
      });
    }
    if (row && row.enabled !== enabled) row = await port.updateAddress(row.id, { enabled });
    describeAuditChange({
      target: { label: assistant.title, detail: null },
      changes: { emailReceiving: { before: before?.enabled ?? false, after: enabled } },
    });
    return state(ctx, row);
  },
});

/** A new name for the same address row, so replies to open Conversations still arrive. */
export const replaceEmailAddressOp = defineOperation({
  name: "emailAddresses.replace",
  capability: "assistants:publish",
  effect: "consequential",
  agents: EMAIL_ADDRESS,
  input,
  entities: ({ assistantId }) => [{ kind: "assistantEditor" as const, assistantId }],
  run: async (ctx, { assistantId }): Promise<EmailAddressState> => {
    const port = requirePort(ctx);
    const assistant = await requireAssistant(ctx, assistantId);
    const before = await read(ctx, assistantId);
    if (!before) throw new OperationError("not_found", "Turn on email first");
    const row = await withFreshName(ctx, (localPart) => port.updateAddress(before.id, { localPart }));
    describeAuditChange({
      target: { label: assistant.title, detail: null },
      changes: { emailAddress: { before: before.localPart, after: row.localPart } },
    });
    return state(ctx, row);
  },
});
