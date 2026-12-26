import { afterEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({
  revalidatePath,
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (read: () => unknown) => read,
}));

const { invalidatePublication, invalidatePublicationFromRoute } = await import("./widget-db");

afterEach(() => {
  vi.unstubAllEnvs();
  revalidatePath.mockClear();
});

describe("publishing", () => {
  // Without Supabase the page read the Publication past the tagged cache, so
  // the tag expires nothing and the page kept saying that there is no chat.
  it.each([
    ["the console", invalidatePublication],
    ["the API", invalidatePublicationFromRoute],
  ])("from %s expires the Widget page when there is no Supabase", (_, invalidate) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    invalidate("a1");
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith("/widget/a1");
  });

  it("leaves it to the Publication tag otherwise", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    invalidatePublication("a1");
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
