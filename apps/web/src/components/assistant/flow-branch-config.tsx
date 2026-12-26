"use client";

import { useId, type ReactNode } from "react";
import {
  BRANCH_OPERATORS,
  MAX_BRANCH_PATHS,
  MAX_PATH_RULES,
  OTHERWISE_PATH_ID,
  branchOperatorNeedsValue,
  branchPathOptions,
  branchSettingsIssue,
  type BranchOperator,
  type BranchPath,
  type BranchRule,
  type BranchSettings,
  type FlowAction,
  type FlowActionStep,
  type FlowStepPath,
} from "@agent-hub/core";
import { Plus, Trash2 } from "lucide-react";
import { Button, Input, Label } from "@agent-hub/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LabelSelect, VariablePicker } from "@/components/assistant/flow-step-config";
import { useBusinessHours } from "@/lib/hooks/use-business-hours";
import { FLOW_ACTIONS } from "@/lib/flow-actions";
import { draftActionSteps, newBranchPath, siblingSteps } from "@/lib/flow-action-editor";
import type { FlowDraft } from "@/lib/flow-editor";

/**
 * The Branch in the Flow Builder: its Paths and their rules, the steps of each
 * Path in the form, and the field that puts a step in a Path. Loaded when a
 * Flow holds a Branch, so the other Flows do not pay for it.
 */

const OPERATOR_LABELS: Record<BranchOperator, string> = {
  is: "Is",
  is_not: "Is not",
  contains: "Contains",
  not_contains: "Does not contain",
  greater_than: "Is greater than",
  less_than: "Is less than",
  has_value: "Has a value",
  is_empty: "Is empty",
};
const RULE_KIND_LABELS = { value: "Value", business_hours: "Business hours" } as const;
const LOGIC_LABELS = { all: "All rules match", any: "Any rule matches" } as const;
const MODE_LABELS = { rules: "Rules", choice: "The Visitor's choice" } as const;
const HOURS_LABELS = { open: "Open", closed: "Closed" } as const;

function nextRuleId(rules: readonly BranchRule[]): string {
  let number = rules.length + 1;
  while (rules.some((rule) => rule.id === `rule-${number}`)) number += 1;
  return `rule-${number}`;
}

function RuleFields({
  rule,
  calendars,
  onChange,
  onRemove,
}: {
  rule: BranchRule;
  calendars: ReturnType<typeof useBusinessHours>["items"];
  onChange: (next: BranchRule) => void;
  /** Absent on the only rule of a Path. */
  onRemove?: () => void;
}) {
  const id = useId();
  return (
    <div className="space-y-2 rounded-md border p-2.5">
      <div className="flex items-center gap-2">
        <Label htmlFor={`${id}-kind`} className="sr-only">
          Rule type
        </Label>
        <LabelSelect
          id={`${id}-kind`}
          value={rule.kind}
          labels={RULE_KIND_LABELS}
          onChange={(kind) => {
            if (kind === rule.kind) return;
            onChange(
              kind === "value"
                ? { id: rule.id, kind, variable: "", operator: "is", value: "" }
                : {
                    id: rule.id,
                    kind,
                    businessHoursId: (calendars.find((item) => item.isDefault) ?? calendars[0])?.id ?? "",
                    match: "open",
                  }
            );
          }}
        />
        {onRemove && (
          <Button type="button" variant="ghost" size="icon" aria-label="Remove rule" className="ml-auto" onClick={onRemove}>
            <Trash2 className="size-4" />
          </Button>
        )}
      </div>
      {rule.kind === "value" ? (
        <>
          <div className="flex items-center gap-2">
            <Input
              value={rule.variable}
              onChange={(event) => onChange({ ...rule, variable: event.target.value })}
              placeholder="{{user.email}}"
              aria-label="Variable"
              spellCheck={false}
              autoComplete="off"
              className="bg-background"
            />
            <VariablePicker onInsert={(variable) => onChange({ ...rule, variable })} />
          </div>
          <Label htmlFor={`${id}-operator`} className="sr-only">
            Comparison
          </Label>
          <LabelSelect
            id={`${id}-operator`}
            value={rule.operator}
            labels={OPERATOR_LABELS}
            options={BRANCH_OPERATORS}
            onChange={(operator) => onChange({ ...rule, operator })}
          />
          {branchOperatorNeedsValue(rule.operator) && (
            <Input
              value={rule.value ?? ""}
              onChange={(event) => onChange({ ...rule, value: event.target.value })}
              placeholder="Value"
              aria-label="Value"
              autoComplete="off"
              className="bg-background"
            />
          )}
        </>
      ) : (
        <>
          <Label htmlFor={`${id}-calendar`} className="sr-only">
            Business hours schedule
          </Label>
          <LabelSelect
            id={`${id}-calendar`}
            value={rule.businessHoursId}
            labels={{
              ...(!calendars.some((item) => item.id === rule.businessHoursId) && { [rule.businessHoursId]: "Select a schedule" }),
              ...Object.fromEntries(calendars.map((item) => [item.id, item.name])),
            }}
            options={calendars.map((item) => item.id)}
            onChange={(businessHoursId) => onChange({ ...rule, businessHoursId })}
          />
          <Label htmlFor={`${id}-match`} className="sr-only">
            Open or closed
          </Label>
          <LabelSelect
            id={`${id}-match`}
            value={rule.match}
            labels={HOURS_LABELS}
            onChange={(match) => onChange({ ...rule, match })}
          />
        </>
      )}
    </div>
  );
}

export function BranchConfig({
  settings,
  onChange,
  onRemovePath,
  draft,
  stepId,
}: {
  settings: BranchSettings | undefined;
  onChange: (patch: Partial<BranchSettings>) => void;
  onRemovePath?: (pathId: string) => void;
  draft: FlowDraft;
  stepId: string;
}) {
  const calendars = useBusinessHours().items;
  const id = useId();
  const paths = settings?.paths ?? [];
  const issue = branchSettingsIssue(settings);
  const choice = settings?.mode === "choice";
  // The Visitor always picks a Path, so there is no Otherwise to keep its steps in.
  const otherwiseHolds =
    !choice && siblingSteps(draftActionSteps(draft), { branchId: stepId, pathId: OTHERWISE_PATH_ID }).length > 0;
  const patchPath = (pathId: string, patch: Partial<BranchPath>) =>
    onChange({ paths: paths.map((path) => (path.id === pathId ? { ...path, ...patch } : path)) });

  return (
    <div className="space-y-3">
      {(choice || draft.trigger === "message") && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-mode`}>Decide by</Label>
          <LabelSelect
            id={`${id}-mode`}
            value={settings?.mode ?? "rules"}
            labels={MODE_LABELS}
            options={otherwiseHolds ? ["rules"] : ["rules", "choice"]}
            onChange={(mode) =>
              onChange({ mode, ...(mode === "choice" && paths.length < 2 && { paths: [...paths, newBranchPath(paths)] }) })
            }
          />
          {otherwiseHolds && (
            <p className="text-muted-foreground text-xs">
              To let the Visitor choose, first move or remove the steps in Otherwise.
            </p>
          )}
        </div>
      )}
      {choice && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-question`}>Question</Label>
          <Input
            id={`${id}-question`}
            value={settings.question ?? ""}
            maxLength={2000}
            placeholder="What do you need help with?"
            onChange={(event) => onChange({ question: event.target.value })}
            autoComplete="off"
            className="bg-background"
          />
        </div>
      )}
      {paths.map((path) => {
        const rules = path.rules ?? [];
        return (
          <div key={path.id} className="space-y-2.5 rounded-lg border p-3">
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor={`${id}-${path.id}`}>Path name</Label>
                <Input
                  id={`${id}-${path.id}`}
                  value={path.label}
                  maxLength={60}
                  onChange={(event) => patchPath(path.id, { label: event.target.value })}
                  autoComplete="off"
                  className="bg-background"
                />
              </div>
              {onRemovePath && paths.length > (choice ? 2 : 1) && (
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${path.label}`} onClick={() => onRemovePath(path.id)}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </div>
            {!choice && <p className="text-sm font-medium">Rules</p>}
            {!choice && rules.length > 1 && (
              <>
                <Label htmlFor={`${id}-${path.id}-logic`} className="sr-only">
                  How the rules combine
                </Label>
                <LabelSelect
                  id={`${id}-${path.id}-logic`}
                  value={path.logic ?? "all"}
                  labels={LOGIC_LABELS}
                  onChange={(logic) => patchPath(path.id, { logic })}
                />
              </>
            )}
            {!choice && rules.map((rule) => (
              <RuleFields
                key={rule.id}
                rule={rule}
                calendars={calendars}
                onChange={(next) => patchPath(path.id, { rules: rules.map((item) => (item.id === rule.id ? next : item)) })}
                onRemove={
                  rules.length > 1
                    ? () => patchPath(path.id, { rules: rules.filter((item) => item.id !== rule.id) })
                    : undefined
                }
              />
            ))}
            {!choice && rules.length < MAX_PATH_RULES && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  patchPath(path.id, {
                    rules: [...rules, { id: nextRuleId(rules), kind: "value", variable: "", operator: "is", value: "" }],
                  })
                }
              >
                <Plus className="size-4" /> Add rule
              </Button>
            )}
          </div>
        );
      })}
      {paths.length < MAX_BRANCH_PATHS && (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange({ paths: [...paths, newBranchPath(paths)] })}>
          <Plus className="size-4" /> Add path
        </Button>
      )}
      <p className="text-muted-foreground text-xs">
        {choice
          ? "Each path name is a button. A click, or the same words typed, runs that path. Any other message is answered as usual."
          : "The first path that matches runs. Otherwise runs when no path matches."}
      </p>
      {issue && <p className="text-destructive text-xs">{issue}</p>}
    </div>
  );
}

/** The form's rendering of a Branch's Paths, each with its own steps. */
export function BranchPathSteps({
  branch,
  steps,
  canEdit,
  picker,
  renderStep,
  onAdd,
}: {
  branch: FlowActionStep;
  steps: readonly FlowActionStep[];
  canEdit: boolean;
  picker: readonly FlowAction[];
  renderStep: (step: FlowActionStep, index: number, count: number) => ReactNode;
  onAdd: (action: FlowAction, path: FlowStepPath) => void;
}) {
  return (
    <div className="space-y-3">
      {branchPathOptions(branch.settings.branch).map(({ id: pathId, label }) => {
        const path = { branchId: branch.id, pathId };
        const inside = siblingSteps(steps, path);
        const offered = picker.filter((action) => action !== "branch" && !inside.some((step) => step.action === action));
        return (
          <section key={pathId} aria-label={label} className="border-primary/40 space-y-3 border-l-2 pl-3">
            <h4 className="text-sm font-medium">{label}</h4>
            {inside.length === 0 && <p className="text-muted-foreground text-sm">Nothing runs in this path.</p>}
            {inside.map((step, index) => renderStep(step, index, inside.length))}
            {canEdit && offered.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button type="button" variant="outline" size="sm" aria-label={`Add an action to ${label}`} />}
                >
                  <Plus className="size-4" /> Add action
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-56">
                  {offered.map((action) => {
                    const Icon = FLOW_ACTIONS[action].icon;
                    return (
                      <DropdownMenuItem key={action} onClick={() => onAdd(action, path)}>
                        <Icon className="size-4" /> {FLOW_ACTIONS[action].label}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </section>
        );
      })}
    </div>
  );
}

const EVERY_PATH = "every";

/** "Runs in": which Path a step belongs to. */
export function RunsInSelect({
  step,
  steps,
  onChange,
}: {
  step: FlowActionStep;
  steps: readonly FlowActionStep[];
  onChange: (path?: FlowStepPath) => void;
}) {
  const id = useId();
  const branches = steps.filter((candidate) => candidate.action === "branch");
  const choices = branches.flatMap((branch, at) =>
    branchPathOptions(branch.settings.branch).map((path) => ({
      value: `${branch.id}/${path.id}`,
      label: branches.length > 1 ? `Branch ${at + 1}: ${path.label}` : path.label,
      path: { branchId: branch.id, pathId: path.id },
    }))
  );
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Runs in</Label>
      <LabelSelect
        id={id}
        value={step.path ? `${step.path.branchId}/${step.path.pathId}` : EVERY_PATH}
        labels={{ [EVERY_PATH]: "Every path", ...Object.fromEntries(choices.map((choice) => [choice.value, choice.label])) }}
        onChange={(value) => onChange(choices.find((choice) => choice.value === value)?.path)}
      />
    </div>
  );
}
