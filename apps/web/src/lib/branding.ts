import { revalidateTag, unstable_cache } from "next/cache";
import type { Metadata } from "next";
import type { OrganizationBrand } from "@agent-hub/core";
import { isSupabaseConfigured, publicAssetUrl } from "@agent-hub/db";
import { getWidgetDb } from "@/lib/widget-db";

/**
 * An Organization's look for the pages people outside the console see. Live,
 * not part of a Publication, so a change needs no republish; the tag is what
 * makes it show at once.
 */

const brandTag = (organizationId: string) => `branding:${organizationId}`;

/** The brand when it is switched on, null when Ciele's own look applies. */
export async function getActiveBrand(organizationId: string): Promise<OrganizationBrand | null> {
  const read = () => getWidgetDb().getOrganizationBrand(organizationId);
  // A page must render without its branding, never fail for it.
  const brand = await (isSupabaseConfigured()
    ? unstable_cache(read, ["branding", organizationId], { revalidate: 60 * 60, tags: [brandTag(organizationId)] })()
    : read()
  ).catch(() => null);
  return brand?.branding.enabled ? brand : null;
}

export async function getActiveInviteBrand(token: string): Promise<OrganizationBrand | null> {
  const brand = await getWidgetDb().getInviteBrand(token).catch(() => null);
  return brand?.branding.enabled ? brand : null;
}

/** Best effort, like the Publication's: outside a request scope Next throws. */
export function expireBrand(organizationId: string) {
  try {
    revalidateTag(brandTag(organizationId), { expire: 0 });
  } catch {
    // outside a Next request scope
  }
}

/** The logo a page shows: the wide one, else the square one, else none. */
export function brandLogoUrl(brand: OrganizationBrand): string | null {
  const { wideLogoPath } = brand.branding;
  return (wideLogoPath && publicAssetUrl(wideLogoPath)) || brand.logoUrl;
}

/** What a chat app shows for a shared link. Next replaces `openGraph` and
 * `twitter` whole, so both are spelled out, and no image means no image. */
export function brandedLinkMetadata(brand: OrganizationBrand, page: { title: string; description: string }): Metadata {
  const { socialImagePath } = brand.branding;
  const image = socialImagePath ? publicAssetUrl(socialImagePath) : null;
  const images = image ? [image] : [];
  return {
    ...page,
    openGraph: { type: "website", siteName: brand.name, ...page, images },
    twitter: { card: image ? "summary_large_image" : "summary", ...page, images },
  };
}
