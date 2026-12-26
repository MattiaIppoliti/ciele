"use client";

import dynamic from "next/dynamic";
import { cn } from "@/lib/utils";

// `loading` is what gives `next/dynamic` a Suspense boundary of its own. Without
// one the avatar's chunk suspends the route's `loading.tsx` boundary instead,
// and a hard load of Improvements could stay on its skeleton for good. The
// sized circle around the avatar holds the space meanwhile.
const loading = () => null;
const StaticAvatar = dynamic(() => import("./static-avatar"), { loading });
const AnimatedAvatar = dynamic(() => import("./animated-avatar"), { loading });

/** Seeded identity: Members are static; Teammates and group marks opt into motion. */
export function GeneratedAvatar({
  seed,
  size = "size-9",
  className,
  animated = false,
}: {
  seed: string;
  size?: string;
  className?: string;
  animated?: boolean;
}) {
  return (
    <span
      className={cn(size, "inline-flex shrink-0 overflow-hidden rounded-full", className)}
      data-slot="generated-avatar"
      data-avatar-motion={animated ? "animated" : "static"}
      aria-hidden="true"
    >
      {animated ? (
        <AnimatedAvatar seed={seed} />
      ) : (
        <StaticAvatar seed={seed} />
      )}
    </span>
  );
}
