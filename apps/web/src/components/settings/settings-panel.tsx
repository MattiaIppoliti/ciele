import { cn } from "@/lib/utils";

/**
 * One Settings tab: its title, one line on what it holds, and its sections in
 * a column that starts at the page gutter, like every other page. `wide` is for
 * the tabs whose content is a table; the left edge is the same on both.
 *
 * A server component on purpose: it wraps every settings page, and a client
 * module here would pull all of them across the boundary.
 */
export function SettingsPanel({
  title,
  description,
  wide = false,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("@container/settings min-w-0 pb-16 has-[.settings-save-bar]:pb-0", wide ? "max-w-5xl" : "max-w-3xl")}>
      <h1 className="text-display font-semibold text-foreground">{title}</h1>
      {description && <p className="text-muted-foreground mt-1 text-sm leading-relaxed">{description}</p>}
      {children}
    </div>
  );
}
