import { describe, expect, it } from "vitest";
import {
  TEAMMATE_GRANT_DOMAINS,
  TEAMMATE_ROUTINE_CAP,
  TEAMMATE_STARTER_CAP,
  capabilitiesForLadderRole,
  type TeammateActionCeiling,
} from "@agent-hub/core";
import { provisionTeammateOp, teammateActions } from "@ciele/ops";
import { grantableDomains } from "./grantable";
import { filledStarters } from "./starters";
import {
  EMPTY_TEAMMATE_FORM,
  ROUTINE_TEMPLATES,
  TEAMMATE_TEMPLATES,
  applyTemplate,
  isTyped,
  plannedRoutines,
  routineBlockedReason,
  routineTemplate,
  suggestedGrants,
  teammateTemplate,
  type GrantableDomains,
} from "./templates";

const ALL: GrantableDomains = { member: TEAMMATE_GRANT_DOMAINS, edit: TEAMMATE_GRANT_DOMAINS };
const NONE: GrantableDomains = { member: [], edit: [] };
const support = teammateTemplate("support-lead")!;
const keeper = teammateTemplate("knowledge-keeper")!;

describe("the shipped templates", () => {
  it("have one id each, and at least the seven of the gallery", () => {
    const ids = TEAMMATE_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      "support-lead", "knowledge-keeper", "sales-assistant", "project-coordinator", "onboarding-buddy", "copywriter", "analyst",
    ]);
  });

  it.each(TEAMMATE_TEMPLATES.map((template) => [template.id, template] as const))("%s is a create the operation accepts", (_id, template) => {
    const parsed = provisionTeammateOp.input.safeParse({
      ...template.persona,
      starters: filledStarters(template.starters),
      ...(template.grants ? { grants: template.grants.domains, ceiling: template.grants.ceiling } : {}),
      routines: plannedRoutines(applyTemplate(EMPTY_TEAMMATE_FORM, null, template, ALL)),
    });
    expect(parsed.error?.issues ?? []).toEqual([]);
    expect(template.starters.length).toBeLessThanOrEqual(TEAMMATE_STARTER_CAP);
    const words = template.persona.roleDescription.split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(60);
    expect(words).toBeLessThanOrEqual(120);
    for (const rule of ["Quote the source", "If the Library does not say", "Never invent a price, a promise or a policy"]) {
      expect(template.persona.roleDescription).toContain(rule);
    }
    // Plain sentences: no em dash, no en dash. And no way past a review.
    expect(JSON.stringify(template)).not.toMatch(/[\u2013\u2014]/);
    expect(suggestedGrants(template, ALL).approvalBypass).toBe(false);
  });

  it("keeps the Sales assistant read only", () => {
    expect(teammateTemplate("sales-assistant")?.grants).toEqual({ domains: ["inbox"], ceiling: "member" });
  });
});

describe("filling the form", () => {
  it("replaces another template's text and keeps what somebody typed", () => {
    const first = applyTemplate(EMPTY_TEAMMATE_FORM, null, support, ALL);
    expect(first).toMatchObject({ name: "Sam", governance: { domains: ["improvements", "inbox"], ceiling: "edit" } });
    expect(isTyped(first, support, ALL)).toBe(false);

    const typed = { ...first, name: "Berta", starters: ["My own line"] };
    expect(isTyped(typed, support, ALL)).toBe(true);
    const second = applyTemplate(typed, support, keeper, ALL);
    expect(second.name).toBe("Berta");
    expect(second.starters).toEqual(["My own line"]);
    expect(second.title).toBe("Knowledge keeper");
    expect(second.governance.domains).toEqual(["improvements", "knowledge"]);
  });

  it("goes back to empty by clearing only the template's own text", () => {
    const form = { ...applyTemplate(EMPTY_TEAMMATE_FORM, null, support, ALL), title: "Night shift" };
    expect(applyTemplate(form, support, null, ALL)).toEqual({ ...EMPTY_TEAMMATE_FORM, title: "Night shift" });
  });

  it("keeps actions somebody chose, whatever order they ticked them in", () => {
    const form = applyTemplate(EMPTY_TEAMMATE_FORM, null, support, ALL);
    const reordered = { ...form, governance: { ...form.governance, domains: [...form.governance.domains].reverse() } };
    expect(applyTemplate(reordered, support, null, ALL).governance.domains).toEqual([]);
    const chosen = { ...form, governance: { ...form.governance, domains: ["tasks" as const] } };
    expect(applyTemplate(chosen, support, keeper, ALL).governance.domains).toEqual(["tasks"]);
  });

  it("ticks only what this Member may grant", () => {
    const noInbox: GrantableDomains = { member: ["improvements"], edit: ["improvements"] };
    expect(suggestedGrants(support, noInbox).domains).toEqual(["improvements"]);
    expect(suggestedGrants(support, NONE)).toEqual(EMPTY_TEAMMATE_FORM.governance);
  });
});

describe("what a Member may grant", () => {
  const without = (missing: string) => ({
    role: "admin" as const,
    capabilities: capabilitiesForLadderRole("admin").filter((capability) => capability !== missing),
  });

  it("is everything for an Owner, nothing for an Editor", () => {
    expect(grantableDomains({ role: "owner", capabilities: capabilitiesForLadderRole("owner") })).toEqual(ALL);
    const editor = { role: "editor" as const, capabilities: capabilitiesForLadderRole("editor") };
    expect(grantableDomains(editor)).toEqual({ member: [], edit: [] });
  });

  it("drops the domain whose Capability a custom Role does not hold", () => {
    const admin = grantableDomains(without("knowledge:edit"));
    const has = (ceiling: TeammateActionCeiling) => admin[ceiling].includes("knowledge");
    expect([has("member"), has("edit")]).toEqual([true, false]);
    expect(admin.edit).toContain("inbox");
  });
});

describe("the ready Routines", () => {
  // The operation each instruction tells the Teammate to run.
  const RUNS: Record<string, string> = {
    "weekly-digest": "inbox.conversations.digest",
    "daily-triage": "improvements.triage_feedback",
    "knowledge-gaps": "improvements.gaps",
    "overdue-tasks": "tasks.overdue",
  };

  it.each(ROUTINE_TEMPLATES.map((template) => [template.id, template] as const))("%s is offered its operation by what it says it needs", (id, template) => {
    const offered = (ceiling: TeammateActionCeiling, grants = template.needs.domains) =>
      teammateActions({ id: "t", name: "T", ceiling, grants, approvalBypass: false }).map((spec) => spec.operation.name);
    expect(offered(template.needs.ceiling)).toContain(RUNS[id]);
    expect(offered(template.needs.ceiling, [])).not.toContain(RUNS[id]);
    if (template.needs.ceiling === "edit") expect(offered("member")).not.toContain(RUNS[id]);
    expect(JSON.stringify(template)).not.toMatch(/[\u2013\u2014]/);
  });

  it("are covered by the actions of every template that offers them", () => {
    for (const template of TEAMMATE_TEMPLATES) {
      const form = applyTemplate(EMPTY_TEAMMATE_FORM, null, template, ALL);
      expect(form.routines.map((routine) => routine.templateId)).toEqual(template.routineIds);
      expect(plannedRoutines(form)).toHaveLength(template.routineIds.length);
      expect(template.routineIds.length).toBeLessThanOrEqual(TEAMMATE_ROUTINE_CAP);
    }
  });

  it("say what is missing", () => {
    const triage = routineTemplate("daily-triage")!;
    expect(routineBlockedReason(triage, { domains: [], ceiling: "member" })).toBe("Needs Improvements and Read and change");
    expect(routineBlockedReason(triage, { domains: ["improvements"], ceiling: "edit" })).toBeNull();
    expect(routineBlockedReason(routineTemplate("weekly-digest")!, { domains: ["tasks"], ceiling: "edit" })).toBe("Needs Inbox");
  });

  it("save only what is ticked, written and allowed", () => {
    const form = applyTemplate(EMPTY_TEAMMATE_FORM, null, support, ALL);
    const [digest, triage] = form.routines;
    expect(plannedRoutines({ ...form, routines: [{ ...digest, wanted: false }, triage] })).toEqual([
      { instruction: triage.instruction, cadence: "daily", hour: 7 },
    ]);
    expect(plannedRoutines({ ...form, routines: [{ ...digest, instruction: "  " }] })).toEqual([]);
    expect(plannedRoutines({ ...form, governance: EMPTY_TEAMMATE_FORM.governance })).toEqual([]);
  });

  it("follow the template until somebody changes one", () => {
    const form = applyTemplate(EMPTY_TEAMMATE_FORM, null, support, ALL);
    expect(applyTemplate(form, support, keeper, ALL).routines.map((r) => r.templateId)).toEqual(["knowledge-gaps"]);
    const changed = { ...form, routines: form.routines.map((r) => ({ ...r, hour: 5 })) };
    expect(isTyped(changed, support, ALL)).toBe(true);
    expect(applyTemplate(changed, support, keeper, ALL).routines).toEqual(changed.routines);
  });
});
