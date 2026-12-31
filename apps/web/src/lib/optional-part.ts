/**
 * What a `next/dynamic` part becomes when its code cannot be fetched. Without
 * this a dropped connection reaches the error boundary and replaces the whole
 * page, for a part the visitor may not even have been looking at:
 *
 *   dynamic(() => import("./part").then((m) => m.Part).catch(nothing), { ssr: false })
 */
const Nothing = () => null;

export const nothing = () => Nothing;
