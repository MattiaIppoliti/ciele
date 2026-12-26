import { internalPath } from "@/lib/internal-path";

/** Where a person goes once the second step is done. Never back to it. */
export function afterTwoFactor(next: string): string {
  const path = internalPath(next, "/");
  return /^\/two-factor(?:[/?#]|$)/.test(path) ? "/" : path;
}
