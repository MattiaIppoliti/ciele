import {
  Bell,
  BookText,
  ChartLine,
  CircleCheckBig,
  FolderKanban,
  ListChecks,
  UsersRound,
  Compass,
  ContactRound,
  FlaskConical,
  LayoutDashboard,
  LayoutGrid,
  LifeBuoy,
  Mailbox,
  Bot,
  Lock,
  MessageCircle,
  PenTool,
  Phone,
  Plane,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Telescope,
  Workflow,
  Wrench,
  type LucideIcon,
  Cctv,
} from "lucide-react";

/**
 * The sidebar the marketing hero's app mock draws.
 *
 * Deliberately its own list rather than an import of `components/shell/nav`.
 * The mock needs a *picture* of the console (labels, icons, order) and none of
 * what makes that module the console's routing config: hrefs, active-state match
 * prefixes or the path helpers. Reading it from here dragged the admin shell's configuration into the
 * marketing pages' module graph, so a renamed route prefix invalidated the
 * marketing build and the mock carried config it never looked at.
 *
 * The marketing claim: that this is what the product actually looks like, is
 * kept honest by `preview-nav.test.ts`, which fails if these labels drift from
 * the real navigation. A build-time assertion instead of a runtime dependency,
 * the same trade `console-routes.test.ts` makes for the console/public split.
 */

/** One row of the mock's sidebar. No href: nothing in the mock navigates. */
export interface PreviewNavItem {
  label: string;
  icon: LucideIcon;
  /** The count at the row's end, as the console draws work that is waiting. */
  badge?: number;
  /** The count is a problem to fix (Alerts): drawn in red. */
  urgent?: boolean;
  /** Drawn but inert: the mock has no pane behind it. */
  decorative?: boolean;
}

export interface PreviewNavGroup {
  label: string;
  items: PreviewNavItem[];
}

export const PREVIEW_NAV_GROUPS: PreviewNavGroup[] = [
  {
    label: "Workspace",
    items: [
      { label: "Dashboard", icon: LayoutDashboard },
      { label: "Assistants", icon: LayoutGrid },
      { label: "Help Desks", icon: UsersRound },
      { label: "Inbox", icon: Mailbox },
      { label: "Contacts", icon: ContactRound },
      { label: "Teammates", icon: Bot },
      { label: "Library", icon: BookText },
    ],
  },
  {
    label: "Observability",
    items: [
      { label: "Improvements", icon: FlaskConical },
      { label: "Insights", icon: ChartLine },
      { label: "Eval", icon: Telescope },
    ],
  },
  {
    label: "Work",
    items: [
      { label: "My Tasks", icon: CircleCheckBig, badge: 2 },
      { label: "Notifications", icon: Bell, badge: 2 },
      { label: "Projects", icon: FolderKanban },
      { label: "All tasks", icon: ListChecks },
    ],
  },
  {
    label: "Options",
    items: [
      { label: "Alerts", icon: Cctv, badge: 1, urgent: true, decorative: true },
      { label: "Support", icon: LifeBuoy, decorative: true },
      { label: "Settings", icon: Settings, decorative: true },
    ],
  },
];

/** One SETUP row, folded under Assistants. `slug` keys the faked pane behind it, not a route. */
export interface PreviewSetupSection {
  label: string;
  slug: string;
  icon: LucideIcon;
}

export const PREVIEW_SETUP_SECTIONS: PreviewSetupSection[] = [
  { label: "Preview", slug: "preview", icon: MessageCircle },
  { label: "General", slug: "general", icon: SlidersHorizontal },
  { label: "Knowledge", slug: "knowledge", icon: BookText },
  { label: "Flows", slug: "flows", icon: Workflow },
  { label: "Tools & Skills", slug: "tools", icon: Wrench },
  { label: "Goals", slug: "goals", icon: Compass },
  { label: "Guardrails", slug: "guardrails", icon: ShieldCheck },
  { label: "Assistant Help Desks", slug: "help-desks", icon: Phone },
  { label: "Style", slug: "style", icon: PenTool },
  { label: "Authentication", slug: "authentication", icon: Lock },
  { label: "Publish", slug: "publish", icon: Plane },
];
