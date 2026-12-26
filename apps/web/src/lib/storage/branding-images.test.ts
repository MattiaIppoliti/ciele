import { describe, expect, it } from "vitest";
import { brandingImageProblem, readImageInfo, uploadBrandingImage } from "./branding-images";

const png = (width: number, height: number) => {
  const bytes = new Uint8Array(24);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 13);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};
/** An APP0 segment first, as real files have, then the frame header. */
const jpg = (width: number, height: number) =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc2, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3]);

describe("branding images", () => {
  it("reads the size from the file itself", () => {
    expect(readImageInfo(png(1200, 624))).toEqual({ type: "png", width: 1200, height: 624 });
    expect(readImageInfo(jpg(800, 300))).toEqual({ type: "jpg", width: 800, height: 300 });
  });

  it("refuses an SVG, a cut-off header and an empty file", () => {
    expect(readImageInfo(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg' onload='x()'/>"))).toBeNull();
    expect(readImageInfo(png(10, 10).slice(0, 20))).toBeNull();
    expect(readImageInfo(jpg(800, 300).slice(0, 12))).toBeNull();
    expect(readImageInfo(new Uint8Array())).toBeNull();
  });

  it.each([
    ["wide", 232, 48, false],
    ["wide", 232, 47, true],
    ["wide", 100, 100, true],
    ["social", 500, 260, false],
    ["social", 499, 260, true],
    ["social", 1200, 5000, true],
  ] as const)("holds a %s image to its size (%i x %i)", (kind, width, height, refused) => {
    expect(brandingImageProblem(kind, { type: "png", width, height }) !== null).toBe(refused);
  });

  it("goes by the bytes, whatever the file calls itself, and says so without storage", async () => {
    const form = (bytes: Uint8Array<ArrayBuffer>) => {
      const data = new FormData();
      data.set("file", new File([bytes], "logo.png", { type: "image/png" }));
      return data;
    };
    const input = { organizationId: "o1", kind: "wide" as const };
    expect(await uploadBrandingImage(null, form(new TextEncoder().encode("<svg/>")), input)).toEqual({ error: "Choose a PNG or JPEG image" });
    expect((await uploadBrandingImage(null, form(png(300, 60)), input)).error).toMatch(/storage/);
  });
});
