import { listOutboundWebhooksOp } from "@ciele/ops";
import { WebhooksClient } from "@/components/settings/webhooks-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { SectionTimeline, TimelineSection } from "@/components/settings/section-timeline";
import { requireSettingsTab } from "@/lib/settings/require-tab";
import { runOperation } from "@/lib/operations";

export const dynamic = "force-dynamic";
export default async function WebhooksSettingsPage() {
  await requireSettingsTab("webhooks");
  const result = await runOperation(listOutboundWebhooksOp, {});
  return <SettingsPanel title="Webhooks" description="Send signed Organization events to your systems.">
    <SectionTimeline><TimelineSection title="Subscriptions"><WebhooksClient subscriptions={result.items} available={result.available} /></TimelineSection></SectionTimeline>
  </SettingsPanel>;
}
