import { cookies } from "next/headers";
import { parseStartPage, START_PAGE_COOKIE, START_PAGES, type StartPage } from "@/lib/start-page";

export async function readStartPage(): Promise<StartPage> {
  return parseStartPage((await cookies()).get(START_PAGE_COOKIE)?.value);
}

/**
 * Where a Server Action sends the person: `path`, or the start page for `/`.
 * Next answers an action's redirect with the page already rendered, under the
 * address the action named, so `/` would show the start page at the wrong one.
 */
export async function resolveHome(path = "/"): Promise<string> {
  return path === "/" ? START_PAGES[await readStartPage()].path : path;
}
