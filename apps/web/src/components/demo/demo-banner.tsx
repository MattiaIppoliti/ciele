import { Button } from "@agent-hub/ui";

import { DEMO_CONTACT_URL, isPublicDemo } from "@/lib/demo/mode";

/** The strip above every page of the public demo. Draws nothing anywhere else. */
export function DemoBanner() {
  if (!isPublicDemo()) return null;
  return (
    <aside
      aria-label="Demo"
      className="bg-tone-blue text-tone-blue-ink flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 text-sm"
    >
      <p className="min-w-0">
        <span className="font-medium">You&apos;re exploring Ciele with sample data.</span>{" "}
        <span className="hidden opacity-80 sm:inline">Changes are not saved.</span>
      </p>
      <Button size="sm" className="shrink-0" nativeButton={false} render={<a href={DEMO_CONTACT_URL} target="_blank" rel="noopener" />}>
        Talk to us
      </Button>
    </aside>
  );
}
