import type { ApplicationProvider } from "@agent-hub/core";
import { APP_BRAND_PATHS } from "./app-brand-paths";
import { cn } from "@/lib/utils";

/** Official application marks, shared by Knowledge and marketing. */
export interface AppBrand {
  label: string;
  /** The brand's own colour, used as the tile ground. */
  color: string;
  /** Foreground on that ground. Slack's aubergine and Drive's green need white. */
  onColor: string;
}

export const APP_BRANDS: Record<ApplicationProvider, AppBrand> = {
  salesforce: {
    label: "Salesforce",
    color: "#00A1E0",
    onColor: "#FFFFFF",
  },
  servicenow: {
    label: "ServiceNow",
    color: "#62D84E",
    onColor: "#0B1F12",
  },
  slack: {
    label: "Slack",
    color: "#4A154B",
    onColor: "#FFFFFF",
  },
  onedrive: {
    label: "OneDrive",
    color: "#0078D4",
    onColor: "#FFFFFF",
  },
  google_drive: {
    label: "Google Drive",
    color: "#1FA463",
    onColor: "#FFFFFF",
  },
  sharepoint: {
    label: "SharePoint",
    color: "#0078D4",
    onColor: "#FFFFFF",
  },
  confluence: {
    label: "Confluence",
    color: "#1868DB",
    onColor: "#FFFFFF",
  },
  notion: {
    label: "Notion",
    color: "#000000",
    onColor: "#FFFFFF",
  },
  zendesk: {
    label: "Zendesk",
    color: "#03363D",
    onColor: "#FFFFFF",
  },
  microsoft_teams: {
    label: "Microsoft Teams",
    color: "#6264A7",
    onColor: "#FFFFFF",
  },
  box: {
    label: "Box",
    color: "#0061D5",
    onColor: "#FFFFFF",
  },
  dropbox: {
    label: "Dropbox",
    color: "#0061FF",
    onColor: "#FFFFFF",
  },
  jira: {
    label: "Jira",
    color: "#1868DB",
    onColor: "#FFFFFF",
  },
  dynamics365: {
    label: "Dynamics 365",
    color: "#0B53CE",
    onColor: "#FFFFFF",
  },
  freshservice: {
    label: "Freshservice",
    color: "#0387FF",
    onColor: "#FFFFFF",
  },
  sap_successfactors: {
    label: "SAP SuccessFactors",
    color: "#0070F2",
    onColor: "#FFFFFF",
  },
  sap_s4hana: {
    label: "SAP S/4HANA",
    color: "#0070F2",
    onColor: "#FFFFFF",
  },
  hubspot: {
    label: "HubSpot",
    color: "#FF5C35",
    onColor: "#FFFFFF",
  },
  freshdesk: {
    label: "Freshdesk",
    color: "#00AC4C",
    onColor: "#FFFFFF",
  },
  intercom: {
    label: "Intercom",
    color: "#111111",
    onColor: "#FFFFFF",
  },
  topdesk: {
    label: "TOPdesk",
    color: "#E65038",
    onColor: "#FFFFFF",
  },
  zoho_desk: {
    label: "Zoho Desk",
    color: "#226DB4",
    onColor: "#FFFFFF",
  },
  github: {
    label: "GitHub",
    color: "#181717",
    onColor: "#FFFFFF",
  },
  gitlab: {
    label: "GitLab",
    color: "#FC6D26",
    onColor: "#FFFFFF",
  },
  guru: {
    label: "Guru",
    color: "#000000",
    onColor: "#FFFFFF",
  },
  // Not a knowledge source (#841): the Human review sender. Branded so the
  // Applications list and the Flow Builder draw it the same way, but kept out
  // of APP_BRAND_ORDER, which is the import catalogue.
  microsoft_mail: {
    label: "Microsoft 365 mail",
    color: "#0078D4",
    onColor: "#FFFFFF",
  },
};

/** Every provider, in the order both surfaces list them. */
export const APP_BRAND_ORDER: ApplicationProvider[] = [
  "salesforce",
  "servicenow",
  "slack",
  "onedrive",
  "google_drive",
  "sharepoint",
  "confluence",
  "notion",
  "zendesk",
  "microsoft_teams",
  "box",
  "dropbox",
  "jira",
  "dynamics365",
  "freshservice",
  "sap_successfactors",
  "sap_s4hana",
  "hubspot",
  "freshdesk",
  "intercom",
  "topdesk",
  "zoho_desk",
  "github",
  "gitlab",
  "guru",
];

/** Marks that simple-icons does not carry, from the vendors' own logo files. */
const PATHS: Partial<Record<ApplicationProvider, string>> = {
  ...APP_BRAND_PATHS,
  sap_successfactors: APP_BRAND_PATHS.sap_s4hana,
  freshdesk:
    "M10.0959 8.96499C10.0882 8.95728 10.0801 8.95027 10.0724 8.94291C10.0833 8.94291 10.0938 8.94362 10.1046 8.94362C10.9185 8.94362 11.6555 8.61556 12.1914 8.08423C11.6559 7.55326 10.9188 7.22485 10.1046 7.22485C10.0938 7.22485 10.0833 7.22556 10.0724 7.22556C10.0801 7.21784 10.0882 7.21084 10.0959 7.20348C10.6714 6.62798 10.9605 5.8748 10.9637 5.12056C10.2094 5.12372 9.45625 5.41287 8.88076 5.98836C8.87305 5.99607 8.86604 6.00413 8.85868 6.01184C8.85868 6.00097 8.85938 5.99046 8.85938 5.97959C8.85938 5.16578 8.53098 4.42871 8 3.89283C7.46902 4.42836 7.14062 5.16543 7.14062 5.97959C7.14062 5.99046 7.14132 6.00097 7.14132 6.01184C7.13361 6.00413 7.1266 5.99607 7.11924 5.98836C6.54375 5.41287 5.79056 5.12372 5.03633 5.12056C5.03948 5.8748 5.32863 6.62798 5.90412 7.20348C5.91183 7.21119 5.91989 7.2182 5.9276 7.22556C5.91674 7.22556 5.90622 7.22485 5.89536 7.22485C5.08154 7.22485 4.34448 7.55326 3.80859 8.08423C4.34413 8.61521 5.08119 8.94362 5.89536 8.94362C5.90622 8.94362 5.91674 8.94291 5.9276 8.94291C5.91989 8.95027 5.91183 8.95728 5.90412 8.96499C5.32863 9.54048 5.03948 10.2937 5.03633 11.0479C5.79056 11.0448 6.54375 10.7556 7.11924 10.1801C7.12695 10.1724 7.13396 10.1643 7.14132 10.1566C7.14132 10.1675 7.14062 10.178 7.14062 10.1889C7.14062 11.0027 7.46902 11.7398 8 12.2756C8.53098 11.7401 8.85938 11.003 8.85938 10.1889C8.85938 10.178 8.85868 10.1675 8.85868 10.1566C8.86639 10.1643 8.8734 10.1724 8.88076 10.1801C9.45625 10.7556 10.2094 11.0448 10.9637 11.0479C10.9605 10.2937 10.6714 9.54048 10.0959 8.96499Z",
  guru:
    "M34.032 39.245a8.6 8.6 0 0 1-5.118.293c-3.988-1.084-6.883-4.739-6.883-8.718a8.82 8.82 0 0 1 2.624-6.433c1.637-1.624 3.837-2.553 6.143-2.594h.084c4.207.046 6.875 3.223 6.896 3.253a1.05 1.05 0 0 0 .705.382 1.04 1.04 0 0 0 .768-.229c.215-.176.353-.429.382-.705a1.04 1.04 0 0 0-.229-.768c-.133-.163-3.288-3.969-8.498-4.026a11 11 0 0 0-10.167 6.878c-.544 1.346-.816 2.786-.801 4.237 0 4.909 3.546 9.428 8.433 10.74a9.89 9.89 0 0 0 2.575.331c1.295-.004 2.58-.234 3.795-.68 3.22-1.176 6.362-4.272 6.249-7.861-.734.529-1.501 1.01-2.296 1.442-.621 1.984-2.586 3.703-4.663 4.459zm7.905-10.903a16.61 16.61 0 0 1-2.264 1.955c-1.399-1.356-3.627-2.012-5.24-2.012-1.317 0-2.329.347-3.001 1.027a2.77 2.77 0 0 0-.603.934c-.136.349-.199.722-.186 1.096.022 1.423 1.044 2.963 3.839 3.025 1.559.038 3.082-.466 4.416-1.149a14.63 14.63 0 0 0 1.898-1.158c.964-.677 1.86-1.446 2.676-2.296.189-.204.289-.474.278-.752s-.131-.54-.335-.728a1.05 1.05 0 0 0-1.48.057h.003zm-7.409 3.933c-.813-.019-1.778-.201-1.792-.965a.69.69 0 0 1 .187-.542c.149-.152.542-.404 1.51-.404 1.195.035 2.355.411 3.342 1.084a7.06 7.06 0 0 1-3.248.827z",
  servicenow:
    "m102.8 5.762c-4.2 0-7.5 3.3-7.5 7.5 0 2.2 0.9 4.2 2.3 5.6 0.5 0.5 1.4 0.5 2 0.1 0.8-0.7 2-1.1 3.2-1.1 1.3 0 2.3 0.4 3.2 1.1 0.6 0.5 1.4 0.4 2-0.2 1.4-1.4 2.3-3.3 2.3-5.5-0.1-4.1-3.4-7.5-7.5-7.5m-0.1 11.4c-2.3 0-3.8-1.7-3.8-3.8s1.5-3.8 3.8-3.8 3.8 1.7 3.8 3.8-1.5 3.8-3.8 3.8",
  freshservice:
    "M8.37834 7.70625V3.89283H8.21225C7.68915 6.06423 5.97999 7.77338 3.80859 8.29613V8.46222H7.62201V12.2756H7.7881C8.3112 10.1042 10.02 8.39508 12.1914 7.87234V7.70625H8.37799H8.37834Z",
};
const VIEW_BOXES: Partial<Record<ApplicationProvider, string>> = {
  servicenow: "95 5 16 15",
  freshservice: "3 3 10 10",
  jira: "3 3 18 18",
  confluence: "3 3 18 18",
  freshdesk: "3 3 10 10",
  guru: "15 13 34 34",
};

/**
 * Marks whose vendor draws them in more than one colour. The vendor's own file,
 * unmodified, with no tile behind it: flattened to one colour it is another mark.
 */
const FILES: Partial<Record<ApplicationProvider, string>> = {
  onedrive: "/brands/onedrive.svg",
  sharepoint: "/brands/sharepoint.svg",
  microsoft_teams: "/brands/microsoft-teams.svg",
  microsoft_mail: "/brands/outlook.svg",
  topdesk: "/brands/topdesk.svg",
};

/**
 * One provider's tile. `size` is a Tailwind size class, so the same component
 * serves a 40px row in the console and a 24px chip in the marketing shot.
 */
export function AppBrandMark({
  provider,
  size = "size-10",
  className,
}: {
  provider: ApplicationProvider;
  size?: string;
  className?: string;
}) {
  const brand = APP_BRANDS[provider];
  const file = FILES[provider];
  if (file) {
    return (
      <span className={cn("flex shrink-0 items-center justify-center", size, className)} aria-hidden>
        {/* eslint-disable-next-line @next/next/no-img-element -- a static SVG gains nothing from the optimizer */}
        <img src={file} alt="" className="size-[90%] object-contain" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg",
        size,
        className
      )}
      style={{ backgroundColor: brand.color, color: brand.onColor }}
      // The label is always beside it; the tile is identity, not information.
      aria-hidden
    >
      <svg viewBox={VIEW_BOXES[provider] ?? "0 0 24 24"} className="size-[65%]">
        <path d={PATHS[provider]} fill="currentColor" fillRule={provider === "servicenow" ? "evenodd" : undefined} />
      </svg>
    </span>
  );
}
