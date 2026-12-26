import { Button } from "@agent-hub/ui";
import { Switch } from "@/components/ui/switch";

/** What the chosen color does to a button, a link, a switch and a chart. A picture: nothing in it answers. */
export function ThemePreview() {
  return (
    <div
      role="img"
      aria-label="Preview of the selected theme"
      className="bg-content rounded-xl border p-4"
    >
      <div inert className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="space-y-3">
          <p className="text-sm">
            This is how your theme looks. <span className="text-primary underline underline-offset-4">A link</span>
          </p>
          <div className="flex items-center gap-2">
            <Button size="sm">Primary</Button>
            <Button size="sm" variant="secondary">Secondary</Button>
            <Switch checked aria-label="On" className="ml-2" />
          </div>
        </div>
        <div className="flex h-16 items-end gap-1.5">
          {[45, 70, 55, 100, 80].map((height, i) => (
            <span key={i} className="w-4 rounded-sm" style={{ height: `${height}%`, backgroundColor: `var(--chart-${i + 1})` }} />
          ))}
        </div>
      </div>
    </div>
  );
}
