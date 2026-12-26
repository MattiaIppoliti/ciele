"use client";

import { useState } from "react";
import { inkOn } from "@agent-hub/core";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** What people outside the console would see, drawn from the unsaved form. */
export function BrandingPreview({ name, enabled, color, logoUrl, socialImageUrl }: {
  name: string;
  enabled: boolean;
  color: string | null;
  logoUrl: string | null;
  socialImageUrl: string | null;
}) {
  const [tab, setTab] = useState("email");
  return (
    <figure className="space-y-3">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Preview">
          <TabsTrigger value="email">Email</TabsTrigger>
          <TabsTrigger value="link">Shared link</TabsTrigger>
        </TabsList>
        {/* Mail and chat apps draw these on white, whatever the console's theme. */}
        <TabsContent value="email" className="pt-3">
          <div
            className="light text-foreground space-y-3 rounded-xl border bg-white p-5"
            style={color ? { borderTop: `4px solid ${color}` } : undefined}
          >
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoUrl} alt={name} className="h-9 w-auto max-w-full object-contain object-left" />
            ) : (
              <p className="truncate font-semibold">{name}</p>
            )}
            <p className="text-sm font-semibold">WEB-12 was assigned to you</p>
            <p className="text-muted-foreground text-sm">Ada assigned WEB-12 to you.</p>
            <span
              className="bg-primary text-primary-foreground inline-block rounded-full px-4 py-2 text-xs font-medium"
              style={color ? { backgroundColor: color, color: inkOn(color) } : undefined}
            >
              Open the task
            </span>
            <p className="text-muted-foreground text-xs">Sent with Ciele</p>
          </div>
        </TabsContent>
        <TabsContent value="link" className="pt-3">
          <div className="light text-foreground overflow-hidden rounded-xl border bg-white">
            {socialImageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={socialImageUrl} alt="" className="aspect-[1.91/1] w-full object-cover" />
            )}
            <div className="space-y-1 p-4">
              <p className="text-muted-foreground truncate text-xs">{name}</p>
              <p className="text-sm font-semibold">Join {name}</p>
              <p className="text-muted-foreground text-sm">You have been invited to join this organization on Ciele.</p>
            </div>
          </div>
        </TabsContent>
      </Tabs>
      <figcaption className="text-muted-foreground text-xs">
        {enabled ? "Preview with your changes." : "Branding is off, so people outside the console see the Ciele defaults."}
      </figcaption>
    </figure>
  );
}
