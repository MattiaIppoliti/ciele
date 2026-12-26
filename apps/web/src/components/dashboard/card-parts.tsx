import type { ReactNode } from "react";
import { IntentLink } from "@/components/ui/intent-link";
import { formatCount } from "@/lib/format";

/** Plain markup on purpose: a page of cards must be readable at once. */

/** A figure with what it counts: "3 waiting". */
export function CardCount({ count, more = false, label }: { count: number; more?: boolean; label: string }) {
  return (
    <p className="text-muted-foreground mb-3 text-sm">
      <span className="text-foreground mr-1.5 text-3xl leading-none font-medium tabular-nums">
        {formatCount(count)}
        {more && "+"}
      </span>
      {label}
    </p>
  );
}

export interface CardRow {
  id: string;
  title: ReactNode;
  detail?: ReactNode;
  /** Beside the title, at the right edge. */
  aside?: ReactNode;
  href?: string;
}

export function CardRows({ rows }: { rows: CardRow[] }) {
  return (
    <ul className="-mx-2 space-y-0.5">
      {rows.map((row) => {
        const line = (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{row.title}</span>
              {row.detail && <span className="text-muted-foreground block truncate text-xs">{row.detail}</span>}
            </span>
            {row.aside && <span className="text-muted-foreground shrink-0 text-xs">{row.aside}</span>}
          </>
        );
        const look = "flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm";
        return (
          <li key={row.id} data-density-row>
            {row.href ? (
              <IntentLink
                href={row.href}
                prefetch={false}
                className={`press hover:bg-muted focus-visible:ring-ring outline-none focus-visible:ring-2 ${look}`}
              >
                {line}
              </IntentLink>
            ) : (
              <div className={look}>{line}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function CardEmpty({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground py-6 text-center text-sm">{children}</p>;
}

/** Figures side by side, each with its name. */
export function CardFigures({ figures }: { figures: { label: string; value: string }[] }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-4">
      {figures.map((figure) => (
        <div key={figure.label} className="flex min-w-0 flex-col-reverse justify-end gap-1.5">
          <dt className="text-muted-foreground text-xs">{figure.label}</dt>
          <dd className="text-3xl leading-none font-medium tabular-nums">{figure.value}</dd>
        </div>
      ))}
    </dl>
  );
}
