import type { ComponentProps } from "react";
import { Search } from "lucide-react";
import { Input } from "@agent-hub/ui";
import { cn } from "@/lib/utils";

/**
 * The search box of a page, a toolbar or a dialog. `sm` sits beside `sm`
 * buttons in a toolbar, `md` stands on its own above a list. `className` sets
 * the width only. The hint is not a value, so Tab moves on instead of filling
 * it in.
 */
export function SearchField({
  size = "sm",
  className,
  ...props
}: Omit<ComponentProps<typeof Input>, "size" | "type"> & {
  size?: "sm" | "md";
  "aria-label": string;
}) {
  return (
    <div className={cn("relative min-w-0", className)}>
      <Search
        aria-hidden
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
      />
      <Input
        type="search"
        autoComplete="off"
        data-text-completion="off"
        className={cn("w-full pl-8", size === "sm" ? "h-8" : "h-10")}
        {...props}
      />
    </div>
  );
}
