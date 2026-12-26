import { describe, expect, it } from "vitest";
import {
  CHAT_HISTORY,
  CHAT_MESSAGES,
  GLOBAL_VIEWS,
  IMPROVEMENT_LANES,
  MY_TASK_GROUPS,
  PROJECTS,
  TASKS,
  TREND_BOX,
  chatPerson,
  moveImprovement,
  nextView,
  trendPaths,
  type View,
} from "./preview-model";

describe("nextView", () => {
  it("advances through the global views and wraps around", () => {
    let view: View = { kind: "global", label: GLOBAL_VIEWS[0] };
    const seen = [view.kind === "global" ? view.label : "?"];
    for (let i = 0; i < GLOBAL_VIEWS.length; i++) {
      view = nextView(view);
      seen.push(view.kind === "global" ? view.label : "?");
    }
    // One step per view from the first view returns to the first view.
    expect(seen).toEqual([...GLOBAL_VIEWS, GLOBAL_VIEWS[0]]);
  });

  it("wraps from the last global view back to the first", () => {
    const last: View = { kind: "global", label: GLOBAL_VIEWS.at(-1)! };
    expect(nextView(last)).toEqual({ kind: "global", label: GLOBAL_VIEWS[0] });
  });

  it("resumes at the first global view from a setup view", () => {
    const setup: View = { kind: "setup", slug: "general" };
    expect(nextView(setup)).toEqual({ kind: "global", label: GLOBAL_VIEWS[0] });
  });
});

describe("trendPaths", () => {
  it("spans the whole box and closes the area on its floor", () => {
    const { line, area } = trendPaths([0, 50, 100]);
    expect(line).toBe("M0.0,120.0 L160.0,60.0 L320.0,0.0");
    expect(area).toBe(`${line} L${TREND_BOX.width},${TREND_BOX.height} L0,${TREND_BOX.height} Z`);
  });
});

describe("moveImprovement", () => {
  it("moves an item to the end of the target lane", () => {
    const [from, to] = IMPROVEMENT_LANES;
    const moved = moveImprovement(IMPROVEMENT_LANES, from.items[0].id, to.label);
    expect(moved[0].items).toEqual(from.items.slice(1));
    expect(moved[1].items).toEqual([...to.items, from.items[0]]);
  });

  it("changes nothing for the same lane, an unknown lane or an unknown item", () => {
    const { label, items } = IMPROVEMENT_LANES[0];
    expect(moveImprovement(IMPROVEMENT_LANES, items[0].id, label)).toBe(IMPROVEMENT_LANES);
    expect(moveImprovement(IMPROVEMENT_LANES, items[0].id, "Nowhere")).toBe(IMPROVEMENT_LANES);
    expect(moveImprovement(IMPROVEMENT_LANES, "IMP-0", IMPROVEMENT_LANES[1].label)).toBe(IMPROVEMENT_LANES);
  });
});

describe("mock data references", () => {
  it("names only people, projects and tasks that exist", () => {
    const people = [
      ...CHAT_MESSAGES.flatMap((m) => [m.from, ...(m.mention ? [m.mention] : []), ...(m.replies ?? []).map((r) => r.from)]),
      ...CHAT_HISTORY.map((entry) => entry.with),
      ...IMPROVEMENT_LANES.flatMap((lane) => lane.items.map((item) => item.assignee)),
      ...PROJECTS.map((project) => project.lead),
      ...TASKS.map((task) => task.assignee),
    ];
    for (const id of people) expect(() => chatPerson(id)).not.toThrow();
    const projects = PROJECTS.map((project) => project.key);
    for (const task of TASKS) expect(projects).toContain(task.project);
    const tasks = TASKS.map((task) => task.key);
    for (const key of MY_TASK_GROUPS.flatMap((group) => group.keys)) expect(tasks).toContain(key);
  });
});
