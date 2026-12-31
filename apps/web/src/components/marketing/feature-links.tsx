"use client";

import { SiteLink as Link } from "@/components/marketing/site-link";
import { ArrowRight } from "lucide-react";
import { Magnetic } from "@/components/core/magnetic";
import { FEATURES } from "@/components/marketing/feature-catalog";

/** Links to the feature pages, `except` the one being read. The nav's Features
 *  menu only reaches the DOM on hover, so a crawler finds these pages here.
 *  A client component on purpose: the nav already ships the catalog, and drawn
 *  on the server these rows cost every page about 5 KB of flight payload. */
export function FeatureLinks({ except }: { except?: string }) {
  return (
    <ul className="mt-6 grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {FEATURES.filter((entry) => entry.slug !== except).map((entry) => (
        <li key={entry.slug}>
          {/* The same pull the nav's CTA has: the row leans towards the
              cursor before you reach it, and the name underlines so the
              thing being offered is unmistakably a link. */}
          <Magnetic range={44} intensity={0.12} maxOffset={6}>
            <Link
              href={`/features/${entry.slug}`}
              className="press-text group text-muted-foreground hover:text-foreground flex items-baseline gap-2 py-1 duration-150"
            >
              <span className="font-medium underline-offset-4 group-hover:underline">
                {entry.label}
              </span>
              <span className="truncate text-sm">{entry.eyebrow}</span>
              <ArrowRight className="ml-auto size-3.5 shrink-0 -translate-x-1 opacity-0 duration-200 group-hover:translate-x-0 group-hover:opacity-100" />
            </Link>
          </Magnetic>
        </li>
      ))}
    </ul>
  );
}
