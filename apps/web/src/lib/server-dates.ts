import "server-only";
import { cookies } from "next/headers";
import { DATE_FORMAT_COOKIE, datesFor, parseDateFormat, type DateFormat, type Dates } from "@/lib/date-format";

export async function readDateFormat(): Promise<DateFormat> {
  return parseDateFormat((await cookies()).get(DATE_FORMAT_COOKIE)?.value);
}

/** The person's date format, for a Server Component. Clients use `useDates()`. */
export async function serverDates(): Promise<Dates> {
  return datesFor(await readDateFormat());
}
