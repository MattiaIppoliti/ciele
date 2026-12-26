import type { AlertType, UsageResource } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { reportError } from "@agent-hub/diagnostics";
import type { ProviderHealthEvent } from "./engine";
import type { UsageWindowName } from "./ee";

/**
 * Keyed operational-health signals, the one home for the raise-on-unhealthy /
 * auto-resolve-on-recovery Alert idiom every runtime producer uses.
 *
 * `alertKeys` is the registry of sourceKey namespaces: producers construct
 * keys only through it, so two producers can never collide on a prefix and
 * the full key vocabulary is greppable in one place. The key formats are
 * persisted in live alerts, never change an existing format, or open alerts
 * stop auto-resolving.
 */
export const alertKeys = {
  /** Embedding-provider failure while indexing an assistant's knowledge. */
  embedding: (assistantId: string) => `embedding:${assistantId}`,
  /** A website Source's crawl lifecycle (crawl failed / recovered). */
  websiteSource: (sourceId: string) => `website-source:${sourceId}`,
  /** A non-website Source's ingestion lifecycle. */
  ingestSource: (sourceId: string) => `ingest-source:${sourceId}`,
  /** Federated provider auth health, per provider+credential kind. */
  provider: (provider: string, credentialKind: string) =>
    `provider:${provider}:${credentialKind}`,
  /** Daily AI budget ceiling, per organization. */
  budget: (organizationId: string) => `budget:${organizationId}`,
  /**
   * One unattended Routine's health (#772). Per routine, not per Teammate: a
   * Teammate with a broken nightly triage and a working weekly digest should
   * show one banner, and it should clear when that one starts working again.
   */
  routine: (routineId: string) => `routine:${routineId}`,
  /**
   * Plan-cap ladder (EE metering enforcement, #442/#507): one key per
   * (organization, metered resource, window), so a scraping warning and an AI
   * block are separate banners that resolve independently. The single-key
   * `plan-cap:<org>` format this replaces never reached production, nothing
   * ever wrote the caps table, so no cap alert could have been raised.
   */
  planCap: (
    organizationId: string,
    resource: UsageResource,
    window: UsageWindowName
  ) => `plan-cap:${organizationId}:${resource}:${window}`,
  /** Flow trust-tier demotions (flow trust ledger). */
  flowTrust: (flowId: string) => `flow-trust:${flowId}`,
  /**
   * The pre-flight's nightly drift replay (#953). One key for the platform,
   * raised on the Organizations its owners belong to: a threshold is a fact
   * about the decision model, not about any tenant.
   */
  preflightDrift: () => "preflight-drift",
  /** A Flow started by internal events: its last run failed. */
  eventFlow: (flowId: string) => `event-flow:${flowId}`,
  /** The same Flow ran too often and skipped events. */
  eventFlowLimit: (flowId: string) => `event-flow-limit:${flowId}`,
  /** An Assistant's email address got more mail than its limits allow. */
  inboundEmail: (addressId: string) => `inbound-email:${addressId}`,
  /** Standing-goal verification failures. */
  goal: (goalId: string) => `goal:${goalId}`,
  /**
   * The knowledge search's rerank stage (ADR-0025), per organization. Raised
   * only after repeated fail-open searches, cleared by the next reranked one.
   */
  rerank: (organizationId: string) => `rerank:${organizationId}`,
  /**
   * Memory extraction, per Source (#930). One key for the Source rather than
   * one per Document: a crawl that cannot extract usually cannot extract any
   * page, and forty banners saying so is a worse signal than one saying
   * "twelve Documents". Clears when none of its Documents is failed.
   */
  memoryExtraction: (sourceId: string) => `memory-extraction:${sourceId}`,
  /** One Application Import's synchronization lifecycle. */
  applicationImport: (importId: string) => `application-import:${importId}`,
  /** One Application Connection's authorization lifecycle. */
  applicationConnection: (connectionId: string) =>
    `application-connection:${connectionId}`,
  /** A Slack event whose reply failed or has an uncertain delivery outcome. */
  slackMention: (jobId: string) => `slack-mention:${jobId}`,
  /**
   * One workspace channel enabled on more than one Organization (#857). Raised
   * on every Organization involved, because RLS hides the other row from each
   * of them; cleared once a mention there resolves to exactly one.
   */
  slackChannelConflict: (teamId: string, channel: string) =>
    `slack-channel-conflict:${teamId}:${channel}`,
  /**
   * One security-detection finding (#801, CYB-19): rule + the subject it
   * fired on, so a still-firing rule updates one Alert in place and two
   * subjects never share a banner. Raise-only, the detections never send a
   * healthy signal: security evidence must not clear itself.
   */
  securityDetection: (rule: string, subject: string) =>
    `security-detection:${rule}:${subject}`,
} as const;

export type HealthSignal =
  | { key: string; healthy: true }
  | {
      key: string;
      healthy: false;
      alert: { type: AlertType; title: string; detail: string };
    };

/**
 * The unhealthy→raise / healthy→auto-resolve state machine, best-effort by
 * construction: alerting must never break the operation that reports it, so
 * failures are logged (under `logLabel`) and swallowed here, callers never
 * wrap this in their own try/catch.
 */
export async function signalHealth(
  db: Db,
  organizationId: string,
  signal: HealthSignal,
  logLabel = "runtime"
): Promise<void> {
  try {
    if (signal.healthy) {
      await db.resolveAlertsByKey(organizationId, signal.key);
    } else {
      await db.raiseAlert(organizationId, {
        ...signal.alert,
        sourceKey: signal.key,
      });
    }
  } catch (error) {
    reportError(`${logLabel}.alert.persist`, error, { organizationId });
  }
}

/**
 * Federated-provider auth health as a keyed signal: a failed answer raises a
 * per-(provider, credential kind) Alert, a later success auto-resolves it.
 */
export async function recordProviderHealth(input: {
  db: Db;
  organizationId: string;
  assistantTitle: string;
  event: ProviderHealthEvent;
}): Promise<void> {
  const key = alertKeys.provider(input.event.provider, input.event.credentialKind);
  await signalHealth(
    input.db,
    input.organizationId,
    input.event.ok
      ? { key, healthy: true }
      : {
          key,
          healthy: false,
          alert: {
            type: "provider",
            title:
              input.event.provider === "google"
                ? "Google Vertex federated auth failed"
                : "Federated provider auth failed",
            detail: `${input.assistantTitle} failed to answer using ${input.event.provider} ${input.event.credentialKind}. ${input.event.detail ?? "Check the provider connection in Settings > AI."}`,
          },
        },
    "provider-health"
  );
}
