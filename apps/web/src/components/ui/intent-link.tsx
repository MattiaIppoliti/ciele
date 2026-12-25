"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, type ComponentProps } from "react";
import { INTENT_DWELL_MS, warmHref } from "./intent-link-policy";

type PrefetchOptions = NonNullable<Parameters<ReturnType<typeof useRouter>["prefetch"]>[1]>;

/** `PrefetchKind.FULL`, spelled as its value: Next exports the enum as a type. */
const FULL = { kind: "full" } as PrefetchOptions;

/**
 * A `Link` that fetches the whole destination page when the pointer, a finger
 * or the keyboard reaches it, so the click finds the page already there.
 *
 * A plain `Link` to a dynamic route prefetches only as far as its
 * `loading.tsx`. The click then shows that skeleton, and React holds a
 * skeleton it has just shown for 300 ms before replacing it, however soon the
 * server answers: every console navigation took about 350 ms with the data
 * ready after 100. With the page in the cache no skeleton is shown at all.
 *
 * The cost is one page render on the server per link rested on, which is why
 * it waits `INTENT_DWELL_MS`: a pointer crossing the sidebar on its way
 * somewhere else asks for nothing. A press does not wait.
 *
 * The page may be up to `experimental.staleTimes.static` seconds old when it
 * is shown (next.config.ts). Pass `prefetch={false}` where many links come
 * into view at once and even their skeletons are not worth a request each;
 * intent still fetches the page.
 */
export function IntentLink({
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  onBlur,
  href,
  ...props
}: ComponentProps<typeof Link>) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancel = () => clearTimeout(timer.current);
  const warm = () => {
    cancel();
    const { pathname, search } = window.location;
    const path = warmHref(href, pathname + search, props.target);
    if (path) router.prefetch(path, FULL);
  };
  const warmSoon = () => {
    cancel();
    timer.current = setTimeout(warm, INTENT_DWELL_MS);
  };

  return (
    <Link
      {...props}
      href={href}
      onPointerEnter={(event) => {
        warmSoon();
        onPointerEnter?.(event);
      }}
      onPointerLeave={(event) => {
        cancel();
        onPointerLeave?.(event);
      }}
      onPointerDown={(event) => {
        if (event.button === 0) warm();
        onPointerDown?.(event);
      }}
      onFocus={(event) => {
        warmSoon();
        onFocus?.(event);
      }}
      onBlur={(event) => {
        cancel();
        onBlur?.(event);
      }}
    />
  );
}
