"use client";

import dynamic from "next/dynamic";
import { useRef } from "react";
import { useOnceInViewport } from "@/components/home/use-in-viewport";
import { nothing } from "@/lib/optional-part";

/* The coda picture on /features/teammates: a group thread where one message
   reaches two Teammates. Its own chunk, like the widget preview beside it: it
   pulls the real chat components (Thinking panel, markdown, shiki) that no
   other marketing page needs, so it is fetched as the thread comes near. */
const GroupChatDemo = dynamic(
  () => import("./group-chat-demo").then((module) => module.GroupChatDemo).catch(nothing),
  { ssr: false, loading: () => <div className="h-[820px]" /> }
);

export function GroupCoda() {
  const ref = useRef<HTMLDivElement>(null);
  const near = useOnceInViewport(ref, { rootMargin: "800px 0px" });
  return <div ref={ref}>{near ? <GroupChatDemo /> : <div className="h-[820px]" />}</div>;
}
