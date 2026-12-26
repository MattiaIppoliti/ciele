import { SecurityClient } from "@/components/settings/security-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { readAccountSecurity } from "@/lib/two-factor";

export const dynamic = "force-dynamic";

const NOT_HERE = {
  demo: "Not available in the demo.",
  unavailable: "Not available yet.",
} as const;

export default async function SecurityPage() {
  const read = await readAccountSecurity();
  return (
    <SettingsPanel title="Security">
      {read.status === "ready" ? (
        <SecurityClient security={read.security} />
      ) : (
        <p className="text-muted-foreground mt-8 text-sm">{NOT_HERE[read.status]}</p>
      )}
    </SettingsPanel>
  );
}
