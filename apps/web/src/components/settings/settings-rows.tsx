import type { ReactNode } from "react";
import { Badge, Label } from "@agent-hub/ui";
import { SETTINGS_INDEX, type SettingId } from "@/components/settings/settings-index";
import { cn } from "@/lib/utils";

/** The stack of titled groups under a Settings page's heading. */
export function SettingsSections({ children }: { children: ReactNode }) {
  return <div className="mt-6 space-y-10">{children}</div>;
}

/** The line under a tab's heading that says the demo keeps nothing. */
export function SettingsDemoNote({ children }: { children: ReactNode }) {
  return (
    <p className="mt-4">
      <Badge variant="secondary" className="text-muted-foreground">{children}</Badge>
    </p>
  );
}

/**
 * One titled group on a Settings page, open on the page: a hairline under the
 * title and, with `rows`, one between each setting. `form` holds free fields the
 * same way; with neither, the section holds a table or tiles of its own, which
 * bring their own border. `action` is the group's one button, at the right of
 * its title, so adding something is in the same place on every tab.
 */
export function SettingsSection({
  title,
  description,
  action,
  rows = false,
  form = false,
  children,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  rows?: boolean;
  form?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <div className={cn("flex justify-between gap-4", description ? "items-start" : "items-end", action && "min-h-8")}>
        <div className="min-w-0">
          <h2 className="text-foreground text-sm font-semibold">{title}</h2>
          {description && <p className="text-muted-foreground mt-1 text-sm">{description}</p>}
        </div>
        {action && <div className="flex shrink-0 gap-2">{action}</div>}
      </div>
      {children && <div
        className={cn(
          "min-w-0",
          rows || form ? "border-alpha-medium mt-2 border-t" : "mt-3 space-y-4",
          rows && "divide-alpha-medium divide-y",
          // The last block ends the section, so the space below it is the section's alone.
          rows && "[&>[data-setting-row]:last-child]:pb-0 [&>[data-slot=settings-group]:last-child]:pb-0 [&>:last-child>[data-slot=settings-group]:last-child]:pb-0",
          form && "space-y-4 pt-4"
        )}
      >
        {children}
      </div>}
    </section>
  );
}

/**
 * One block of a section that holds several (a provider, a plan, a limit), open
 * like a row so its text starts on the same line as the section's title. Put it
 * in a `rows` section, which draws the hairline between blocks. `CardHeader` and
 * `CardContent` work inside it and lose their side padding. A bordered card is
 * for a tile in a grid, never for a block that fills the column.
 */
export function SettingsGroup({ id, children, className }: { id?: string; children: ReactNode; className?: string }) {
  return (
    <div
      id={id}
      data-slot="settings-group"
      className={cn("flex min-w-0 flex-col gap-4 py-5 text-sm [--card-spacing:0px] [&_[data-slot=card-title]]:font-medium", className)}
    >
      {children}
    </div>
  );
}

/** A label above its control, for a field that is not a whole row. The gap keeps the control clear of its label. */
export function SettingsField({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-w-0 flex-col gap-2.5", className)}>{children}</div>;
}

/** Rows that stand together inside a section, a hairline around and between them. */
export function SettingsRowList({ children }: { children: ReactNode }) {
  return <div className="divide-alpha-medium border-alpha-medium divide-y border-y">{children}</div>;
}

/**
 * One setting: its name and helper text on the left, the control on the right.
 * `stacked` puts a wide control (a picker, a text box) under the text instead.
 * Label and text come from `SETTINGS_INDEX`, which is also what Quick search
 * reads; the row carries the id as its DOM id, the target a result opens.
 */
export function SettingsRow({
  setting,
  htmlFor,
  description,
  stacked = false,
  children,
}: {
  setting: SettingId;
  /** The control's id, when it is a form field a label can point at. */
  htmlFor?: string;
  /** Overrides the indexed helper text, for text only known at runtime. */
  description?: ReactNode;
  stacked?: boolean;
  children: ReactNode;
}) {
  const entry = SETTINGS_INDEX[setting];
  const hint = description ?? entry.description;
  return (
    <div
      id={setting}
      data-setting-row
      className={cn(
        "data-revealed:bg-alpha-light data-revealed:ring-alpha-light flex scroll-my-24 flex-col gap-3 py-4 transition-colors duration-300 data-revealed:ring-8",
        !stacked && "@md/settings:flex-row @md/settings:items-center @md/settings:justify-between @md/settings:gap-6"
      )}
    >
      <div className="min-w-0 space-y-1">
        {htmlFor ? (
          <Label htmlFor={htmlFor} className="leading-5">{entry.label}</Label>
        ) : (
          <p id={`${setting}-label`} className="text-sm leading-5 font-medium">{entry.label}</p>
        )}
        {hint && (
          <p id={`${setting}-hint`} className="text-muted-foreground text-sm leading-relaxed">{hint}</p>
        )}
      </div>
      <div className={cn("min-w-0", !stacked && "@md/settings:w-72 @md/settings:shrink-0 @md/settings:[&>[role=switch]]:ml-auto @md/settings:has-[>[role=switch]]:flex @md/settings:has-[>[role=switch]]:w-auto @md/settings:has-[>[data-switch-pair]]:w-auto")}>
        {children}
      </div>
    </div>
  );
}
