import { isValidElement, type ReactElement } from "react";
import type { Icon } from "@pixilui/icons/types/react";
import { BookOpen, GraduationCap, Palette, Search, Workflow } from "lucide-react";
import { IconAgent } from "@pixilui/icons/react/agent";
import { IconBrowse } from "@pixilui/icons/react/browse";
import { IconComputerUse } from "@pixilui/icons/react/computer-use";
import { IconConnector } from "@pixilui/icons/react/connector";
import { IconDeepResearch } from "@pixilui/icons/react/deep-research";
import { IconFile } from "@pixilui/icons/react/file";
import { IconMcp } from "@pixilui/icons/react/mcp";
import { IconMemory } from "@pixilui/icons/react/memory";
import { IconPlan } from "@pixilui/icons/react/plan";
import { IconReasoning } from "@pixilui/icons/react/reasoning";
import { IconTerminal } from "@pixilui/icons/react/terminal";
import { IconTool } from "@pixilui/icons/react/tool";
import type { StepStage, TurnStep } from "@agent-hub/agent/client";
import { FeatherIcon } from "@/components/ui/feather-icon";
import { StateIcon, type IconState } from "@/components/ui/state-icon";
import { isStudyStep } from "./stored-trace";

/**
 * Per-step icon lookup for the Thinking panel / ThinkingTimeline. Every
 * Thinking Step gets the icon that matches what it is, flow (routing),
 * palette (generating the answer), search, book (knowledge), or wrench
 * (any tool call), in the panel's muted monochrome palette, never one icon
 * reused for every step. The PixilUI ones also draw the step's status: they run
 * while the tool does, then turn into a check or a cross.
 */

interface IconSpec {
  /** A PixilUI icon follows the step's status; anything else is drawn as it is. */
  icon: Icon | ReactElement;
  /** Human label, used for the icon's tooltip/title. */
  name: string;
}

/**
 * The knowledge tools keep book-shaped icons (they ARE the knowledge lookup) and
 * the API catalogue triad reads as one family, so a row of chips shows at a
 * glance that a turn discovered, read a contract, then queried. Every other tool
 * call is a wrench.
 */
const TOOL_ICONS: Record<string, IconSpec> = {
  // The terminal declaration: the last step before the answer is written.
  // Never the generic tool wrench: it reads as "picking up the pen".
  readyToAnswer: {
    icon: <FeatherIcon size={14} className="flex items-center justify-center" />,
    name: "Getting ready to answer",
  },
  searchKnowledge: { icon: IconDeepResearch, name: "Knowledge search" },
  readKnowledgeSource: { icon: IconFile, name: "Reading a source" },
  getApiDetails: { icon: IconPlan, name: "API endpoint catalogue" },
  viewEndpointDetails: { icon: IconFile, name: "Endpoint details" },
  queryApi: { icon: IconConnector, name: "API query" },
  readApiResponse: { icon: IconConnector, name: "Reading an API response" },
  fetchUrl: { icon: IconBrowse, name: "Reading a web page" },
  remember: { icon: IconMemory, name: "Saving a memory" },
  searchMemories: { icon: IconMemory, name: "Searching memories" },
  referToTeammate: { icon: IconAgent, name: "Referring to a teammate" },
};

/** Any tool call without a more specific icon. */
const TOOL_ICON: IconSpec = { icon: IconTool, name: "Tool call" };

/** Teammate actions are named after their operation, `computer.exec` or `computer_exec`. */
function toolSpec(tool: string | undefined): IconSpec {
  if (!tool) return TOOL_ICON;
  if (Object.hasOwn(TOOL_ICONS, tool)) return TOOL_ICONS[tool];
  if (/^computer[._]exec$/.test(tool)) return { icon: IconTerminal, name: "Computer terminal" };
  if (/^computer[._]/.test(tool)) return { icon: IconComputerUse, name: "Computer use" };
  if (/^mcp[._]/.test(tool)) return { icon: IconMcp, name: "MCP tool" };
  return TOOL_ICON;
}

const STAGE_ICONS: Record<StepStage, IconSpec> = {
  classify: {
    icon: <Workflow className="size-3.5" />,
    name: "Routing to a flow",
  },
  generate: {
    icon: <Palette className="size-3.5" />,
    name: "Generating answer",
  },
  search: { icon: IconDeepResearch, name: "Searching" },
  found: {
    icon: <BookOpen className="size-3.5" />,
    name: "Found results",
  },
};

const THOUGHT_ICON: IconSpec = { icon: IconReasoning, name: "Reasoning" };

const DEFAULT_STEP_ICON: IconSpec = {
  icon: <Search className="size-3.5" />,
  name: "Step",
};

function iconSpecFor(step: TurnStep): IconSpec {
  if (isStudyStep(step)) return { icon: <GraduationCap className="size-3.5" />, name: "Study Mode" };
  if (step.kind === "tool") return toolSpec(step.tool);
  if (step.kind === "thought") return THOUGHT_ICON;
  if (step.kind === "notice") {
    // Routing notices get the Flow glyph; every other diagnostic falls back to
    // the search lens (never a bare "info" glyph). The *name* stays the
    // notice's own; it is the tooltip and the header pill's screen-reader
    // text, so a generic "Runtime notice" would drop what it says.
    const routing =
      step.label.startsWith("Classifying intent") ||
      step.label.startsWith("Matched flow");
    return {
      icon: routing ? (
        <Workflow className="size-3.5" />
      ) : (
        <Search className="size-3.5" />
      ),
      name: step.label,
    };
  }
  // Legacy `kind: "step"` rows from traces persisted before the phase machine
  // was retired (#560) keep their stage icon.
  return (step.stage && STAGE_ICONS[step.stage]) || DEFAULT_STEP_ICON;
}

const STEP_STATE: Record<TurnStep["status"], IconState> = {
  running: "working",
  done: "done",
  error: "failed",
};

/** The muted icon circle for one step, same palette as the rest of the panel. */
export function StepIcon({
  step,
  className = "size-6",
}: {
  step: TurnStep;
  className?: string;
}) {
  const spec = iconSpecFor(step);
  return (
    <span
      title={spec.name}
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground ${className}`}
    >
      {isValidElement(spec.icon) ? (
        spec.icon
      ) : (
        // The panel is monochrome, so the check stays muted; a failure does not.
        <StateIcon
          icon={spec.icon as Icon}
          state={STEP_STATE[step.status]}
          size={14}
          tone={step.status === "error"}
        />
      )}
    </span>
  );
}

export function stepIconName(step: TurnStep): string {
  return iconSpecFor(step).name;
}
