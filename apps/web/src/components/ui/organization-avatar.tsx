import { inkOn, type OrganizationBranding } from "@agent-hub/core";
import { GeneratedAvatar } from "@/components/ui/generated-avatar";
import { cn } from "@/lib/utils";

/** An Organization's round mark: its logo, or the stand-in it chose in Branding. */
export function OrganizationAvatar({
  id,
  name,
  logoUrl,
  branding,
  size = "size-7",
  className,
}: {
  id: string;
  name: string;
  logoUrl?: string | null;
  branding?: Pick<OrganizationBranding, "color" | "fallback">;
  size?: string;
  className?: string;
}) {
  if (logoUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={logoUrl} alt="" className={cn(size, "shrink-0 rounded-full object-cover", className)} />;
  }
  if (branding?.fallback === "avatar") return <GeneratedAvatar seed={id} size={size} className={className} />;
  const color = branding?.color;
  return (
    <span
      style={color ? { backgroundColor: color, color: inkOn(color) } : undefined}
      className={cn(
        "bg-primary text-primary-foreground flex shrink-0 items-center justify-center rounded-full text-xs font-semibold",
        size,
        className
      )}
    >
      {name.slice(0, 1).toUpperCase() || "?"}
    </span>
  );
}
