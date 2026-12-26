import type { ReactNode } from "react";
import { Card, Label } from "@agent-hub/ui";
import { SETTINGS_INDEX, type SettingId } from "@/components/settings/settings-index";
import { cn } from "@/lib/utils";

/** The stack of titled groups under a Settings page's heading. */
export function SettingsSections({ children }: { children: ReactNode }) {
  return <div className="mt-8 space-y-10">{children}</div>;
}

/**
 * One titled group on a Settings page. `rows` draws its children as the rows
 * of one bordered card and `boxed` puts free form fields in a padded one;
 * with neither, the section holds a table or cards of its own.
 */
export function SettingsSection({
  title,
  description,
  rows = false,
  boxed = false,
  children,
}: {
  title: string;
  description?: ReactNode;
  rows?: boolean;
  boxed?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <h2 className="text-foreground text-base font-semibold">{title}</h2>
      {description && <p className="text-muted-foreground mt-1 text-sm">{description}</p>}
      <div className="mt-3 min-w-0">
        {rows ? (
          <SettingsCard>{children}</SettingsCard>
        ) : boxed ? (
          <Card size="sm" className="gap-0 space-y-5 overflow-visible px-5">{children}</Card>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

/** The bordered card a section's rows sit in, a hairline between each. Not
 * clipped: a Select's menu opens inside it and sizes itself to the clip. */
export function SettingsCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Card size="sm" className={cn("divide-alpha-medium gap-0 divide-y overflow-visible py-0", className)}>
      {children}
    </Card>
  );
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
        "data-revealed:bg-alpha-light flex scroll-my-24 flex-col gap-3 px-5 py-4 transition-colors duration-300",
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
