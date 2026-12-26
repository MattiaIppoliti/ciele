"use client";

import { useDates } from "@/components/date-format-provider";
import { Button as CieleButton } from "@agent-hub/ui";
import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import {
  ArrowLeft,
  CircleAlert,
  Clock3,
  Coins,
  Gauge,
  SearchCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { modelSelector, type EvaluationRun } from "@agent-hub/core";
import { RollInText } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import { EvaluationResultsTable } from "@/components/eval/evaluation-results-table";
import { EvaluationLeaderboard } from "@/components/eval/evaluation-leaderboard";
import { AnalyticsCard } from "@/components/insights/analytics-card";
import { ChartSkeleton } from "@/components/insights/dashboard/dashboard-kit";
import { ArcFrame } from "@/components/charts/arc/arc-frame";
import { MetricCard } from "@/components/charts/arc/metric-card/metric-card";
import { evaluationCandidateStats } from "@/lib/insights/chart-comparisons";
import { RANK_COLORS } from "@/components/insights/dashboard/palette";

const MetricBars = dynamic(() => import("./evaluation-bars").then((m) => m.MetricBars), {
  ssr: false,
  loading: () => <ChartSkeleton className="h-44" />,
});

const EvaluationDistributions = dynamic(() => import("./evaluation-distributions").then((m) => m.EvaluationDistributions), {
  ssr: false,
  loading: () => <ChartSkeleton className="h-64" />,
});

const METRICS = [
  {
    key: "accuracy",
    title: "Accuracy",
    unit: "%",
    icon: SearchCheck,
    note: "Only examples with reference outputs",
  },
  {
    key: "cost",
    title: "Cost",
    unit: "€",
    icon: Coins,
    note: "Estimate per example; retrieval costs excluded",
  },
  {
    key: "tokens",
    title: "Tokens",
    unit: "",
    icon: Sparkles,
    note: "Model input and output per example; embeddings excluded",
  },
  {
    key: "latency",
    title: "Latency",
    unit: "ms",
    icon: Clock3,
    note: "Average time per example",
  },
  {
    key: "autonomy",
    title: "Autonomy",
    unit: "%",
    icon: Zap,
    note: "Turns completed without fallback or refusal; not applicable to isolated stages",
  },
  {
    key: "error",
    title: "Error rate",
    unit: "%",
    icon: CircleAlert,
    note: "Executions with technical errors",
  },
] as const;
const candidateKey = modelSelector;
function number(value: number, unit: string) {
  return unit === "€"
    ? `€${value.toFixed(4)}`
    : unit === "%"
      ? `${value.toFixed(1)}%`
      : `${Math.round(value)}${unit ? ` ${unit}` : ""}`;
}

type CandidateStats = ReturnType<typeof evaluationCandidateStats> & {
  key: string;
  label: string;
  color: string;
  candidate: EvaluationRun["candidates"][number];
};

/** One metric across the run's candidates. The six sit side by side. */
function MetricChart({
  metric,
  stats,
}: {
  metric: (typeof METRICS)[number];
  stats: CandidateStats[];
}) {
  const rows = stats
    .flatMap((row) => {
      const value = row[metric.key];
      return value === null ? [] : [{
      key: `m${stats.indexOf(row)}`,
      model: row.label,
      value,
      color: row.color,
    }];
    });
  const Icon = metric.icon;
  return (
    <AnalyticsCard title={<span className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" aria-hidden />{metric.title}</span>} description={metric.note}>
      <div className="w-full">
        {rows.length ? (
          <MetricBars
            label={metric.title}
            rows={rows}
            format={(value) => number(value, metric.unit)}
          />
        ) : (
          <div className="flex h-44 items-center justify-center text-sm text-muted-foreground">
            Not measured for this stage.
          </div>
        )}
      </div>
    </AnalyticsCard>
  );
}

export function EvaluationDashboard({
  run,
  labels,
}: {
  run: EvaluationRun;
  /** Display names by model selector; a model missing here shows its ID. */
  labels: Record<string, string>;
}) {
  const dates = useDates();
  const dataset = { name: run.datasetName, examples: run.examples };
  const assistantName = run.assistantName;
  const [selected, setSelected] = useState<string | null>(null);
  const stats: CandidateStats[] = run.candidates.map((candidate, index) => ({
    candidate,
    key: candidateKey(candidate),
    color: RANK_COLORS[index % RANK_COLORS.length]!,
    label: labels[candidateKey(candidate)] ?? candidate.modelId,
    ...evaluationCandidateStats(
      run.results.filter(
        (result) => candidateKey(result.candidate) === candidateKey(candidate),
      ),
    ),
  }));
  const selectedExample = dataset.examples.find(
    (example) => example.id === selected,
  );
  const selectedResults = run.results.filter(
    (result) => result.exampleId === selected,
  );
  return (
    <div className="space-y-7 px-4 py-5 sm:px-6">
      <div>
        <Link
          href="/eval"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> All runs
        </Link>
        <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-widest text-muted-foreground">
              <RollInText text={`Reliability dashboard · ${run.stage}`} />
            </div>
            <h1 className="text-2xl font-semibold mt-1">
              <RollInText text={dataset.name} />
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {assistantName} · <RollingNumber value={dataset.examples.length} /> examples ·{" "}
              {dates.dateTime(run.createdAt)} · <StatusPill
                status={run.status === "completed" ? "online" : run.status === "failed" ? "error" : run.status === "running" ? "info" : "away"}
                animated={run.status === "running"}
                primaryText={<RollInText text={run.status} />}
              />
            </p>
          </div>
          <div className="rounded-full border px-3 py-1 text-xs text-muted-foreground">
            <RollingNumber value={run.candidates.length} /> models
          </div>
        </div>
      </div>
      {run.error && (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {run.error}
        </p>
      )}
      <ArcFrame className="grid gap-3 md:grid-cols-3">
        <MetricCard label="Executed comparisons" value={run.results.length} context={`${run.examples.length * run.candidates.length} expected across all models`} />
        <MetricCard label="Dataset examples" value={run.examples.length}  />
        <MetricCard label="Models compared" value={run.candidates.length}  />
      </ArcFrame>
      <section className="grid gap-3 md:grid-cols-3">
        {stats.map((row) => (
          <div key={row.key} className="rounded-xl border bg-card p-4">
            <div className="flex items-center gap-2">
              <span className="size-2.5 rounded-full" style={{ background: row.color }} />
              <span className="text-sm font-medium">{row.label}</span>
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              {row.candidate.provider} ·{" "}
              {
                run.results.filter(
                  (result) => candidateKey(result.candidate) === row.key,
                ).length
              }{" "}
              executions
            </div>
            <div className="mt-4 flex items-end justify-between">
              <div>
                <div className="text-2xl font-semibold">
                  <RollInText text={row.accuracy === null ? "—" : number(row.accuracy, "%")} duration={380} />
                </div>
                <div className="text-xs text-muted-foreground">accuracy</div>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <div>{row.cost === null ? "—" : number(row.cost, "€")} / question · model</div>
                <div>{row.latency === null ? "—" : `${Math.round(row.latency)} ms average`}</div>
              </div>
            </div>
          </div>
        ))}
      </section>
      <section className="grid gap-3 rounded-xl border bg-card p-5 text-sm md:grid-cols-4">
        <div><div className="text-xs text-muted-foreground">Base model</div><div className="mt-1 font-medium">{run.assistantModel.provider} / {run.assistantModel.modelId}</div></div>
        <div><div className="text-xs text-muted-foreground">Tools and MCP</div><div className="mt-1">Knowledge search only; external actions disabled</div></div>
        <div><div className="text-xs text-muted-foreground">Data and memory</div><div className="mt-1">Knowledge live · {run.examples.filter((example) => example.inputs.history?.length).length} cases with history · {run.examples.filter((example) => example.inputs.memory?.length).length} with memory</div></div>
        <div><div className="text-xs text-muted-foreground">Orchestration</div><div className="mt-1">Ciele Flow runtime · stage {run.stage}</div></div>
      </section>
      <section>
        <h2 className="text-base font-semibold"><RollInText text="Model comparison" /></h2>
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {METRICS.map((metric) => (
            <MetricChart key={metric.key} metric={metric} stats={stats} />
          ))}
        </div>
      </section>
      <EvaluationDistributions run={run} labels={labels} />
      <EvaluationLeaderboard run={run} labels={labels} />
      <EvaluationResultsTable run={run} questions={Object.fromEntries(dataset.examples.map(item => [item.id, item.inputs.question]))}
        selected={selected} onSelect={setSelected} />
      {selectedExample && (
        <section className="rounded-xl border bg-card p-5">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-base font-semibold">{selectedExample.inputs.question}</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {selectedExample.id}
              </p>
            </div>
            <CieleButton variant="ghost" size="sm"
              onClick={() => setSelected(null)}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Close
            </CieleButton>
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {selectedResults.map((result) => (
              <div
                key={candidateKey(result.candidate)}
                className="rounded-lg border p-4"
              >
                <h3 className="text-sm font-medium">
                  {result.candidate.modelId}
                </h3>
                {result.error ? (
                  <p className="mt-3 text-sm text-destructive">
                    {result.error}
                  </p>
                ) : (
                  <p className="mt-3 whitespace-pre-wrap text-sm">
                    {result.answer || "No text answer"}
                  </p>
                )}
                {result.sourceUrls.length > 0 && (
                  <div className="mt-4 space-y-1 border-t pt-3 text-xs">
                    <div className="font-medium">Sources</div>
                    {result.sourceUrls.map((url) => (
                      <div
                        key={url}
                        className="truncate text-muted-foreground"
                        title={url}
                      >
                        {url}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="mt-4 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
            <strong>Reference:</strong>{" "}
            {JSON.stringify(selectedExample.reference_outputs)}
          </div>
        </section>
      )}
      <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <Gauge className="mt-0.5 size-4 shrink-0" /> Accuracy checks reference_outputs. Autonomy = no fallback or error, independent of answer quality. Model telemetry excludes retrieval costs; reranker tokens are estimated.
      </p>
    </div>
  );
}
