/**
 * Filters that live in the address bar, so a reload or a copied link lands on
 * the same view. A flat record of strings, compared against its defaults:
 * only what differs is written, which keeps an unfiltered page at a bare URL
 * and lets a default that moves (the rolling 30-day window) keep moving.
 */

/** A flat filter object: every field a string. Interfaces qualify too. */
type FilterRecord<T> = { [K in keyof T]: string };

/** What a page gets from Next.js, or a URLSearchParams. */
export type SearchParamsLike =
  | URLSearchParams
  | Record<string, string | string[] | undefined>;

/** One parameter's value; a repeated key reads as its first value. */
export function readSearchParam(params: SearchParamsLike, key: string): string | undefined {
  if (params instanceof URLSearchParams) return params.get(key) ?? undefined;
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The defaults with every known key the URL carries laid over them. Keys the
 * defaults do not have are ignored, and a key listed in `allowed` keeps its
 * default unless the URL value is one of the allowed ones, so a hand-edited
 * link cannot put an impossible value into a typed filter.
 */
export function filtersFromSearchParams<T extends FilterRecord<T>>(
  params: SearchParamsLike,
  defaults: T,
  allowed: { [K in keyof T]?: readonly string[] } = {},
): T {
  const result: Record<string, string> = { ...defaults };
  for (const key of Object.keys(defaults) as Array<keyof T & string>) {
    const value = readSearchParam(params, key);
    if (value === undefined) continue;
    const options = allowed[key];
    if (options && !options.includes(value)) continue;
    result[key] = value;
  }
  return result as T;
}

/**
 * `base` with the filter keys rewritten: set where the value differs from its
 * default, removed where it does not. Every other parameter is kept.
 */
export function withFilterParams<T extends FilterRecord<T>>(
  base: URLSearchParams,
  values: T,
  defaults: T,
): URLSearchParams {
  const next = new URLSearchParams(base);
  for (const key of Object.keys(defaults) as Array<keyof T & string>) {
    const value = values[key];
    if (value && value !== defaults[key]) next.set(key, value);
    else next.delete(key);
  }
  return next;
}

/**
 * The current address with the filters written in. A view whose rows the server
 * filters hands this to `router.replace`: the router then holds the new address
 * and asks the server for it in one step, while `replaceFilterParams` followed
 * by `router.refresh()` asks for the address from before the write.
 */
export function filterHref<T extends FilterRecord<T>>(
  location: Pick<Location, "pathname" | "search" | "hash">,
  values: T,
  defaults: T,
): string {
  const query = withFilterParams(new URLSearchParams(location.search), values, defaults).toString();
  return `${location.pathname}${query ? `?${query}` : ""}${location.hash}`;
}

/**
 * Write the filters into the current URL without a navigation. replaceState,
 * not the router: the page already holds the rows, and a router push would
 * refetch the server component to learn nothing new.
 *
 * The router does not see this write. The call hands `history.state` back,
 * which carries Next's own marker, and Next re-reads the URL only for a
 * history call that does not carry it. So `useSearchParams` and the router's
 * own URL keep the address from before the write. Two things follow for a
 * caller. It holds the value in its own state and never reads it back through
 * `useSearchParams`. And a later `router.refresh()`, a server action's
 * included, asks the server for the old address and puts it back in the
 * address bar, which is why the Notifications view writes its open row again
 * after every fresh list. A view whose URL is its only copy of the state
 * writes with a `null` state instead, as `writeDateView` does. A view the
 * server filters navigates to `filterHref` instead, as Improvements does.
 *
 * Left this way on purpose. A `null` state turns every write into a router
 * transition and a second history call, and Inbox and Assistants write on
 * each keystroke of their search, against Safari's limit of 100 history calls
 * in 30 seconds.
 */
export function replaceFilterParams<T extends FilterRecord<T>>(
  values: T,
  defaults: T,
): void {
  const current = new URLSearchParams(window.location.search);
  if (withFilterParams(current, values, defaults).toString() === current.toString()) return;
  window.history.replaceState(window.history.state, "", filterHref(window.location, values, defaults));
}

/**
 * Run `write` once the filters have been still for 300 ms, or at the next
 * click if that comes first. A `router.replace` that fired after a click on a
 * link would cancel the page the person just asked for; written before it, the
 * link wins. Returns the cancel.
 */
export function whenFiltersSettle(
  write: () => void,
  target: Pick<EventTarget, "addEventListener" | "removeEventListener"> = window,
): () => void {
  const cancel = () => {
    clearTimeout(timer);
    target.removeEventListener("click", run, { capture: true });
  };
  const run = () => {
    cancel();
    write();
  };
  const timer = setTimeout(run, 300);
  target.addEventListener("click", run, { capture: true });
  return cancel;
}
