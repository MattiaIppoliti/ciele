import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizationBrand } from "@agent-hub/core";
import { brandMemberEmail, renderBrandedEmail } from "./email-layout";

describe("renderBrandedEmail", () => {
  const base = {
    preheader: "One click and you are on the list.",
    heading: "Confirm your subscription",
    paragraphs: ["First line.", "Second line."],
  };

  it("renders the wordmark, the heading and every paragraph", () => {
    const html = renderBrandedEmail(base);
    expect(html).toContain(">Ciele</a>");
    expect(html).toContain("Confirm your subscription");
    expect(html).toContain("First line.");
    expect(html).toContain("Second line.");
  });

  it("hides the preheader from the body while leaving it in the source", () => {
    const html = renderBrandedEmail(base);
    expect(html).toContain("One click and you are on the list.");
    expect(html).toContain("display:none;max-height:0");
  });

  it("omits the button and the URL fallback when there is no CTA", () => {
    const html = renderBrandedEmail(base);
    expect(html).not.toContain("Or paste this into your browser");
    expect(html).not.toContain("border-radius:999px");
  });

  it("repeats the CTA URL as text so a client that strips buttons is not a dead end", () => {
    const html = renderBrandedEmail({
      ...base,
      cta: { label: "Confirm subscription", url: "https://ciele.app/x?token=a&b=c" },
      showUrlFallback: true,
    });
    // Once in the button href, once in the fallback href, once as its text.
    expect(html.split("https://ciele.app/x?token=a&amp;b=c")).toHaveLength(4);
    expect(html).toContain("Or paste this into your browser");
  });

  it("escapes a URL and a label rather than pasting them into the markup", () => {
    const html = renderBrandedEmail({
      ...base,
      heading: 'Hello "<script>"',
      cta: { label: "<b>go</b>", url: 'https://x.test/"><script>alert(1)</script>' },
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;go&lt;/b&gt;");
  });

  it("declares both colour schemes so a dark client does not invert it by force", () => {
    const html = renderBrandedEmail(base);
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(html).toContain("prefers-color-scheme: dark");
  });
});

describe("brandMemberEmail", () => {
  const message = { to: "ada@example.test", subject: "WEB-12 was assigned to you", body: "Ada assigned it.\n\nOpen it: https://x.test/t" };
  const content = { text: "Ada assigned it.", cta: { label: "Open the task", url: "https://x.test/t" } };
  const wide = "org/o1/branding/wide/a.png";
  const brand = (over: Partial<OrganizationBrand["branding"]> = {}, logoUrl: string | null = null): OrganizationBrand => ({
    id: "o1",
    name: 'Acme "&" <b>',
    logoUrl,
    branding: { enabled: true, wideLogoPath: null, socialImagePath: null, color: "#FACC15", fallback: "initial", ...over },
  });

  afterEach(() => vi.unstubAllEnvs());

  it("leaves the message alone while branding is off or unread", () => {
    expect(brandMemberEmail(message, null, content)).toBe(message);
    expect(brandMemberEmail(message, brand({ enabled: false }), content)).toBe(message);
  });

  it("adds HTML in the brand and keeps the subject and text part", () => {
    const { html, ...rest } = brandMemberEmail(message, brand(), content);
    expect(rest).toEqual(message);
    expect(html).toContain("border-top:4px solid #FACC15");
    expect(html).toContain("color:#000000"); // black reads better on yellow
    expect(html).toContain("Sent with Ciele");
    expect(html).toContain("Acme &quot;&amp;&quot; &lt;b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("shows only an image a recipient can load", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:8000");
    expect(brandMemberEmail(message, brand({ wideLogoPath: wide }, "data:image/png;base64,x"), content).html).not.toContain("<img");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://files.example.test");
    expect(brandMemberEmail(message, brand({ wideLogoPath: wide }), content).html).toContain(
      `src="https://files.example.test/storage/v1/object/public/public-assets/${wide}"`
    );
  });
});
