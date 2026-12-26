"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { TriageOptions } from "@ciele/ops";
import { listTriageOptionsAction } from "@/app/(admin)/inbox/triage-actions";
import { WorkDirectoryProvider } from "@/components/work/work-directory";
import { attempt } from "@/lib/work/attempt";

/**
 * Who can be assigned and which Labels exist, for the Assistants on screen.
 * `initial` names people at once; the assignable list arrives with the read.
 */
export function useTriageOptions(
  assistantIds: readonly string[],
  initial: TriageOptions,
  onOptions: (options: TriageOptions) => void
) {
  const [loaded, setLoaded] = useState<{ key: string; options: TriageOptions } | null>(null);
  const [version, setVersion] = useState(0);
  const key = [...new Set(assistantIds)].sort().slice(0, 20).join(" ");
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    void attempt(() => listTriageOptionsAction(key.split(" "))).then((result) => {
      if (cancelled || !result.ok) return;
      setLoaded({ key, options: result.value });
      onOptions(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, [key, version, onOptions]);
  const ready = loaded?.key === key;
  return {
    options: ready ? loaded.options : initial,
    ready,
    /** After a Label is created in a picker, which the options do not know yet. */
    reload: () => setVersion((current) => current + 1),
  };
}

/** The Task pickers read a work directory; the Inbox fills the parts they use. */
export function TriageDirectory({
  options,
  viewerId,
  canCreateLabels,
  children,
}: {
  options: TriageOptions;
  viewerId: string;
  canCreateLabels: boolean;
  children: ReactNode;
}) {
  return (
    <WorkDirectoryProvider
      directory={{
        people: options.people.map((person) => ({ ...person, assignable: options.assignableIds.includes(person.userId) })),
        labels: options.labels,
        teammates: [],
        projects: [],
        favorites: [],
      }}
      today=""
      viewerId={viewerId}
      canEdit={canCreateLabels}
    >
      {children}
    </WorkDirectoryProvider>
  );
}
