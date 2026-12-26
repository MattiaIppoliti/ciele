import type { FlowAction } from "@agent-hub/core";
import { Badge } from "@agent-hub/ui";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { FLOW_ACTIONS } from "@/lib/flow-actions";

/** A Flow's actions in the order they run, on the list and in the gallery. */
export function ActionChips({ actions }: { actions: readonly FlowAction[] }) {
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {actions.map((action, index) => {
        const meta = FLOW_ACTIONS[action];
        if (!meta) return null;
        const Icon = meta.icon;
        return (
          <Badge
            key={`${action}:${index}`}
            variant="outline"
            className="text-foreground/80 h-7 rounded-md px-2.5 font-medium"
          >
            <AnimatedIcon icon={Icon} size={14} />
            {meta.label}
          </Badge>
        );
      })}
    </div>
  );
}
