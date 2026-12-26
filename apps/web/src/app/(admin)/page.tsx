import { redirect } from "next/navigation";
import { resolveHome } from "@/lib/server-start-page";

/**
 * The console's address has no page of its own: it opens the start page. A page
 * load is answered by the middleware, for the reason above its `MOVED_PAGES`;
 * this is what a client navigation gets.
 */
export default async function ConsoleRoot() {
  redirect(await resolveHome());
}
