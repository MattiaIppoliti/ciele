import type { Organization, OrganizationBrand, OrganizationBranding } from "./types";

/**
 * Organization branding: what emails, invitation pages and link previews wear.
 * Every reader goes through `parseBranding`, because an authorized Member can
 * write the raw jsonb over PostgREST and these values end up in email HTML.
 */

export type BrandingImageKind = "wide" | "social";

export const DEFAULT_BRANDING: OrganizationBranding = {
  enabled: false,
  wideLogoPath: null,
  socialImagePath: null,
  color: null,
  fallback: "initial",
};

/** Ready-made brand colors. White text reads on every one of them. */
export const BRAND_SWATCHES = [
  "#1D4ED8", "#0E7490", "#0F766E", "#15803D", "#B45309", "#B91C1C", "#BE185D", "#6D28D9",
] as const;

const HEX = /^#[0-9a-f]{6}$/i;
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

/** Whether a path is one Ciele's own uploader wrote for this Organization. */
export function isBrandingPath(path: string, organizationId: string, kind: BrandingImageKind): boolean {
  const prefix = `org/${organizationId}/branding/${kind}/`;
  return path.startsWith(prefix) && new RegExp(`^${UUID}\\.(png|jpg)$`).test(path.slice(prefix.length));
}

export function isBrandColor(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

export function parseBranding(raw: unknown, organizationId: string): OrganizationBranding {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_BRANDING;
  const value = raw as Record<string, unknown>;
  const image = (path: unknown, kind: BrandingImageKind) =>
    typeof path === "string" && isBrandingPath(path, organizationId, kind) ? path : null;
  return {
    enabled: value.enabled === true,
    wideLogoPath: image(value.wideLogoPath, "wide"),
    socialImagePath: image(value.socialImagePath, "social"),
    color: isBrandColor(value.color) ? value.color.toUpperCase() : null,
    fallback: value.fallback === "avatar" ? "avatar" : "initial",
  };
}

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** WCAG relative luminance of a `#RRGGBB` color. */
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Black or white, whichever reads better. One of the two always reaches 4.5:1. */
export function inkOn(hex: string): "#000000" | "#FFFFFF" {
  return contrastRatio(hex, "#FFFFFF") >= contrastRatio(hex, "#000000") ? "#FFFFFF" : "#000000";
}

/** What white text needs behind it (WCAG AA). */
export const WHITE_TEXT_CONTRAST = 4.5;

/** The same hue, darkened only as far as white text needs. */
export function darkenForWhiteText(hex: string): string {
  const base = channels(hex);
  for (let keep = 100; keep > 0; keep -= 2) {
    const shade = `#${base.map((channel) => Math.floor((channel * keep) / 100).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
    if (contrastRatio(shade, "#FFFFFF") >= WHITE_TEXT_CONTRAST) return shade;
  }
  return "#000000";
}

export function toOrganizationBrand(organization: Organization): OrganizationBrand {
  return {
    id: organization.id,
    name: organization.name,
    logoUrl: organization.logoUrl ?? null,
    branding: organization.branding ?? DEFAULT_BRANDING,
  };
}
