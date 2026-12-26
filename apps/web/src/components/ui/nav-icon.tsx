import { createElement } from "react";
import type { LucideIcon } from "lucide-react";
import { pixilIconFor } from "@/components/ui/icons/nav-icons";
import { cn } from "@/lib/utils";

/**
 * A navigation glyph, drawn and animated by PixilUI (`@pixilui/icons`, MIT).
 * The console sidebar, the top bar, the Settings rail and the marketing header
 * all draw their icons through it; the rest of the console keeps `AnimatedIcon`.
 *
 * The animation is CSS alone and plays from the element around the icon: a
 * hovered or focused `<a>`, `<button>`, `[role="button"]` or `[data-pxi]`. Put
 * `data-pxi` on any other host. PixilUI stops it under reduced motion.
 *
 * A glyph with no PixilUI drawing renders as the still lucide one.
 */
export function NavIcon({
  icon,
  size = 16,
  className,
}: {
  icon: LucideIcon;
  size?: number;
  className?: string;
}) {
  return createElement(pixilIconFor(icon) ?? icon, {
    size,
    "aria-hidden": true,
    className: cn("block shrink-0", className),
    // Inline, because `Button` sizes the svgs inside it with a class rule that
    // would otherwise win over the `width` and `height` attributes.
    style: { width: size, height: size },
  });
}
