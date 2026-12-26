"use server";
import { createExportScheduleOp, deleteExportScheduleOp, exportScheduleDefinition, OperationError, updateExportScheduleOp } from "@ciele/ops";
import { actionRefusal } from "@/lib/action-error";
import { callerInsightsExportRefusal } from "@/lib/insights/export-access";
import { runOperation } from "@/lib/operations";
export async function createExportScheduleAction(input: unknown) {
  const parsed = exportScheduleDefinition.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Invalid schedule" };
  try {
    // A schedule is a standing request for exports, so the same limit applies.
    const refusal = await callerInsightsExportRefusal("exports:schedule");
    if (refusal) return { ok: false as const, error: refusal };
    return { ok: true as const, schedule: await runOperation(createExportScheduleOp, parsed.data) };
  }
  catch (error) { return { ok: false as const, error: error instanceof OperationError ? error.message : "Could not create the schedule" }; }
}
export async function pauseExportScheduleAction(id: string, enabled: boolean) {
  const refusal = await callerInsightsExportRefusal("exports:schedule");
  if (refusal) throw actionRefusal(refusal);
  await runOperation(updateExportScheduleOp, { id, patch: { enabled } });
}
export async function deleteExportScheduleAction(id: string) {
  const refusal = await callerInsightsExportRefusal("exports:schedule");
  if (refusal) throw actionRefusal(refusal);
  await runOperation(deleteExportScheduleOp, { id });
}
