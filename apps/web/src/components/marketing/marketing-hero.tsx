"use client";

import type { ReactNode } from "react";
import { cn } from "@agent-hub/ui";
import { RollInText } from "@/components/motion/roll-in-text";

/** Keep the animated heading's markup behind one client reference per page. */
export function MarketingHero({
  eyebrow,
  title,
  children,
  className,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mx-auto max-w-3xl text-center", className)}>
      <p className="text-muted-foreground max-md:dark:text-foreground flex items-center justify-center gap-2 font-mono text-xs font-medium uppercase tracking-wider">
        {eyebrow}
      </p>
      <h1 className="from-foreground to-foreground/25 mt-4 bg-gradient-to-b bg-clip-text text-4xl font-semibold text-transparent sm:text-5xl">
        {typeof title === "string" ? <RollInText text={title} /> : title}
      </h1>
      {children}
    </div>
  );
}
