import type { SupabaseClient } from "@supabase/supabase-js";
import type { BrandingImageKind } from "@agent-hub/core";
import { PUBLIC_ASSETS_BUCKET } from "@/lib/storage/assets";

/**
 * The wide logo and the social image. Mail and preview clients vary, so only
 * PNG and JPEG, decided by the file's own signature: a renamed SVG on the
 * public storage origin could run script when opened. A replaced image is
 * never deleted, because mail already sent points at it.
 */

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 4096;

export interface ImageInfo {
  type: "png" | "jpg";
  width: number;
  height: number;
}

/** Type and size read from the header, null for anything else or cut short. */
export function readImageInfo(bytes: Uint8Array): ImageInfo | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
    return { type: "png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  // Walk the JPEG segments to the frame header, which carries the size.
  for (let at = 2; at + 9 <= bytes.length; ) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { type: "jpg", height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    const length = view.getUint16(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

export function brandingImageProblem(kind: BrandingImageKind, info: ImageInfo | null): string | null {
  if (!info || info.width < 1 || info.height < 1) return "Choose a PNG or JPEG image";
  if (info.width > MAX_SIDE || info.height > MAX_SIDE) return `The image must be at most ${MAX_SIDE} pixels on each side`;
  if (kind === "wide" && (info.height < 48 || info.width <= info.height)) {
    return "The wide logo must be at least 48 pixels tall and wider than it is tall";
  }
  if (kind === "social" && (info.width < 500 || info.height < 260 || info.width <= info.height)) {
    return "The social image must be at least 500 x 260 pixels and in landscape format";
  }
  return null;
}

export async function uploadBrandingImage(
  client: SupabaseClient | null,
  formData: FormData,
  input: { organizationId: string; kind: BrandingImageKind }
): Promise<{ path: string; publicUrl: string; error?: undefined } | { error: string }> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose an image file" };
  if (file.size > MAX_BYTES) return { error: "Image is too large, the maximum supported size is 2 MB" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info = readImageInfo(bytes);
  const problem = brandingImageProblem(input.kind, info);
  if (problem || !info) return { error: problem ?? "Choose a PNG or JPEG image" };
  if (!client) return { error: "File storage isn't set up. Contact your administrator." };
  const path = `org/${input.organizationId}/branding/${input.kind}/${crypto.randomUUID()}.${info.type}`;
  const bucket = client.storage.from(PUBLIC_ASSETS_BUCKET);
  const { error } = await bucket.upload(path, bytes, {
    cacheControl: "31536000",
    contentType: info.type === "png" ? "image/png" : "image/jpeg",
    upsert: false,
  });
  if (error) throw error;
  return { path, publicUrl: bucket.getPublicUrl(path).data.publicUrl };
}
