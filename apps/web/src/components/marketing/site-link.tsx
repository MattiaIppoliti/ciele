import type { ComponentProps } from "react";
import type Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";

/**
 * A link on the public site. A plain `Link` fetches its page, and the scripts
 * that page needs, as soon as it is on screen: the header and hero alone made
 * the first visit download several other pages while this one was starting.
 * Here nothing is fetched until a pointer, a finger or the focus reaches the
 * link, which is still before the click.
 */
export function SiteLink(props: ComponentProps<typeof Link>) {
  return <IntentLink prefetch={false} {...props} />;
}
