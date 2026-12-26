"use client";

import { useId, useState, useTransition, type ReactNode } from "react";
import type { Flow, FlowTestResult } from "@agent-hub/core";
import { Button, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Label } from "@agent-hub/ui";
import { testFlowAction } from "@/app/(admin)/assistants/[id]/flows/flow-run-actions";
import { ChatMarkdown } from "@/components/chat/chat-markdown";
import { RollInText } from "@/components/motion/roll-in-text";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { FlowDraft } from "@/lib/flow-editor";
import { flowStepLabel, formatRunDuration } from "@/lib/flow-runs-view";
import {
  conditionRows,
  effectSwitches,
  initialSample,
  replyLines,
  routingText,
  runButtonLabel,
  samplePayload,
  TEST_STEP_LABELS,
  testBlockedHint,
  testFlowInput,
  type TestSampleFields,
} from "@/lib/flow-test-view";
import { cn } from "@/lib/utils";

/** What one finished test showed; the Flow is kept because the draft can change after it. */
interface TestOutcome {
  result: FlowTestResult;
  conditions: Flow["conditions"];
}

/**
 * The builder's Test dialog: runs the draft on screen with a sample, saved or
 * not. An action with an effect is described unless its switch is on, and every
 * switch goes off again after a run, so a second click never sends twice.
 */
export function FlowTestDialog({
  open,
  onOpenChange,
  assistantId,
  flow,
  draft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assistantId: string;
  flow: Flow | null;
  draft: FlowDraft;
}) {
  const [sample, setSample] = useState<TestSampleFields>(() => initialSample(draft, new Date()));
  const [turnedOn, setTurnedOn] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastRoute, setLastRoute] = useState(true);
  const [pending, startTransition] = useTransition();

  const switches = effectSwitches(draft);
  // A step removed or edited since its switch was turned on must not run.
  const execute = switches.filter((option) => turnedOn.includes(option.path)).map((option) => option.path);
  const hint = testBlockedHint(draft, flow?.isDefault ?? false);
  const set = (patch: Partial<TestSampleFields>) => setSample((current) => ({ ...current, ...patch }));

  function run(route: boolean) {
    setLastRoute(route);
    setTurnedOn([]);
    setError(null);
    startTransition(async () => {
      const input = testFlowInput(draft, flow);
      try {
        const answer = await testFlowAction({
          assistantId, flowId: flow?.id ?? null, flow: input, sample: samplePayload(draft, sample), route, execute,
        });
        if (answer.ok) setOutcome({ result: answer.result, conditions: input.conditions ?? [] });
        else setError(answer.error);
      } catch {
        setError("Check your connection.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Test flow</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-5">
          <p className="text-muted-foreground text-sm">
            Runs the flow as it is now, including changes you have not saved. Nothing is sent or changed unless you turn
            it on below.
          </p>
          <SampleFields draft={draft} sample={sample} onChange={set} />
          {switches.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-medium">Actions with effects</h3>
              {switches.map((option) => (
                <Switch
                  key={option.path}
                  label={option.label}
                  checked={turnedOn.includes(option.path)}
                  disabled={pending}
                  onCheckedChange={(checked) =>
                    setTurnedOn((current) => (checked ? [...current, option.path] : current.filter((path) => path !== option.path)))
                  }
                />
              ))}
            </section>
          )}
          {flow && !flow.enabled && (
            <p className="text-muted-foreground text-sm">This flow is off. The test runs it as if it were on.</p>
          )}
          <div aria-live="polite">
            {error ? (
              <div className="space-y-2 rounded-lg border p-3 text-sm">
                <p className="text-destructive font-medium">The test could not run.</p>
                <p className="text-muted-foreground break-words">{error}</p>
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => run(lastRoute)}>
                  Try again
                </Button>
              </div>
            ) : outcome && !pending ? (
              <TestResult outcome={outcome} draft={draft} onRunAnyway={() => run(false)} />
            ) : null}
          </div>
        </DialogBody>
        <DialogFooter className="flex items-center justify-end gap-3">
          {hint && <span className="text-muted-foreground text-sm">{hint}</span>}
          <Button type="button" loading={pending} disabled={pending || hint !== null} onClick={() => run(true)}>
            <RollInText text={runButtonLabel(execute.length, pending)} />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
}

function SampleFields({
  draft,
  sample,
  onChange,
}: {
  draft: FlowDraft;
  sample: TestSampleFields;
  onChange: (patch: Partial<TestSampleFields>) => void;
}) {
  if (draft.trigger === "http_request") {
    return (
      <section className="space-y-3">
        <Field label="Method">
          {(id) => (
            <Select value={sample.method} onValueChange={(method) => method && onChange({ method })}>
              <SelectTrigger id={id} className="w-32">
                <RollInText text={sample.method} />
              </SelectTrigger>
              <SelectContent>
                {["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => (
                  <SelectItem key={method} value={method}>
                    {method}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field label="Query string">
          {(id) => <Input id={id} value={sample.query} placeholder="orderId=A-1&lang=en" onChange={(e) => onChange({ query: e.target.value })} />}
        </Field>
        <Field label="Headers">
          {(id) => (
            <Textarea id={id} value={sample.headers} placeholder="X-Source: shop" onChange={(e) => onChange({ headers: e.target.value })} />
          )}
        </Field>
        <Field label="Body">
          {(id) => (
            <Textarea id={id} className="max-h-60 font-mono" value={sample.body} placeholder={'{"orderId": "A-1"}'} onChange={(e) => onChange({ body: e.target.value })} />
          )}
        </Field>
      </section>
    );
  }
  if (draft.trigger === "internal_event") {
    return <p className="text-muted-foreground text-sm">The test runs with an example of this event. The names and ids in it are made up.</p>;
  }
  const reactive = draft.trigger === "message" || draft.trigger === null;
  return (
    <section className="space-y-3">
      {reactive && (
        <Field label="Visitor message">
          {(id) => <Textarea id={id} maxLength={4000} value={sample.message} onChange={(e) => onChange({ message: e.target.value })} />}
        </Field>
      )}
      <Field label="Page URL">
        {(id) => (
          <Input id={id} type="url" maxLength={2000} value={sample.url} placeholder="https://example.com/pricing" onChange={(e) => onChange({ url: e.target.value })} />
        )}
      </Field>
      {reactive && (
        <Field label="Date and time">
          {(id) => <Input id={id} type="datetime-local" className="w-56" value={sample.now} onChange={(e) => onChange({ now: e.target.value })} />}
        </Field>
      )}
      {draft.trigger === "time_on_page" && (
        <Field label="Seconds on page">
          {(id) => (
            <Input id={id} type="number" min={0} max={86400} className="w-32" value={sample.seconds} onChange={(e) => onChange({ seconds: e.target.value })} />
          )}
        </Field>
      )}
    </section>
  );
}

const STEP_TONE = {
  done: "text-foreground",
  would_run: "text-amber-600",
  failed: "text-destructive",
  skipped: "text-muted-foreground",
} as const;

function TestResult({ outcome, draft, onRunAnyway }: { outcome: TestOutcome; draft: FlowDraft; onRunAnyway: () => void }) {
  const { result } = outcome;
  const rows = conditionRows(result.conditions, outcome.conditions);
  const semantic = outcome.conditions.filter((condition) => condition.kind === "conversation_context").length;
  const lost = result.routing.outcome !== "matched" && result.routing.outcome !== "direct";
  const reply = replyLines(result.reply);

  return (
    <div className="space-y-5 border-t pt-5 text-sm">
      <section className="space-y-2">
        <h3 className="font-semibold">Routing</h3>
        <p>{routingText(result.routing, draft.trigger)}</p>
        {result.keywordRouting && (
          <p className="text-muted-foreground">No AI provider is connected. Routing used keyword matching.</p>
        )}
        {rows.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-3 px-3 py-2">
                <span className="min-w-0 break-words">{row.label}</span>
                <span className="text-muted-foreground">{row.text}</span>
              </li>
            ))}
          </ul>
        )}
        {semantic >= 2 && <p className="text-muted-foreground">Judged together by the classifier.</p>}
        {lost && (
          <Button type="button" variant="outline" size="sm" onClick={onRunAnyway}>
            Run the steps anyway
          </Button>
        )}
      </section>

      {!lost && (
        <>
          <section className="space-y-2">
            <h3 className="font-semibold">Steps</h3>
            <ol className="divide-y rounded-lg border">
              {result.steps.map((step, index) => (
                <li key={`${step.path}:${index}`} className="space-y-1 px-3 py-2">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-medium">{flowStepLabel(step.type)}</span>
                    <span className={cn("text-xs font-medium", STEP_TONE[step.state])}>{TEST_STEP_LABELS[step.state]}</span>
                    <span className="text-muted-foreground ml-auto text-xs tabular-nums">{formatRunDuration(step.durationMs)}</span>
                  </div>
                  {step.detail && <p className="text-muted-foreground break-words">{step.detail}</p>}
                  {step.request && (
                    <pre className="bg-muted max-h-48 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap">
                      {[
                        step.request.line,
                        ...(step.request.headers ?? []),
                        ...(step.request.fields ?? []).map((field) => `${field.name}: ${field.value}`),
                        ...(step.request.body ? ["", step.request.body] : []),
                      ].join("\n")}
                    </pre>
                  )}
                </li>
              ))}
              {result.steps.length === 0 && <li className="text-muted-foreground px-3 py-2">No steps ran.</li>}
            </ol>
          </section>

          <section className="space-y-2">
            <h3 className="font-semibold">Reply</h3>
            {result.response ? (
              <pre className="bg-muted max-h-60 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap">
                {[
                  `HTTP ${result.response.status}`,
                  ...Object.entries(result.response.headers).map(([name, value]) => `${name}: ${value}`),
                  ...(result.response.body ? ["", result.response.body] : []),
                ].join("\n")}
              </pre>
            ) : reply.length === 0 ? (
              <p className="text-muted-foreground">No reply.</p>
            ) : (
              <div className="space-y-2 rounded-lg border px-3 py-2">
                {reply.map((line, index) =>
                  line.kind === "text" ? (
                    <ChatMarkdown key={index} text={line.text} />
                  ) : (
                    <p key={index} className="text-muted-foreground break-words">
                      {line.text}
                    </p>
                  )
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
