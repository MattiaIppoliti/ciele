import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_BRANDING } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { createAssistantOp } from "./assistants";
import type { OperationContext } from "./operation";
import { updateOrganizationOp } from "./organization";

const ctx = { organizationId: DEMO_ORG.id, userId: DEMO_MEMBER.userId, role: "owner", db: getMockDb() } as OperationContext;
const wide = `org/${DEMO_ORG.id}/branding/wide/0b7c1d2e-3f40-4a51-8b62-7c839d0e1f23.png`;

afterEach(() => getMockDb().updateOrganization(DEMO_ORG.id, { branding: DEFAULT_BRANDING }));

describe("Organization branding", () => {
  it("merges a partial change over what is stored", async () => {
    await updateOrganizationOp.run(ctx, { branding: { enabled: true, wideLogoPath: wide } });
    const after = await updateOrganizationOp.run(ctx, { branding: { color: "#1D4ED8" } });
    expect(after.branding).toMatchObject({ enabled: true, wideLogoPath: wide, color: "#1D4ED8" });
    expect((await updateOrganizationOp.run(ctx, { name: DEMO_ORG.name })).branding?.enabled).toBe(true);
  });

  it("refuses an image it did not store for this Organization", async () => {
    for (const path of ["https://evil.example/pixel.png", wide.replace(DEMO_ORG.id, "other-org"), wide.replace("/wide/", "/social/")]) {
      await expect(updateOrganizationOp.run(ctx, { branding: { wideLogoPath: path } })).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(updateOrganizationOp.input.safeParse({ branding: { color: "red" } }).success).toBe(false);
    expect(updateOrganizationOp.input.safeParse({ branding: { logo: "x" } }).success).toBe(false);
  });

  it("starts a new Assistant in the brand color, readable and only while on", async () => {
    await updateOrganizationOp.run(ctx, { branding: { enabled: false, color: "#FACC15" } });
    expect((await createAssistantOp.run(ctx, { title: "Plain" })).style).toEqual({});
    await updateOrganizationOp.run(ctx, { branding: { enabled: true } });
    const branded = await createAssistantOp.run(ctx, { title: "Branded" });
    expect(branded.style.brandColor).toMatch(/^#[0-9A-F]{6}$/);
    expect(branded.style.brandColor).not.toBe("#FACC15");
  });
});
