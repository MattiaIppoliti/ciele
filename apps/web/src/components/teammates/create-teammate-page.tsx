"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { TeammateVisibility } from "@agent-hub/core";
import { Badge, Button, Input, Label } from "@agent-hub/ui";
import { Plus, Shuffle } from "lucide-react";
import { provisionTeammateAction, updateTeammateAction } from "@/app/(admin)/teammates/actions";
import { useTopBarFormActions } from "@/components/settings/form-actions";
import { SectionTimeline, TimelineSection } from "@/components/settings/section-timeline";
import { useSetTopBarSlot } from "@/components/shell/top-bar-slots";
import { KnowledgeScopePicker } from "@/components/teammates/knowledge-scope-picker";
import { useLeaveGuard } from "@/components/teammates/leave-guard";
import { ProjectSection } from "@/components/teammates/project-section";
import { RoutineSchedule } from "@/components/teammates/routine-schedule";
import { StartersField } from "@/components/teammates/starters-field";
import { TeammateAvatar } from "@/components/teammates/teammate-avatar";
import { TeammateGrantsPicker } from "@/components/teammates/teammate-grants-picker";
import type { CollectionOption } from "@/components/teammates/teammates-client";
import { VisibilityPicker } from "@/components/teammates/visibility-picker";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { SectionHeading } from "@/components/ui/section-heading";
import { TemplateGrid, TemplateTile } from "@/components/ui/template-tile";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";
import { actionErrorMessage } from "@/lib/action-error";
import type { ScopeSource } from "@/lib/teammates/knowledge-scope";
import { scheduleLine } from "@/lib/teammates/routine-copy";
import { filledStarters } from "@/lib/teammates/starters";
import {
  EMPTY_TEAMMATE_FORM,
  TEAMMATE_TEMPLATES,
  applyTemplate,
  isTyped,
  plannedRoutines,
  routineBlockedReason,
  routineTemplate,
  suggestedGrants,
  teammateTemplate,
  type GrantableDomains,
  type RoutineDraft,
  type TeammateForm,
  type TeammateTemplate,
} from "@/lib/teammates/templates";
import { toast } from "@/lib/toast";

const ROLE_LIMIT = 10000;

/** What the template brings this Member, and nothing they could not use. */
function TemplateBadges({ template, grantable }: { template: TeammateTemplate; grantable: GrantableDomains }) {
  const suggested = suggestedGrants(template, grantable);
  const actions = suggested.domains.length;
  if (!actions) return null;
  const routines = template.routineIds.filter((id) => {
    const routine = routineTemplate(id);
    return routine && !routineBlockedReason(routine, suggested);
  }).length;
  return (
    <span className="mt-2 flex flex-wrap gap-1.5">
      <Badge variant="outline" className="text-muted-foreground">
        {actions} {actions === 1 ? "action" : "actions"}
      </Badge>
      {routines > 0 && (
        <Badge variant="outline" className="text-muted-foreground">
          {routines} {routines === 1 ? "routine" : "routines"}
        </Badge>
      )}
    </span>
  );
}

/** The template's Routines: tick, read, change. Nothing here writes. */
function RoutineDrafts({ form, onChange }: { form: TeammateForm; onChange: (next: RoutineDraft[]) => void }) {
  return (
    <div className="space-y-3">
      {form.routines.map((draft) => {
        const template = routineTemplate(draft.templateId);
        if (!template) return null;
        const needs = routineBlockedReason(template, form.governance);
        const on = draft.wanted && !needs;
        const change = (next: Partial<RoutineDraft>) =>
          onChange(form.routines.map((row) => (row.templateId === draft.templateId ? { ...row, ...next } : row)));
        return (
          <div key={draft.templateId} className="space-y-3 rounded-lg border p-3">
            <label className={`flex items-start gap-3 ${needs ? "cursor-not-allowed" : "cursor-pointer"}`}>
              <Checkbox
                className="mt-0.5"
                checked={on}
                disabled={Boolean(needs)}
                onCheckedChange={(checked) => change({ wanted: checked === true })}
              />
              <span className="space-y-0.5">
                <span className="block text-sm font-medium">{template.title}</span>
                <span className="text-muted-foreground block text-xs">
                  {needs ? `${needs} under Actions.` : scheduleLine(draft)}
                </span>
              </span>
            </label>
            {on && (
              <>
                <Textarea
                  value={draft.instruction}
                  rows={4}
                  aria-label={`Instruction of ${template.title}`}
                  onChange={(event) => change({ instruction: event.target.value.slice(0, 2000) })}
                />
                <RoutineSchedule cadence={draft.cadence} hour={draft.hour} onChange={change} />
              </>
            )}
          </div>
        );
      })}
      <p className="text-muted-foreground text-sm">
        Routines run without you and use your Organization&apos;s AI credits. The result appears in your own
        chat with this Teammate.
      </p>
    </div>
  );
}

export function CreateTeammatePage({
  collections,
  sources,
  sourcesTruncated,
  projects,
  avatarSeed: firstSeed,
  canGrant,
  grantable,
}: {
  collections: CollectionOption[];
  /** The Library items the new Teammate's scope can name one at a time. */
  sources: ScopeSource[];
  sourcesTruncated: boolean;
  /** Live Projects the new Teammate can attach to right away (#771). */
  projects: { id: string; name: string }[];
  /** Drawn on the server, so the first paint and hydration show one face. */
  avatarSeed: string;
  canGrant: boolean;
  grantable: GrantableDomains;
}) {
  const router = useRouter();
  const onClose = () => router.push("/teammates");
  const setSlot = useSetTopBarSlot();
  useEffect(() => {
    setSlot("title", <span>Teammates › New AI Teammate</span>);
    return () => setSlot("title", null);
  }, [setSlot]);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [form, setForm] = useState<TeammateForm>(EMPTY_TEAMMATE_FORM);
  const [avatarSeed, setAvatarSeed] = useState(firstSeed);
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<TeammateVisibility>("org");
  const [projectId, setProjectId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const { name, title, roleDescription, starters, governance } = form;
  const patch = (next: Partial<TeammateForm>) => setForm((current) => ({ ...current, ...next }));

  const template = teammateTemplate(templateId);
  const typed = isTyped(form, template, grantable);
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const { leave } = useUnsavedChanges({
    dirty: typed,
    saving: isPending,
    confirmDelete,
    description: "This teammate has not been created yet.",
  });
  useLeaveGuard(typed, leave);

  function pick(next: TeammateTemplate | null) {
    setTemplateId(next?.id ?? null);
    setForm(applyTemplate(form, template, next, grantable));
  }

  function handleCreate() {
    if (!name.trim()) {
      toast.error("Your teammate needs a name");
      return;
    }
    startTransition(async () => {
      try {
        const opening = filledStarters(starters);
        const routines = canGrant ? plannedRoutines(form) : [];
        const { teammate, partial } = await provisionTeammateAction({
          name: name.trim(),
          title: title.trim(),
          roleDescription,
          avatarSeed,
          visibility,
          collectionIds,
          sourceIds,
          ...(opening.length ? { starters: opening } : {}),
          // Nothing asked for is nothing sent: an Editor's create must not be
          // reported as half done over a permission they never requested.
          ...(canGrant && governance.domains.length
            ? {
                grants: governance.domains,
                ceiling: governance.ceiling,
                approvalBypass: governance.approvalBypass,
              }
            : {}),
          ...(routines.length ? { routines } : {}),
        });
        // A second write rather than a field on the create operation: the
        // attach is the same patch Configure makes. From here on the Teammate
        // exists, so a failure leaves the page too, or a retry makes a second.
        const attached =
          !projectId ||
          (await updateTeammateAction(teammate.id, { projectId }).then(
            () => true,
            () => false
          ));
        setForm(EMPTY_TEAMMATE_FORM);
        if (partial || !attached) {
          toast.warning(
            partial
              ? `${teammate.name} was created, but some actions or Routines were not saved. Check them below.`
              : `${teammate.name} was created, but its Project was not attached. Select it below.`
          );
          router.push(`/teammates/${teammate.id}/settings`);
          return;
        }
        toast.success(`${teammate.name} is ready`);
        router.push(`/teammates/${teammate.id}`);
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not create the teammate"));
      }
    });
  }

  const formActions = useTopBarFormActions({
    dirty: Boolean(name.trim()),
    saving: isPending,
    saveLabel: "Create teammate",
    cancelAlwaysEnabled: true,
    onSave: handleCreate,
    onCancel: () => leave(onClose),
  });
  const noKnowledge = collectionIds.length + sourceIds.length === 0;

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl px-5 py-6 sm:px-8 sm:py-10">
        <SectionHeading title="New AI Teammate" />
        <div className="pt-10 pb-24">
          <SectionTimeline>
            <TimelineSection title="Start from a template" boxed>
              <p className="text-muted-foreground text-sm">
                A template fills in the form. Nothing is created until you select Create teammate.
              </p>
              <TemplateGrid label="Teammate templates">
                <TemplateTile
                  name="Empty teammate"
                  summary="Write the role yourself."
                  icon={Plus}
                  selected={template === null}
                  onSelect={() => pick(null)}
                />
                {TEAMMATE_TEMPLATES.map((option) => (
                  <TemplateTile
                    key={option.id}
                    name={option.name}
                    summary={option.summary}
                    icon={option.icon}
                    meta={canGrant && <TemplateBadges template={option} grantable={grantable} />}
                    selected={template?.id === option.id}
                    onSelect={() => pick(option)}
                  />
                ))}
              </TemplateGrid>
            </TimelineSection>

            <TimelineSection title="Identity" boxed>
              <div className="flex items-center gap-4">
                <TeammateAvatar teammate={{ id: "new", name, avatarSeed }} className="size-12" />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setAvatarSeed(`${firstSeed}-${Date.now()}`)}
                >
                  <Shuffle className="size-4" /> Change colour
                </Button>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="teammate-name">
                    Name <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="teammate-name"
                    value={name}
                    placeholder="Nora"
                    onChange={(e) => patch({ name: e.target.value.slice(0, 120) })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="teammate-title">Title</Label>
                  <Input
                    id="teammate-title"
                    value={title}
                    placeholder="Support Copywriter"
                    onChange={(e) => patch({ title: e.target.value.slice(0, 120) })}
                  />
                </div>
              </div>
            </TimelineSection>

            <TimelineSection title="Standing role" boxed>
              <div className="space-y-2">
                <Label htmlFor="teammate-role" className="sr-only">
                  Standing role
                </Label>
                <Textarea
                  id="teammate-role"
                  value={roleDescription}
                  onChange={(e) => patch({ roleDescription: e.target.value.slice(0, ROLE_LIMIT) })}
                  placeholder="What is this teammate for? Write it the way you would brief a new colleague."
                  rows={6}
                />
                <p className="text-muted-foreground text-sm">
                  Changes apply from the next message. No publishing needed.
                </p>
              </div>
            </TimelineSection>

            <TimelineSection title="Knowledge" boxed>
              {template && noKnowledge && (
                <p role="status" className="text-sm">
                  Select the knowledge this Teammate needs. Without it, it answers from its role only.
                </p>
              )}
              <KnowledgeScopePicker
                collections={collections}
                sources={sources}
                sourcesTruncated={sourcesTruncated}
                collectionIds={collectionIds}
                sourceIds={sourceIds}
                onCollectionsChange={setCollectionIds}
                onSourcesChange={setSourceIds}
              />
            </TimelineSection>

            <TimelineSection title="Starters" boxed>
              <StartersField value={starters} onChange={(next) => patch({ starters: next })} />
            </TimelineSection>

            <TimelineSection title="Actions" boxed>
              {canGrant ? (
                <>
                  {suggestedGrants(template, grantable).domains.length > 0 && (
                    <p className="text-sm">
                      Suggested by the template. Clear what you do not want to allow.
                    </p>
                  )}
                  <TeammateGrantsPicker
                    value={governance}
                    onChange={(next) => patch({ governance: next })}
                    canGrant
                    grantable={grantable}
                  />
                </>
              ) : (
                <p className="text-muted-foreground text-sm">
                  This Teammate can answer questions. An admin can allow actions later in Configure.
                </p>
              )}
            </TimelineSection>

            <TimelineSection title="Routines" boxed>
              {canGrant && form.routines.length > 0 ? (
                <RoutineDrafts form={form} onChange={(routines) => patch({ routines })} />
              ) : (
                <p className="text-muted-foreground text-sm">
                  Add Routines in Configure after you create the Teammate.
                </p>
              )}
            </TimelineSection>

            <TimelineSection title="Project" boxed>
              <ProjectSection projects={projects} value={projectId} onChange={setProjectId} canEdit />
            </TimelineSection>

            <TimelineSection title="Access" boxed>
              <VisibilityPicker value={visibility} onChange={setVisibility} />
            </TimelineSection>
          </SectionTimeline>
          <div className="flex justify-end border-t pt-6">{formActions}</div>
        </div>
      </div>
      {confirmDeleteModal}
    </div>
  );
}
