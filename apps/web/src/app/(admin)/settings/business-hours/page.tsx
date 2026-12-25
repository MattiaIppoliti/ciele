import { listBusinessHoursOp } from "@ciele/ops";
import { BusinessHoursClient } from "@/components/settings/business-hours-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { SectionTimeline, TimelineSection } from "@/components/settings/section-timeline";
import { requireSettingsTab } from "@/lib/settings/require-tab";
import { runOperation } from "@/lib/operations";
export const dynamic = "force-dynamic";
export default async function BusinessHoursPage() {
  await requireSettingsTab("business-hours");
  const settings = await runOperation(listBusinessHoursOp, {});
  return <SettingsPanel title="Business hours" description="Share opening hours and holidays across channels and Flows."><SectionTimeline><TimelineSection title="Schedules"><BusinessHoursClient {...settings} /></TimelineSection></SectionTimeline></SettingsPanel>;
}
