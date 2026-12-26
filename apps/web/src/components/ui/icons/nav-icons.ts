import type { Icon } from "@pixilui/icons/types/react";
import { IconAdd } from "@pixilui/icons/react/add";
import { IconAgent } from "@pixilui/icons/react/agent";
import { IconAi } from "@pixilui/icons/react/ai";
import { IconAirplane } from "@pixilui/icons/react/airplane";
import { IconAnnouncement } from "@pixilui/icons/react/announcement";
import { IconArrowLeft } from "@pixilui/icons/react/arrow-left";
import { IconAuditLog } from "@pixilui/icons/react/audit-log";
import { IconBellAdd } from "@pixilui/icons/react/bell-add";
import { IconBolt } from "@pixilui/icons/react/bolt";
import { IconBook } from "@pixilui/icons/react/book";
import { IconBriefcase } from "@pixilui/icons/react/briefcase";
import { IconBrowse } from "@pixilui/icons/react/browse";
import { IconBuilding } from "@pixilui/icons/react/building";
import { IconCalendarClock } from "@pixilui/icons/react/calendar-clock";
import { IconChat } from "@pixilui/icons/react/chat";
import { IconChecklist } from "@pixilui/icons/react/checklist";
import { IconClick } from "@pixilui/icons/react/click";
import { IconClose } from "@pixilui/icons/react/close";
import { IconCloud } from "@pixilui/icons/react/cloud";
import { IconCode } from "@pixilui/icons/react/code";
import { IconCompass } from "@pixilui/icons/react/compass";
import { IconComponents } from "@pixilui/icons/react/components";
import { IconContact } from "@pixilui/icons/react/contact";
import { IconContactlessPay } from "@pixilui/icons/react/contactless-pay";
import { IconCubes } from "@pixilui/icons/react/cubes";
import { IconDashboard } from "@pixilui/icons/react/dashboard";
import { IconDatabase } from "@pixilui/icons/react/database";
import { IconDeploy } from "@pixilui/icons/react/deploy";
import { IconDone } from "@pixilui/icons/react/done";
import { IconEqualizer } from "@pixilui/icons/react/equalizer";
import { IconFingerprint } from "@pixilui/icons/react/fingerprint";
import { IconFlask } from "@pixilui/icons/react/flask";
import { IconFlowchart } from "@pixilui/icons/react/flowchart";
import { IconFolderOpen } from "@pixilui/icons/react/folder-open";
import { IconGauge } from "@pixilui/icons/react/gauge";
import { IconGuardrail } from "@pixilui/icons/react/guardrail";
import { IconHeart } from "@pixilui/icons/react/heart";
import { IconHome } from "@pixilui/icons/react/home";
import { IconInbox } from "@pixilui/icons/react/inbox";
import { IconKanban } from "@pixilui/icons/react/kanban";
import { IconKey } from "@pixilui/icons/react/key";
import { IconLifebuoy } from "@pixilui/icons/react/lifebuoy";
import { IconLineChart } from "@pixilui/icons/react/line-chart";
import { IconLock } from "@pixilui/icons/react/lock";
import { IconMessageEdit } from "@pixilui/icons/react/message-edit";
import { IconMoon } from "@pixilui/icons/react/moon";
import { IconNotify } from "@pixilui/icons/react/notify";
import { IconOcr } from "@pixilui/icons/react/ocr";
import { IconPenTool } from "@pixilui/icons/react/pen-tool";
import { IconPhone } from "@pixilui/icons/react/phone";
import { IconPlug } from "@pixilui/icons/react/plug";
import { IconPlugConnect } from "@pixilui/icons/react/plug-connect";
import { IconReadAloud } from "@pixilui/icons/react/read-aloud";
import { IconSearch } from "@pixilui/icons/react/search";
import { IconSecurityCamera } from "@pixilui/icons/react/security-camera";
import { IconServer } from "@pixilui/icons/react/server";
import { IconSettings } from "@pixilui/icons/react/settings";
import { IconSidebar } from "@pixilui/icons/react/sidebar";
import { IconSidebarClose } from "@pixilui/icons/react/sidebar-close";
import { IconSidebarOpen } from "@pixilui/icons/react/sidebar-open";
import { IconSignOut } from "@pixilui/icons/react/sign-out";
import { IconSmartphone } from "@pixilui/icons/react/smartphone";
import { IconStack } from "@pixilui/icons/react/stack";
import { IconStamp } from "@pixilui/icons/react/stamp";
import { IconTarget } from "@pixilui/icons/react/target";
import { IconTeam } from "@pixilui/icons/react/team";
import { IconTelescope } from "@pixilui/icons/react/telescope";
import { IconTheming } from "@pixilui/icons/react/theming";
import { IconTool } from "@pixilui/icons/react/tool";
import { IconTrashRestore } from "@pixilui/icons/react/trash-restore";
import { IconUnfold } from "@pixilui/icons/react/unfold";
import { IconUserSettings } from "@pixilui/icons/react/user-settings";
import { IconUsers } from "@pixilui/icons/react/users";
import { IconWebhook } from "@pixilui/icons/react/webhook";
import {
  ArrowLeft,
  Bell,
  BellDot,
  BookText,
  Bot,
  Briefcase,
  Building2,
  CalendarClock,
  Cctv,
  ChartLine,
  ChevronsUpDown,
  CircleCheckBig,
  Cloud,
  Code,
  Compass,
  Component,
  ContactRound,
  CreditCard,
  Database,
  Fingerprint,
  FlaskConical,
  Folder,
  FolderKanban,
  Gauge,
  Globe,
  Heart,
  House,
  KeyRound,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  LifeBuoy,
  ListChecks,
  Lock,
  LogOut,
  Mailbox,
  Megaphone,
  MessageCircle,
  MessageSquareText,
  Moon,
  MousePointerClick,
  Palette,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Phone,
  Plane,
  Plug,
  Plus,
  Rocket,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Stamp,
  Target,
  Telescope,
  Trash2,
  Unplug,
  UserRoundCog,
  Users,
  UsersRound,
  Volume2,
  Webhook,
  Workflow,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { ScanTextIcon } from "@/components/ui/icons/scan-text";

/**
 * The PixilUI drawing for each glyph the navigation uses, keyed by the lucide
 * component the nav data names. The nav lists stay plain data (`shell/nav.ts`,
 * `settings-nav.ts`, `home/nav-menu.ts`), and a new entry needs one line here:
 * `nav-icons.test.ts` fails when an entry has no drawing.
 */
const NAV_ICONS = new Map<LucideIcon, Icon>([
  [ArrowLeft, IconArrowLeft],
  [Bell, IconNotify],
  [BellDot, IconBellAdd],
  [BookText, IconBook],
  [Bot, IconAgent],
  [Briefcase, IconBriefcase],
  [Building2, IconBuilding],
  [CalendarClock, IconCalendarClock],
  [Cctv, IconSecurityCamera],
  [ChartLine, IconLineChart],
  [ChevronsUpDown, IconUnfold],
  [CircleCheckBig, IconDone],
  [Cloud, IconCloud],
  [Code, IconCode],
  [Compass, IconCompass],
  [Component, IconCubes],
  [ContactRound, IconContact],
  [CreditCard, IconContactlessPay],
  [Database, IconDatabase],
  [Fingerprint, IconFingerprint],
  [FlaskConical, IconFlask],
  [Folder, IconFolderOpen],
  [FolderKanban, IconKanban],
  [Gauge, IconGauge],
  [Globe, IconBrowse],
  [Heart, IconHeart],
  [House, IconHome],
  [KeyRound, IconKey],
  [Layers, IconStack],
  [LayoutDashboard, IconDashboard],
  [LayoutGrid, IconComponents],
  [LifeBuoy, IconLifebuoy],
  [ListChecks, IconChecklist],
  [Lock, IconLock],
  [LogOut, IconSignOut],
  [Mailbox, IconInbox],
  [Megaphone, IconAnnouncement],
  [MessageCircle, IconChat],
  [MessageSquareText, IconMessageEdit],
  [Moon, IconMoon],
  [MousePointerClick, IconClick],
  [Palette, IconTheming],
  [PanelLeft, IconSidebar],
  [PanelLeftClose, IconSidebarClose],
  [PanelLeftOpen, IconSidebarOpen],
  [PenTool, IconPenTool],
  [Phone, IconPhone],
  [Plane, IconAirplane],
  [Plug, IconPlug],
  [Plus, IconAdd],
  [Rocket, IconDeploy],
  [ScanTextIcon, IconOcr],
  [ScrollText, IconAuditLog],
  [Search, IconSearch],
  [Server, IconServer],
  [Settings, IconSettings],
  [ShieldCheck, IconGuardrail],
  [SlidersHorizontal, IconEqualizer],
  [Smartphone, IconSmartphone],
  [Sparkles, IconAi],
  [Stamp, IconStamp],
  [Target, IconTarget],
  [Telescope, IconTelescope],
  [Trash2, IconTrashRestore],
  [Unplug, IconPlugConnect],
  [UserRoundCog, IconUserSettings],
  [Users, IconUsers],
  [UsersRound, IconTeam],
  [Volume2, IconReadAloud],
  [Webhook, IconWebhook],
  [Workflow, IconFlowchart],
  [Wrench, IconTool],
  [X, IconClose],
  [Zap, IconBolt],
]);

export function pixilIconFor(icon: LucideIcon | undefined): Icon | null {
  return icon ? (NAV_ICONS.get(icon) ?? null) : null;
}
