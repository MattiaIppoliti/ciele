"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { DATE_FORMAT_COOKIE, datesFor, type DateFormat, type Dates } from "@/lib/date-format";

const DateFormatContext = createContext<{ dateFormat: DateFormat; setDateFormat: (format: DateFormat) => void }>({
  dateFormat: "dmy-text",
  setDateFormat: () => {},
});

/** `initial` comes from the request's cookie, so server and browser agree. */
export function DateFormatProvider({ initial, children }: { initial: DateFormat; children: React.ReactNode }) {
  const router = useRouter();
  const [dateFormat, setState] = useState(initial);
  const setDateFormat = useCallback(
    (format: DateFormat) => {
      setState(format);
      document.cookie = `${DATE_FORMAT_COOKIE}=${format}; path=/; max-age=31536000; samesite=lax`;
      // For the dates a Server Component wrote.
      router.refresh();
    },
    [router]
  );
  const value = useMemo(() => ({ dateFormat, setDateFormat }), [dateFormat, setDateFormat]);
  return <DateFormatContext.Provider value={value}>{children}</DateFormatContext.Provider>;
}

export function useDateFormat() {
  return useContext(DateFormatContext);
}

/** Dates in the person's format. Outside the console: the default one. */
export function useDates(): Dates {
  return datesFor(useContext(DateFormatContext).dateFormat);
}
