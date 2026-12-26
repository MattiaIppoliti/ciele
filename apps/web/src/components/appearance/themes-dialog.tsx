"use client";

import type { ReactNode } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@agent-hub/ui";
import { ColorPicker, DensityPicker, ModePicker } from "@/components/appearance/appearance-pickers";
import { useAppearance, useTheme } from "@/components/theme-provider";
import { DEFAULT_APPEARANCE } from "@/lib/appearance/preferences";

const ROWS = ["themeColor", "density"] as const;

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** The look of the console in one place, from the profile menu and Find. Changes apply as they are picked. */
export default function ThemesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { theme, setTheme } = useTheme();
  const { appearance, resetAppearance } = useAppearance();
  const isDefault = theme === "system" && ROWS.every((name) => appearance[name] === DEFAULT_APPEARANCE[name]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Themes</DialogTitle>
          <DialogDescription>Changes apply at once in this browser.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-6">
          <Row title="Theme">
            <ModePicker />
          </Row>
          <Row title="Theme color">
            <ColorPicker />
          </Row>
          {/* Density has no effect on a phone or by touch. */}
          <div className="hidden lg:block">
            <Row title="Density">
              <DensityPicker />
            </Row>
          </div>
        </DialogBody>
        <DialogFooter className="sm:justify-between">
          <Button
            variant="ghost"
            disabled={isDefault}
            onClick={() => {
              setTheme("system");
              resetAppearance(ROWS);
            }}
          >
            Reset to defaults
          </Button>
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
