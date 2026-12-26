import { getFlowOp } from "@ciele/ops";
import { notFound } from "next/navigation";
import { FlowBuilder } from "@/components/assistant/flow-builder";
import { requirePageMember, requireAssistantPageAccess } from "@/lib/authz";
import { loadFlowBuilderCatalogue } from "@/lib/flow-builder-catalogue";
import { copyFlowSeed, seedFromInput, type FlowSeed } from "@/lib/flow-seed";
import { flowTemplate } from "@/lib/flow-templates";
import { runPageOperation } from "@/lib/operations";
import { can } from "@/lib/rbac";
import { getAssistantCached } from "../get-assistant";

/** What a new Flow starts from, when not empty: the gallery's two query params. */
export type NewFlowSource = { template: string } | { from: string };

/** Says where the open draft came from and what its checks cannot say. */
function StartNotice({ title, notes }: { title: string; notes: readonly string[] }) {
  return (
    <div className="bg-muted/40 mt-3 rounded-lg border px-3 py-2 text-sm">
      <p className="font-medium break-words">{title}</p>
      {notes.map((note) => (
        <p key={note} className="text-muted-foreground mt-1">
          {note}
        </p>
      ))}
    </div>
  );
}

/** Shared deep implementation behind the new-Flow and edit-Flow routes. */
export async function FlowBuilderPage({
  assistantId,
  flowId,
  source,
}: {
  assistantId: string;
  flowId: string | null;
  source?: NewFlowSource;
}) {
  const { db, reads, session } = await requirePageMember();
  const { access } = await requireAssistantPageAccess(assistantId);
  const assistant = await getAssistantCached(assistantId);
  if (!assistant) notFound();

  // The catalogue is shared with the Flows Agent route (#838), so what the
  // builder offers and what the agent is told are one read.
  const [
    { flows, helpDesks, faqs, connections },
    assistants,
    trust,
    providerConnections,
    personalSubscriptionsAllowed,
  ] = await Promise.all([
    loadFlowBuilderCatalogue(db, assistant, session.userId),
    reads.assistantShellSummaries(),
    db.listFlowTrust(assistantId),
    db.listProviderConnections(assistant.organizationId),
    db.getPersonalAiSubscriptionsAllowed(assistant.organizationId),
  ]);
  // What the Flows Agent's turn runs on (ADR-0007): the Organization's
  // connections, or this Member's own subscription once the Owner has allowed
  // those. Whether the Member actually holds one is only known at turn time
  // (it needs the request's host), so the opt-in is the honest floor: with it
  // off and no connection, no turn can succeed and the composer says so.
  const agentProviderReady = providerConnections.length > 0 || personalSubscriptionsAllowed;
  const flow = flowId ? (flows.find((candidate) => candidate.id === flowId) ?? null) : null;
  if (flowId && !flow) notFound();
  const otherAssistants = assistants
    .filter((candidate) => candidate.id !== assistantId)
    .map((candidate) => ({ id: candidate.id, title: candidate.title }));

  // The starting point is resolved here, not in the browser, so the builder's
  // bundle carries neither the templates nor the copy rules.
  let seed: FlowSeed | undefined;
  let notice: { title: string; notes: string[] } | undefined;
  if (source && "template" in source) {
    const template = flowTemplate(source.template);
    if (!template) notFound();
    seed = seedFromInput(`template:${template.id}`, template.flow);
    notice = { title: `Started from the template ${template.name}.`, notes: template.notes };
  } else if (source) {
    const original = await runPageOperation(getFlowOp, { id: source.from });
    if (original.builtIn || original.isDefault) notFound();
    const copy = copyFlowSeed(original, {
      assistantId,
      helpDesks,
      faqs,
      connections,
      assistants: otherAssistants,
    });
    seed = copy.seed;
    const owner = assistants.find((candidate) => candidate.id === original.assistantId);
    notice = {
      title: `Copied from ${original.name}${owner ? ` in ${owner.title}` : ""}.`,
      notes: copy.needsCredentials
        ? ["Enter the credentials, headers and query values again. They are not copied."]
        : [],
    };
  }

  // No width wrapper here: the builder's form rendering centres itself, and
  // its canvas rendering is full-bleed (#837).
  return (
    <FlowBuilder
      // Another starting point is another draft, so the builder starts over.
      key={seed?.key}
      assistantId={assistantId}
      flow={flow}
      seed={seed}
      notice={notice && <StartNotice {...notice} />}
      memberId={session.userId}
      canEdit={can(access, "flows:edit")}
      assistants={otherAssistants}
      helpDesks={helpDesks}
      faqs={faqs}
      connections={connections}
      trust={flow ? (trust.find((entry) => entry.flowId === flow.id) ?? null) : null}
      agentProviderReady={agentProviderReady}
    />
  );
}
