import { OperationError } from "@ciele/ops";
import { carryActionMessage } from "@/lib/action-error";
import { DEMO_NOTICE, isPublicDemo } from "./mode";

/**
 * The public demo's answer to a change. An `OperationError`, because that is
 * the one failure every action surface already shows in its own words.
 */
export function demoRefusal(): OperationError {
  return carryActionMessage(new OperationError("conflict", DEMO_NOTICE));
}

/** Stops here in the public demo; does nothing anywhere else. */
export function refuseInPublicDemo(): void {
  if (isPublicDemo()) throw demoRefusal();
}
