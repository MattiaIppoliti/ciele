import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@agent-hub/ui";
import { AnimatedIcon } from "@/components/ui/animated-icon";

const TONES = {
  destructive: "bg-destructive/10 text-destructive",
  primary: "bg-primary/10 text-primary",
  neutral: "bg-muted",
} as const;

/**
 * The heading of a confirm drawn in a `MorphingModal`: a tinted glyph and the
 * question, at the same size as `DialogTitle`, so a confirm and a dialog read as
 * one family. The modal's accessible name still comes from its `title` prop.
 */
export function ModalHeader({
  icon,
  tone = "destructive",
  children,
}: {
  icon: LucideIcon;
  tone?: keyof typeof TONES;
  children: ReactNode;
}) {
  return (
    <div className="ui-modal-header flex items-start gap-3">
      <div className={cn("shrink-0 rounded-full p-2", TONES[tone])}>
        <AnimatedIcon icon={icon} size={20} />
      </div>
      <h3 className="min-w-0 self-center text-lg leading-snug font-semibold break-words">
        {children}
      </h3>
    </div>
  );
}
