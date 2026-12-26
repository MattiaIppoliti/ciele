"use client";

import { createElement, type ReactNode } from "react";
import { ChevronDown, Search, type LucideIcon } from "lucide-react";
import { Button, type ButtonProps } from "@agent-hub/ui";
import { GeneratedAvatar } from "@/components/ui/generated-avatar";
import { useAnimatedIcon } from "@/components/home/animated-icons";
import { chatPerson } from "@/components/home/preview-model";
import { cn } from "@/lib/utils";

/* The small parts every piece of the console mock shares. Drawings of the
   console's controls, with its own classes and tokens, and no behaviour. */

/* The console's navigation glyphs are PixilUI drawings, whose module pulls
   every drawing and its CSS. It stays out of the first load: the mock starts
   on the plain lucide glyph and swaps when `loadAnimatedIcons` lands. */
export function PreviewIcon({
  icon: Icon,
  size = 16,
  className,
}: {
  icon: LucideIcon;
  size?: number;
  className?: string;
}) {
  const animated = useAnimatedIcon();
  // PixilUI draws at 1.5, so the swap does not change the line weight.
  if (!animated) return <Icon size={size} strokeWidth={1.5} className={cn("block shrink-0", className)} />;
  return createElement(animated, { icon: Icon, size, className });
}

/** Focus inside the hero's 3D plane makes the browser's scroll-to-focus jump. */
export function keepFocusOut(event: React.MouseEvent) {
  event.preventDefault();
}

export function MockButton({ variant = "secondary", ...props }: ButtonProps) {
  return <Button type="button" variant={variant} size="sm" onMouseDown={keepFocusOut} {...props} />;
}

export function MockSearch({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "border-alpha-medium bg-alpha-lighter text-muted-foreground flex h-8 items-center gap-2 rounded-lg border px-2.5 text-sm",
        className
      )}
    >
      <Search className="size-4 shrink-0" />
      <span className="truncate">{children}</span>
    </div>
  );
}

export function MockSelect({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "bg-background border-alpha-medium flex h-9 items-center justify-between gap-3 rounded-lg border px-3 text-sm",
        className
      )}
    >
      <span className="truncate">{children}</span>
      <ChevronDown className="text-muted-foreground size-4 shrink-0" />
    </span>
  );
}

/** The console's segmented tabs: a lifted sheet on a track. */
export function MockTabs({ tabs, className }: { tabs: ReactNode[]; className?: string }) {
  return (
    <div className={cn("bg-tabs-track flex w-fit items-center rounded-lg p-0.5 text-sm font-medium", className)}>
      {tabs.map((tab, index) => (
        <span
          key={index}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-3 py-1 whitespace-nowrap",
            index === 0 ? "bg-tabs-pill shadow-light text-foreground" : "text-muted-foreground"
          )}
        >
          {tab}
        </span>
      ))}
    </div>
  );
}

export function PersonAvatar({ id, size, className }: { id: string; size: string; className?: string }) {
  const person = chatPerson(id);
  return <GeneratedAvatar seed={person.seed} animated={Boolean(person.ai)} size={size} className={className} />;
}

export function Initials({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full text-xs font-medium",
        className ?? "bg-primary/10 size-9"
      )}
    >
      {children}
    </span>
  );
}
