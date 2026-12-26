"use client";

import { useState } from "react";
import type { WorkDirectory } from "@ciele/ops";
import { getWorkContextAction } from "@/app/work-actions";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";

export interface WorkContext {
  directory: WorkDirectory;
  today: string;
  viewerId: string;
  canEdit: boolean;
}

/**
 * The work directory for a Task dialog opened outside a work page. Read the
 * first time `load` is called and kept, so a page that may never open one does
 * not read it. `load` answers whether the dialog can open.
 */
export function useWorkContext() {
  const [work, setWork] = useState<WorkContext | null>(null);
  const [loading, setLoading] = useState(false);
  async function load(): Promise<boolean> {
    if (work) return true;
    setLoading(true);
    const result = await attempt(getWorkContextAction);
    setLoading(false);
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    setWork(result.value);
    return true;
  }
  return { work, loading, load };
}
