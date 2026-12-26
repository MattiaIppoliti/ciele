"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { START_PAGE_COOKIE, START_PAGES, type StartPage } from "@/lib/start-page";

const StartPageContext = createContext<{ startPage: StartPage; setStartPage: (page: StartPage) => void }>({
  startPage: "assistants",
  setStartPage: () => {},
});

/** `initial` comes from the request's cookie, so server and browser agree. */
export function StartPageProvider({ initial, children }: { initial: StartPage; children: React.ReactNode }) {
  const [startPage, setState] = useState(initial);
  const setStartPage = useCallback((page: StartPage) => {
    setState(page);
    document.cookie = `${START_PAGE_COOKIE}=${page}; path=/; max-age=31536000; samesite=lax`;
  }, []);
  const value = useMemo(() => ({ startPage, setStartPage }), [startPage, setStartPage]);
  return <StartPageContext.Provider value={value}>{children}</StartPageContext.Provider>;
}

export function useStartPage() {
  return useContext(StartPageContext);
}

/** Where Home leads. */
export function useHomePath(): string {
  return START_PAGES[useStartPage().startPage].path;
}
