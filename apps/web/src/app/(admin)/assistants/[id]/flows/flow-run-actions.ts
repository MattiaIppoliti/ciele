"use server";

import { testFlowOp } from "@ciele/ops";
import { DEMO_ORG } from "@agent-hub/db";
import { thrownMessage, type FlowTestResult } from "@agent-hub/core";
import { getDemoDb } from "@/lib/demo/db";
import { demoFlowTest } from "@/lib/demo/flow-test";
import { isPublicDemo } from "@/lib/demo/mode";
import { runOperation } from "@/lib/operations";

/** The Test button in the builder: runs the draft on screen, saved or not. */
export async function testFlowAction(
  input: Parameters<typeof testFlowOp.run>[1]
): Promise<{ ok: true; result: FlowTestResult } | { ok: false; error: string }> {
  if (isPublicDemo()) {
    const db = getDemoDb();
    const [businessHours, stored] = await Promise.all([
      db.table("businessHours").list({ organizationId: DEMO_ORG.id }),
      input.flowId ? db.getFlow(input.flowId) : null,
    ]);
    return { ok: true, result: demoFlowTest({ ...input, isDefault: stored?.isDefault, businessHours }) };
  }
  try {
    return { ok: true, result: await runOperation(testFlowOp, input) };
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "The test could not run.") };
  }
}
