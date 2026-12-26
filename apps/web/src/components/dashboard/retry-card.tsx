"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@agent-hub/ui";

export function RetryCard() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-col items-center gap-3 py-4 text-center">
      <p className="text-muted-foreground text-sm">Could not load this card.</p>
      <Button variant="outline" size="sm" loading={pending} onClick={() => startTransition(() => router.refresh())}>
        Try again
      </Button>
    </div>
  );
}
