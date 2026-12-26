"use client";

import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge as StatusPill, statusFromTone } from "@/components/spaceui/status-badge";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useApplicationConnectedToast } from "@/components/knowledge/use-application-connected";
import { IntegrationSettings } from "@/components/knowledge/integration-settings";
import { SlackBotDialog } from "@/components/knowledge/slack-bot-dialog";
import type {
  ApplicationImport,
  ApplicationSyncRun,
  ApplicationProvider,
  SelectedApplicationScope,
} from "@agent-hub/core";
import { MAX_SELECTED_SCOPES, applicationConnectionOwnerType, isSelectedScopeProvider } from "@agent-hub/core";
import type { ApplicationScopeOption } from "@agent-hub/agent";
import {
  AppWindow,
  Copy,
  Eye,
  EyeOff,
  Maximize2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Unlink,
} from "lucide-react";
import { Settings2 } from "lucide-react";
import { DialogBody, Badge, Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Label } from "@agent-hub/ui";
import {
  createApplicationImportAction,
  discoverApplicationScopesAction,
  deleteApplicationConnectionAction,
  deleteApplicationImportAction,
  getApplicationConnectionDeleteImpactAction,
  setApplicationImportAssistantsAction,
  setApplicationImportEnabledAction,
  syncApplicationImportNowAction,
  updateApplicationImportConfigurationAction,
} from "@/app/actions";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { RollInText } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import { useDiscardGuard } from "@/components/knowledge/use-discard-guard";
import {
  Table,
  TableBody,
  TableCard,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableFilter, TableSearch } from "@/components/ui/table-filters";
import { TablePagination } from "@/components/ui/table-pagination";
import { useClientPage, TableColumnHeader } from "@/components/ui/table-column-header";
import { useColumnWidths, type TableColumnLayout } from "@/components/ui/table-columns";
import { TableOpenCell } from "@/components/ui/table-open-cell";
import { TableRowMenu } from "@/components/ui/table-menu";
import {
  applicationImportHref,
  applicationImportStatusLabel,
  applicationImportStatusTone,
} from "@/lib/application-import-documents";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ingestionStarted } from "@/lib/ingestion-bus";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { countLabel } from "@/lib/pagination";
import { copyToClipboard } from "@/lib/clipboard";
import { Checkbox } from "@/components/ui/checkbox";
import type { ApplicationOAuthAvailability } from "@/lib/application-oauth";
import { APPLICATION_PROVIDER_SETUP } from "@/lib/application-provider-setup";
import type { PublicApplicationConnection } from "@/lib/application-connections";
import {
  APP_BRANDS,
  APP_BRAND_ORDER,
  AppBrandMark,
} from "@/components/ui/app-brand";
import type { Dates } from "@/lib/date-format";
import { useDates } from "@/components/date-format-provider";

interface ProviderDefinition {
  provider: ApplicationProvider;
  /** Label and mark come from `APP_BRANDS`, so the console and the marketing
   *  shot cannot drift apart on what a provider is called or looks like. */
  label: string;
  description: string;
}

const DESCRIPTIONS: Record<ApplicationProvider, string> = {
  salesforce: "Import published Salesforce Knowledge articles.",
  servicenow: "Import articles from ServiceNow Knowledge Management.",
  slack: "Import messages and threads from selected channels.",
  onedrive: "Import supported files from a drive or folder.",
  google_drive: "Import supported files from My Drive or a folder.",
  sharepoint: "Import files and published pages from sites and libraries.",
  confluence: "Import published pages and blog posts from selected spaces.",
  notion: "Import selected pages and databases, with everything below them.",
  zendesk: "Import public Help Center articles by category or section.",
  microsoft_teams: "Import conversations from selected team channels.",
  box: "Import supported files from selected folders.",
  dropbox: "Import supported files from selected folders.",
  jira: "Import issues and their public comments from selected projects.",
  dynamics365: "Import published Customer Service knowledge articles.",
  freshservice: "Import published solution articles from selected folders.",
  sap_successfactors: "Import job postings, job classifications and competencies.",
  sap_s4hana: "Import product descriptions and texts from selected groups.",
  hubspot: "Import published blog posts and pages from selected domains.",
  freshdesk: "Import published solution articles from selected folders.",
  intercom: "Import published Help Center articles from selected collections.",
  topdesk: "Import portal knowledge items in selected languages.",
  zoho_desk: "Import published help center articles from selected categories.",
  github: "Import documentation files from selected repositories.",
  gitlab: "Import documentation and wiki pages from selected projects.",
  guru: "Import verified cards from selected collections.",
  microsoft_mail: "Sends Human review requests from your mailbox; not a knowledge source.",
};

const PROVIDERS: ProviderDefinition[] = APP_BRAND_ORDER.map((provider) => ({
  provider,
  label: APP_BRANDS[provider].label,
  description: DESCRIPTIONS[provider],
}));

const PROVIDER_BY_ID = Object.fromEntries(
  PROVIDERS.map((definition) => [definition.provider, definition])
) as Record<ApplicationProvider, ProviderDefinition>;

function when(value: string | null, dates: Dates): string {
  if (!value) return "Never";
  // Same formatter as the rest of the Library: server and browser must agree
  // on the text or the row fails hydration.
  return dates.dateTime(value);
}

const EMPTY_SETUP = {
  connectionName: "",
  baseUrl: "",
  companyId: "",
  username: "",
  clientId: "",
  clientSecret: "",
  apiKey: "",
};

/** A credential the form never shows unless the person asks to see it. */
function SecretField({
  id,
  label,
  hint,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="space-y-2 p-5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={visible ? "text" : "password"}
          className="h-11 rounded-xl pr-11"
          autoComplete="new-password"
          aria-describedby={hint ? `${id}-hint` : undefined}
          required
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <span className="absolute top-1/2 right-1 -translate-y-1/2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={`${visible ? "Hide" : "Show"} ${label}`}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </Button>
        </span>
      </div>
      {hint && (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </div>
  );
}

function OAuthSetupDialog({
  provider,
  connectionId,
  initialName,
  configured,
  showSetupGuide,
  onClose,
}: {
  provider: ApplicationProvider | null;
  configured: boolean;
  showSetupGuide: boolean;
  connectionId?: string;
  initialName?: string;
  onClose: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [form, setForm] = useState(() => ({
    ...EMPTY_SETUP,
    connectionName: initialName ?? "",
  }));
  const [isPending, startTransition] = useTransition();
  const definition = provider ? PROVIDER_BY_ID[provider] : null;
  const setup = provider ? APPLICATION_PROVIDER_SETUP[provider] : undefined;
  const usesKey = setup?.some((field) => field.name === "apiKey") ?? false;
  const dirty = Object.entries(form).some(
    ([name, value]) => value !== (name === "connectionName" ? (initialName ?? "") : "")
  );
  const { requestClose, confirmDeleteModal } = useDiscardGuard({
    open: provider !== null,
    dirty,
    pending: isPending,
    onClose,
    description: "This connection has not been set up yet.",
  });

  const complete =
    configured &&
    (!setup ||
      (Boolean(form.connectionName.trim()) &&
        setup.every((field) => Boolean(form[field.name].trim()))));

  /** An API key has no consent screen: the server checks it and answers. */
  function submitApiKey() {
    startTransition(async () => {
      try {
        const response = await fetch(`/api/applications/connect/${provider}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...form, connectionId }),
        });
        const result = (await response.json().catch(() => null)) as { error?: string } | null;
        if (!response.ok) throw new Error(result?.error ?? "Could not connect. Try again.");
        toast.success("Application connected.");
        router.refresh();
        onClose();
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not connect. Try again."));
      }
    });
  }

  function submit() {
    if (!provider || isPending || !complete) return;
    if (usesKey) return submitApiKey();
    const popup = window.open(
      "about:blank",
      "ciele-application-oauth",
      "popup,width=560,height=760",
    );
    if (!popup) {
      if (!setup) {
        const params = new URLSearchParams({ returnTo: pathname });
        if (connectionId) params.set("connectionId", connectionId);
        window.location.assign(`/application-connect/${provider}?${params}`);
      } else {
        toast.error("Allow pop-ups to continue authorization.");
      }
      return;
    }
    startTransition(async () => {
      try {
        const response = await fetch(
          `/api/applications/oauth/${provider}/start`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              returnTo: pathname,
              connectionId,
              ...(setup
                ? {
                    connectionName: form.connectionName,
                    loginUrl: form.baseUrl,
                    baseUrl: form.baseUrl,
                    clientId: form.clientId,
                    clientSecret: form.clientSecret,
                  }
                : {}),
            }),
          },
        );
        if (!response.ok || response.redirected) {
          throw new Error("Could not start authorization. Try again.");
        }
        const result: unknown = await response.json();
        if (
          !result ||
          typeof result !== "object" ||
          !("authorizationUrl" in result) ||
          typeof result.authorizationUrl !== "string"
        ) {
          throw new Error("Could not start authorization. Try again.");
        }
        popup.location.href = result.authorizationUrl;
        onClose();
      } catch (error) {
        popup?.close();
        toast.error(actionErrorMessage(error, "Could not start authorization. Try again."));
      }
    });
  }

  return (
    <>
      <Dialog
        open={provider !== null}
        onOpenChange={(open) => !open && !isPending && requestClose()}
      >
        <DialogContent
          className="bg-table-frame max-h-[90dvh] overflow-y-auto rounded-3xl border p-0 ring-0 sm:max-w-xl"
          showCloseButton={!isPending}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <IntegrationSettings
              logo={
                provider ? (
                  <AppBrandMark provider={provider} size="size-10" />
                ) : null
              }
              title={
                <DialogTitle>
                  {connectionId ? "Reconnect" : "Connect"} {definition?.label}
                </DialogTitle>
              }

              footer={
                <>
                  {dirty && (
                    <span
                      className="text-muted-foreground mr-auto text-xs"
                      role="status"
                    >
                      Unsaved setup
                    </span>
                  )}
                  {dirty && (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={isPending}
                      onClick={() => {
                        setForm({
                          ...EMPTY_SETUP,
                          connectionName: initialName ?? "",
                        });
                      }}
                    >
                      Discard
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={isPending}
                    onClick={requestClose}
                  >
                    Cancel
                  </Button>
                  <Button
                    loading={isPending}
                    type="submit"
                    disabled={isPending || !complete}
                  >
                    <RollInText
                      text={isPending ? "Connecting…" : "Continue connecting"}
                    />
                  </Button>
                </>
              }
            >
              {setup && configured ? (
                <>
                  <div className="space-y-2 p-5">
                    <Label htmlFor="application-connection-name">
                      Name of integration
                    </Label>
                    <Input
                      id="application-connection-name"
                      className="h-11 rounded-xl"
                      autoComplete="off"
                      required
                      disabled={isPending}
                      value={form.connectionName}
                      onChange={(event) =>
                        setForm({ ...form, connectionName: event.target.value })
                      }
                      placeholder={`${definition?.label} knowledge`}
                    />

                  </div>
                  {setup.map((field) =>
                    field.secret ? (
                      <SecretField
                        key={field.name}
                        id={`application-${field.name}`}
                        label={field.label}
                        hint={field.hint}
                        disabled={isPending}
                        value={form[field.name]}
                        onChange={(value) => setForm({ ...form, [field.name]: value })}
                      />
                    ) : (
                      <div key={field.name} className="space-y-2 p-5">
                        <Label htmlFor={`application-${field.name}`}>{field.label}</Label>
                        <Input
                          id={`application-${field.name}`}
                          className="h-11 rounded-xl"
                          {...(field.name === "baseUrl"
                            ? { type: "url", inputMode: "url" as const, pattern: "https://.+" }
                            : {})}
                          autoComplete="off"
                          spellCheck={false}
                          required
                          disabled={isPending}
                          aria-describedby={
                            field.hint ? `application-${field.name}-hint` : undefined
                          }
                          value={form[field.name]}
                          onChange={(event) =>
                            setForm({ ...form, [field.name]: event.target.value })
                          }
                          placeholder={field.placeholder}
                        />
                        {field.hint && (
                          <p
                            id={`application-${field.name}-hint`}
                            className="text-muted-foreground text-xs"
                          >
                            {field.hint}
                          </p>
                        )}
                      </div>
                    )
                  )}
                </>
              ) : (
                <div className="space-y-3 p-5 text-sm">
                  <p>
                    {configured
                      ? `Sign in to ${definition?.label}, approve access, then return to Ciele.`
                      : `This Ciele deployment is not set up to connect to ${definition?.label} yet. Ask the person who manages Ciele to enable this connection.`}
                  </p>

                  {!configured && showSetupGuide && (
                    <a
                      href="https://docs.ciele.app/knowledge/applications#configure-oauth-for-a-self-hosted-deployment"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="press-text inline-block underline underline-offset-4"
                    >
                      View connection setup guide
                    </a>
                  )}
                </div>
              )}
            </IntegrationSettings>
          </form>
        </DialogContent>
      </Dialog>
      {confirmDeleteModal}
    </>
  );
}

/** The list every `scopeIds` provider picks from, searchable once it is long. */
function ScopePicker({
  scopes,
  loading,
  failed,
  selected,
  onToggle,
}: {
  scopes: ApplicationScopeOption[];
  loading: boolean;
  failed: boolean;
  selected: Set<string>;
  onToggle: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const matching = scopes.filter((scope) => scope.label.toLocaleLowerCase().includes(needle));
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm leading-none font-medium">
        Content to import{selected.size > 0 ? ` (${selected.size} of ${MAX_SELECTED_SCOPES})` : ""}
      </legend>
      {scopes.length > 10 && (
        <Input
          type="search"
          aria-label="Search content"
          placeholder="Search"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <div className="max-h-60 space-y-1 overflow-y-auto rounded-lg border p-2">
        {loading && (
          <p role="status" className="p-2 text-sm">
            Loading content…
          </p>
        )}
        {!loading && matching.length === 0 && (
          <p className="text-muted-foreground p-2 text-sm">
            {failed
              ? "The list did not load. Close this dialog and open it again."
              : scopes.length === 0
              ? "This account has nothing to import. Check what it can open, then reopen this dialog."
              : "No matches."}
          </p>
        )}
        {matching.map((scope) => {
          const checked = selected.has(scope.id);
          return (
            <label key={scope.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm">
              <Checkbox
                checked={checked}
                disabled={!checked && selected.size >= MAX_SELECTED_SCOPES}
                onCheckedChange={() => onToggle(scope.id)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">{scope.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function providerConfigFields(
  provider: ApplicationProvider,
  config: Record<string, string>,
  setConfig: (next: Record<string, string>) => void,
  stored: SelectedApplicationScope[],
  scopes: ApplicationScopeOption[],
  scopesLoading: boolean,
  scopesFailed: boolean,
) {
  const update = (key: string, value: string) =>
    setConfig({ ...config, [key]: value });
  const csvIds = (key: string) =>
    new Set((config[key] ?? "").split(",").filter(Boolean));
  /** Adds or removes `id` in the comma-separated list at `key`. */
  const toggleCsv = (key: string, id: string) => {
    const ids = csvIds(key);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    update(key, [...ids].join(","));
  };
  if (isSelectedScopeProvider(provider)) {
    // Scopes the account no longer lists stay visible, so they can be cleared.
    const unlisted = stored
      .filter((item) => !scopes.some((scope) => scope.id === item.id))
      .map((item) => ({ ...item, label: `${item.label} (not listed now)`, parentId: null }));
    return (
      <ScopePicker
        scopes={scopesLoading || scopesFailed ? [] : [...unlisted, ...scopes]}
        loading={scopesLoading}
        failed={scopesFailed}
        selected={csvIds("scopeIds")}
        onToggle={(id) => toggleCsv("scopeIds", id)}
      />
    );
  }
  if (provider === "slack") {
    const selected = csvIds("channelIds");
    const channels = scopes.filter((scope) => scope.kind === "channel");
    return (
      <div className="space-y-2">
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm leading-none font-medium">Channels</legend>
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2">
            {scopesLoading && (
              <p role="status" className="p-2 text-sm">
                Loading channels…
              </p>
            )}
            {!scopesLoading && channels.length === 0 && (
              <p className="p-2 text-sm text-muted-foreground">
                No Slack channels were found. Invite Ciele to a channel, then
                reopen this dialog.
              </p>
            )}
            {channels.map((scope) => {
              const isMember =
                scope.metadata.member !== false &&
                scope.metadata.shared !== true;
              const isSelected = selected.has(scope.id);
              return (
                <label
                  key={scope.id}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-sm"
                >
                  <Checkbox
                    checked={isSelected}
                    disabled={!isMember && !isSelected}
                    onCheckedChange={() => toggleCsv("channelIds", scope.id)}
                  />
                  <span className="min-w-0 flex-1 truncate">{scope.label}</span>
                  {!isMember && (
                    <span className="text-xs text-muted-foreground">
                      {scope.metadata.shared === true
                        ? "Slack Connect, not supported"
                        : "Invite Ciele first"}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor="application-history-days">Initial history</Label>
            <Select
              value={config.historyDays ?? "180"}
              onValueChange={(value) => update("historyDays", value ?? "180")}
            >
              <SelectTrigger id="application-history-days" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="30">30 days</SelectItem>
                <SelectItem value="90">90 days</SelectItem>
                <SelectItem value="180">180 days</SelectItem>
                <SelectItem value="all">All history</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          Only channels Ciele has joined can be imported. Private channels
          appear once invited.
        </p>
      </div>
    );
  }
  if (provider === "onedrive" || provider === "google_drive") {
    const onedrive = provider === "onedrive";
    const label = onedrive
      ? "Drive or folder"
      : "My Drive, Shared Drive, or folder";
    const selectable = scopes.filter(
      (scope) => scope.kind === "drive" || scope.kind === "folder",
    );
    return (
      <div className="space-y-2">
        <Label>{label}</Label>
        <Select
          value={config.scopeId ?? ""}
          onValueChange={(value) => {
            const scope = selectable.find((item) => item.id === value);
            if (!scope) return;
            setConfig({
              ...config,
              scopeId: scope.id,
              // OneDrive addresses the signed-in user's own drive as "me".
              driveId: String(scope.metadata.driveId ?? (onedrive ? "me" : "")),
              folderId: String(scope.metadata.folderId ?? ""),
            });
          }}
        >
          <SelectTrigger className="w-full" aria-label={label}>
            <SelectValue
              placeholder={
                scopesLoading
                  ? "Loading…"
                  : onedrive
                    ? "Select a drive or folder"
                    : "Select a scope"
              }
            />
          </SelectTrigger>
          <SelectContent>
            {selectable.map((scope) => (
              <SelectItem key={scope.id} value={scope.id}>
                {scope.kind === "folder"
                  ? `Folder · ${scope.label}`
                  : scope.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  }
  if (provider === "salesforce") {
    const categories = scopes.filter((scope) => scope.kind === "category");
    const languages = scopes.filter((scope) => scope.kind === "language");
    const selected = csvIds("dataCategories");
    return (
      <>
        <div className="space-y-2">
          <Label htmlFor="application-language">Article language</Label>
          <Select
            value={
              config.language ??
              languages[0]?.metadata.language?.toString() ??
              "en_US"
            }
            onValueChange={(value) => update("language", value ?? "en_US")}
          >
            <SelectTrigger id="application-language" className="w-full">
              <SelectValue
                placeholder={scopesLoading ? "Loading…" : "Select a language"}
              />
            </SelectTrigger>
            <SelectContent>
              {languages.map((scope) => (
                <SelectItem
                  key={scope.id}
                  value={String(
                    scope.metadata.language ??
                      scope.id.replace("language:", ""),
                  )}
                >
                  {scope.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {/* An org without data categories has nothing to filter by. */}
        {categories.length > 0 && (
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm leading-none font-medium">
              Data categories (optional)
            </legend>
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2">
              {categories.map((scope) => (
                <label
                  key={scope.id}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-sm"
                >
                  <Checkbox
                    checked={selected.has(scope.id)}
                    onCheckedChange={() => toggleCsv("dataCategories", scope.id)}
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {scope.label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </>
    );
  }
  const knowledgeBases = scopes.filter(
    (scope) => scope.kind === "knowledge_base",
  );
  const selectedKnowledgeBases = csvIds("knowledgeBaseIds");
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm leading-none font-medium">
        Knowledge bases
      </legend>
      <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2">
        {scopesLoading && (
          <p role="status" className="p-2 text-sm">
            Loading knowledge bases…
          </p>
        )}
        {knowledgeBases.map((scope) => (
          <label
            key={scope.id}
            className="flex items-center gap-2 rounded px-2 py-1.5 text-sm"
          >
            <Checkbox
              checked={selectedKnowledgeBases.has(scope.id)}
              onCheckedChange={() => toggleCsv("knowledgeBaseIds", scope.id)}
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {scope.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ImportDialog({
  connection,
  editingImport,
  assistants,
  contextAssistantId,
  onClose,
}: {
  connection: PublicApplicationConnection | null;
  editingImport?: ApplicationImport | null;
  assistants: Array<{ id: string; title: string }>;
  contextAssistantId?: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(editingImport?.name ?? "");
  const [cadence, setCadence] = useState<"manual" | "daily">(
    editingImport?.cadence ?? "daily",
  );
  const [assistantIds, setAssistantIds] = useState<string[]>(
    editingImport?.assistantIds ??
      (contextAssistantId ? [contextAssistantId] : []),
  );
  const [config, setConfig] = useState<Record<string, string>>(() => {
    if (!editingImport) return {};
    const values = Object.fromEntries(
      Object.entries(editingImport.config).map(([key, value]) => [
        key,
        Array.isArray(value) ? value.join(",") : String(value ?? ""),
      ]),
    );
    if (editingImport.config.allHistory === true) values.historyDays = "all";
    return values;
  });
  const [scopes, setScopes] = useState<ApplicationScopeOption[]>([]);
  const [scopesLoading, setScopesLoading] = useState(connection !== null);
  const [scopesFailed, setScopesFailed] = useState(false);
  const [isPending, startTransition] = useTransition();
  // A flag rather than a diff against the opening values: the Salesforce
  // language is filled in by discovery, and that is not the reader's edit.
  const [touched, setTouched] = useState(false);
  const { requestClose, confirmDeleteModal } = useDiscardGuard({
    open: connection !== null,
    dirty: touched,
    pending: isPending,
    onClose,
    description: editingImport
      ? "The changes to this import are not saved yet."
      : "This import has not been created yet.",
  });
  const editConfig = (next: Record<string, string>) => {
    setTouched(true);
    setConfig(next);
  };

  const definition = connection
    ? PROVIDER_BY_ID[connection.provider]
    : undefined;

  useEffect(() => {
    if (!connection) return;
    let cancelled = false;
    discoverApplicationScopesAction(connection.id)
      .then((items) => {
        if (!cancelled) {
          setScopes(items);
          if (connection.provider === "salesforce") {
            const firstLanguage = items.find(
              (item) => item.kind === "language",
            );
            if (firstLanguage) {
              setConfig((current) =>
                current.language
                  ? current
                  : {
                      ...current,
                      language: String(
                        firstLanguage.metadata.language ??
                          firstLanguage.id.replace("language:", ""),
                      ),
                    },
              );
            }
          }
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setScopesFailed(true);
        toast.error(actionErrorMessage(error, "Could not load the content of this Application."));
      })
      .finally(() => {
        if (!cancelled) setScopesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [connection]);

  function submit() {
    if (!connection) return;
    const normalizedConfig: Record<string, unknown> = { ...config };
    if (isSelectedScopeProvider(connection.provider)) {
      normalizedConfig.scopeIds = (config.scopeIds ?? "").split(",").filter(Boolean);
    }
    if (connection.provider === "slack") {
      normalizedConfig.channelIds = (config.channelIds ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      normalizedConfig.allHistory = config.historyDays === "all";
      normalizedConfig.historyDays =
        config.historyDays === "all" ? 180 : Number(config.historyDays ?? 180);
    }
    if (connection.provider === "salesforce") {
      normalizedConfig.dataCategories = (config.dataCategories ?? "")
        .split(",")
        .filter(Boolean);
    }
    if (connection.provider === "servicenow") {
      normalizedConfig.knowledgeBaseIds = (config.knowledgeBaseIds ?? "")
        .split(",")
        .filter(Boolean);
    }
    startTransition(async () => {
      try {
        const common = {
          name: name || `${definition?.label ?? "Application"} knowledge`,
          assistantIds,
          cadence,
          config: normalizedConfig,
        };
        if (editingImport) {
          await updateApplicationImportConfigurationAction({
            ...common,
            importId: editingImport.id,
          });
          ingestionStarted();
          toast.success("Import updated and queued for synchronization.");
        } else {
          await createApplicationImportAction({
            ...common,
            connectionId: connection.id,
          });
          ingestionStarted();
          toast.success("Import created and queued for synchronization.");
        }
        onClose();
      } catch (error) {
        toast.error(
          actionErrorMessage(error, editingImport ? "Could not update the import." : "Could not create the import.")
        );
      }
    });
  }

  return (
    <>
      <Dialog
        open={connection !== null}
        onOpenChange={(open) => !open && requestClose()}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editingImport ? "Edit" : "Import from"} {definition?.label}
            </DialogTitle>

          </DialogHeader>
          <DialogBody className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="application-import-name">Import name</Label>
              <Input
                id="application-import-name"
                autoComplete="off"
                value={name}
                onChange={(event) => {
                  setTouched(true);
                  setName(event.target.value);
                }}
                placeholder={`${definition?.label ?? "Application"} knowledge`}
              />
            </div>
            {connection &&
              providerConfigFields(
                connection.provider,
                config,
                editConfig,
                (editingImport?.config.selectedScopes ?? []) as SelectedApplicationScope[],
                scopes,
                scopesLoading,
                scopesFailed,
              )}
            <div className="space-y-2">
              <Label>Synchronization</Label>
              <Select
                value={cadence}
                onValueChange={(value) => {
                  setTouched(true);
                  setCadence((value ?? "daily") as "manual" | "daily");
                }}
              >
                <SelectTrigger className="w-full" aria-label="Synchronization">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="manual">Manual only</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Linked assistants</legend>
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border p-2">
                {assistants.map((assistant) => {
                  const checked = assistantIds.includes(assistant.id);
                  return (
                    <label
                      key={assistant.id}
                      className="hover:bg-muted flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={assistant.id === contextAssistantId}
                        onCheckedChange={() => {
                          setTouched(true);
                          setAssistantIds(
                            checked
                              ? assistantIds.filter((id) => id !== assistant.id)
                              : [...assistantIds, assistant.id],
                          );
                        }}
                      />
                      <span className="min-w-0 truncate">
                        {assistant.title}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <div className="rounded-lg border border-amber-300/70 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-400/30 dark:bg-amber-950/30 dark:text-amber-100">
              Content is copied into Ciele. The linked Assistants can answer
              from it, without re-checking source permissions.
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={requestClose}>
              Cancel
            </Button>
            <Button
              loading={isPending}
              type="button"
              disabled={isPending || assistantIds.length === 0}
              onClick={submit}
            >
              <RollInText
                text={
                  isPending
                    ? editingImport
                      ? "Saving…"
                      : "Creating…"
                    : editingImport
                      ? "Save and sync"
                      : "Create import"
                }
              />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDeleteModal}
    </>
  );
}

/** The Configured imports table, laid out like the Library's Websites table. */
const IMPORT_COLUMNS: TableColumnLayout[] = [
  { key: "name", width: 360, min: 200 },
  { key: "status", width: 150 },
  { key: "content", width: 130 },
  { key: "failed", width: 100 },
  { key: "updated", width: 190 },
  { key: "actions", width: 140, fixed: true },
];

function importScopeSummary(item: ApplicationImport): string {
  const config = item.config;
  const selected =
    (Array.isArray(config.selectedScopes) &&
      (config.selectedScopes as SelectedApplicationScope[]).map((scope) => scope.label)) ||
    (Array.isArray(config.channelIds) && config.channelIds) ||
    (Array.isArray(config.knowledgeBaseIds) && config.knowledgeBaseIds) ||
    (Array.isArray(config.dataCategories) && config.dataCategories) ||
    (typeof config.scopeId === "string" && [config.scopeId]) ||
    [];
  if (selected.length === 0) return "No provider scope selected";
  const labels = selected.map(String);
  return labels.length <= 3
    ? `Scope: ${labels.join(", ")}`
    : `Scope: ${labels.slice(0, 3).join(", ")} +${labels.length - 3}`;
}

export function ApplicationKnowledgePanel({
  connections,
  imports,
  assistants,
  contextAssistantId,
  currentMemberId,
  canEdit,
  canManageConnections,
  oauthAvailability,
  operationalState,
}: {
  connections: PublicApplicationConnection[];
  imports: ApplicationImport[];
  assistants: Array<{ id: string; title: string }>;
  contextAssistantId?: string;
  currentMemberId: string;
  canEdit: boolean;
  canManageConnections: boolean;
  oauthAvailability: ApplicationOAuthAvailability;
  operationalState: Record<
    string,
    { lastRun: ApplicationSyncRun | null; sourceCount: number }
  >;
}) {
  const dates = useDates();
  // The OAuth setup dialog: which provider, and the connection being
  // reconnected when it is not a new one.
  const [oauth, setOauth] = useState<{
    provider: ApplicationProvider;
    connectionId?: string;
    connectionName?: string;
  } | null>(null);
  const [slackBotConnection, setSlackBotConnection] = useState<PublicApplicationConnection | null>(null);
  // The import dialog: the connection it imports from, and the import being
  // edited (null for a new one).
  const [importing, setImporting] = useState<{
    connection: PublicApplicationConnection | null;
    editing: ApplicationImport | null;
  } | null>(null);
  const [isPending, startTransition] = useTransition();
  /** The row control that started the request in flight, for its label. */
  const [rowPending, setRowPending] = useState<string | null>(null);
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const visibleImports = useMemo(
    () =>
      contextAssistantId
        ? imports.filter((item) => item.assistantIds.includes(contextAssistantId))
        : imports,
    [contextAssistantId, imports]
  );
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const filteredImports = visibleImports.filter((item) => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) &&
    (!statusFilter || (item.enabled ? item.status : "paused") === statusFilter));
  const pagedImports = useClientPage(filteredImports);
  const importStatuses = Array.from(new Map(visibleImports.map((item) => [item.enabled ? item.status : "paused",
    applicationImportStatusLabel(item.status, item.enabled)])).entries()).map(([value, label]) => ({ value, label }));
  const availableImports = useMemo(
    () =>
      contextAssistantId
        ? imports.filter(
            (item) => !item.assistantIds.includes(contextAssistantId)
          )
        : [],
    [contextAssistantId, imports]
  );

  const importColumns = useColumnWidths("application-imports", IMPORT_COLUMNS);

  useApplicationConnectedToast("Application connected.");

  function connect(
    definition: ProviderDefinition,
    connectionId?: string,
    connectionName?: string
  ) {
    setOauth({ provider: definition.provider, connectionId, connectionName });
  }

  /** `startsIngestion` also wakes the bottom-right activity card. */
  function run(
    operation: () => Promise<void>,
    success: string,
    failed: string,
    startsIngestion = false,
    control: string | null = null
  ) {
    setRowPending(control);
    startTransition(async () => {
      try {
        await operation();
        if (startsIngestion) ingestionStarted();
        toast.success(success);
      } catch (error) {
        toast.error(actionErrorMessage(error, failed));
      } finally {
        setRowPending(null);
      }
    });
  }
  const busy = (id: string, action: string) =>
    isPending && rowPending === `${action}:${id}`;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">Applications</h2>

      </div>

      <div className="overview-panels grid gap-6 md:grid-cols-2">
        {PROVIDERS.map((definition) => {
          const providerConnections = connections.filter(
            (connection) => connection.provider === definition.provider
          );
          const availability = oauthAvailability[definition.provider];
          const ownerType = applicationConnectionOwnerType(definition.provider);
          const mayConnect =
            ownerType === "member" ? canEdit : canManageConnections;
          const alreadyConnected = providerConnections.some((connection) =>
            ownerType === "organization"
              ? true
              : connection.ownerMemberId === currentMemberId
          );
          return (
            <section
              key={definition.provider}
              data-slot="overview-card"
              className="overview-card flex min-w-0 flex-col"
            >
              <div data-slot="overview-card-content" className="overview-card-content min-h-32 min-w-0 flex-1 p-5">
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {definition.description}
                </p>
              {providerConnections.length > 0 && (
                <div className="mt-3 space-y-2 border-t pt-3">
                  {providerConnections.map((connection) => (
                    <div
                      key={connection.id}
                      className="bg-muted/40 flex flex-wrap items-center gap-2 rounded-lg px-3 py-2"
                    >
                      <span className="min-w-0 flex-1 basis-36">
                        <span className="block truncate text-sm font-medium">
                          <RollInText text={connection.name} />
                          {connection.ownerType === "member" ? " · Personal" : ""}
                        </span>
                        <StatusPill
                          status={connection.status === "connected" ? "online" : connection.status === "pending" ? "away" : connection.status === "reauthorization_required" ? "warning" : "error"}
                          className="mt-1 capitalize"
                          primaryText={connection.status.replaceAll("_", " ")}
                        />
                        {connection.error && <span className="text-destructive block truncate text-xs" title={connection.error}>{connection.error}</span>}
                        <span className="text-muted-foreground block truncate text-xs">
                          {countLabel(
                            imports.filter((item) => item.connectionId === connection.id)
                              .length,
                            "import"
                          )}{" "}
                          ·{" "}
                          {countLabel(
                            imports
                              .filter((item) => item.connectionId === connection.id)
                              .reduce(
                                (sum, item) =>
                                  sum + (operationalState[item.id]?.sourceCount ?? 0),
                                0
                              ),
                            "source"
                          )}
                        </span>
                        {connection.providerAccountId && (
                          <span className="text-muted-foreground block truncate text-xs">
                            {connection.providerAccountId}
                          </span>
                        )}
                        <span className="text-muted-foreground block truncate text-xs">
                          {connection.scopes.length > 0
                            ? connection.scopes.join(", ")
                            : "No scopes reported"}
                          {connection.lastConnectedAt
                            ? ` · Validated ${when(connection.lastConnectedAt, dates)}`
                            : ""}
                        </span>
                      </span>
                      {(canEdit || canManageConnections) && (
                        <>
                          {connection.provider === "slack" && canManageConnections && (
                            <Button size="sm" variant="outline" onClick={() => setSlackBotConnection(connection)}>
                              Slack assistant
                            </Button>
                          )}
                          {canEdit && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              title="Configure import" aria-label="Configure import"
                              onClick={() =>
                                setImporting({ connection, editing: null })
                              }
                            >
                              <Settings2 className="size-4" />
                            </Button>
                          )}
                          {(connection.ownerType === "organization"
                            ? canManageConnections
                            : connection.ownerMemberId === currentMemberId && canEdit) && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              title="Reconnect" aria-label="Reconnect"
                              onClick={() =>
                                connect(definition, connection.id, connection.name)
                              }
                            >
                              <RefreshCw className="size-4" />
                            </Button>
                          )}
                          {(canManageConnections ||
                            (connection.ownerType === "member" &&
                              connection.ownerMemberId === currentMemberId &&
                              canEdit)) && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              title="Delete connection" aria-label="Delete connection"
                              onClick={() =>
                                startTransition(async () => {
                                  try {
                                    const impact =
                                      await getApplicationConnectionDeleteImpactAction(
                                        connection.id
                                      );
                                    confirmDelete({
                                      title: `Delete “${connection.name}”?`,
                                      description: `This removes ${impact.imports} import${impact.imports === 1 ? "" : "s"}, ${impact.sources} source${impact.sources === 1 ? "" : "s"}, and ${impact.assistantLinks} Assistant link${impact.assistantLinks === 1 ? "" : "s"}.`,
                                      onConfirm: async () => {
                                        await deleteApplicationConnectionAction(
                                          connection.id
                                        );
                                        toast.success("Connection deleted.");
                                      },
                                    });
                                  } catch (error) {
                                    toast.error(actionErrorMessage(error, "Could not check what this connection feeds."));
                                  }
                                })
                              }
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
              </div>
              <footer data-slot="overview-card-caption" className="overview-card-caption flex flex-wrap items-center justify-between gap-3 px-3 py-3">
                <div className="flex min-w-0 flex-1 basis-36 items-center gap-3">
                  <AppBrandMark provider={definition.provider} size="size-9" className="rounded-full" />
                  <h3 className="min-w-0 text-sm font-medium">{definition.label}</h3>
                </div>
                {mayConnect && (
                  <Button size="sm" variant={providerConnections.length > 0 ? "outline" : "default"}
                    disabled={alreadyConnected}
                    aria-label={`Connect ${definition.label}`}
                    title={alreadyConnected
                      ? `Only one ${definition.label} connection is allowed for this ${ownerType === "member" ? "Member" : "Organization"}.`
                      : !availability.configured ? `Set up a connection to ${definition.label}` : undefined}
                    onClick={() => connect(definition)}>
                    <Plus className="size-3.5" /> Connect
                  </Button>
                )}
              </footer>
            </section>
          );
        })}
      </div>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium">Configured imports</h3>
          <Badge variant="secondary">
            <RollingNumber value={visibleImports.length} />
          </Badge>
        </div>
        {visibleImports.length === 0 ? (
          <EmptyState size="sm" className="rounded-xl border" title="No configured imports"
             />
        ) : (
          <TableCard title="Application knowledge" results={{ total: filteredImports.length, noun: "import" }}
            className={isPending ? "opacity-60" : undefined}
            filters={<>
              <TableFilter label="Status" value={statusFilter} anyLabel="All statuses" options={importStatuses}
                onChange={(value) => { setStatusFilter(value); pagedImports.onPageChange(1); }} />
              <TableSearch label="Search imports" value={query} onChange={(value) => { setQuery(value); pagedImports.onPageChange(1); }} />
            </>}
            footer={<TablePagination page={pagedImports.page} pageSize={pagedImports.pageSize} total={filteredImports.length} noun="import"
              onPageChange={pagedImports.onPageChange} onPageSizeChange={pagedImports.onPageSizeChange} />}>

            <Table fixed empty={filteredImports.length === 0}>
              {importColumns.colGroup}
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableColumnHeader label="Name" resize={importColumns.handleFor("name")} />
                  <TableColumnHeader label="Status" resize={importColumns.handleFor("status")} />
                  <TableColumnHeader label="Content" resize={importColumns.handleFor("content")} />
                  <TableColumnHeader label="Failed" resize={importColumns.handleFor("failed")} />
                  <TableColumnHeader label="Last updated" resize={importColumns.handleFor("updated")} />
                  <TableColumnHeader label="Actions" align="right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredImports.length === 0 && <TableRow><TableCell colSpan={6}><EmptyState size="sm" title="No matching imports"  /></TableCell></TableRow>}
                {pagedImports.items.map((item) => {
                  const connection = connections.find(
                    (candidate) => candidate.id === item.connectionId
                  );
                  const provider = connection
                    ? PROVIDER_BY_ID[connection.provider]
                    : undefined;
                  const state = operationalState[item.id];
                  const lastRun = state?.lastRun;
                  const documentCount = state?.sourceCount ?? 0;
                  const href = applicationImportHref(item.id, contextAssistantId);
                  const editImport = () =>
                    setImporting({ connection: connection ?? null, editing: item });
                  const toggleEnabled = () =>
                    run(
                      () => setApplicationImportEnabledAction(item.id, !item.enabled),
                      item.enabled ? "Import paused." : "Import resumed.",
                      item.enabled ? "Could not pause the import." : "Could not resume the import."
                    );
                  // The toast only says the run was accepted; the activity
                  // card follows it from here on.
                  const syncNow = () =>
                    run(
                      () => syncApplicationImportNowAction(item.id),
                      "Synchronization queued.",
                      "Could not queue the synchronization.",
                      true
                    );
                  const deleteImport = () =>
                    confirmDelete({
                      title: `Delete “${item.name}”?`,
                      description:
                        "Every knowledge source synchronized by this import will also be deleted.",
                      onConfirm: async () => {
                        await deleteApplicationImportAction(item.id);
                        toast.success("Import deleted.");
                      },
                    });
                  const unlink =
                    contextAssistantId && item.assistantIds.length > 1
                      ? () =>
                          run(
                            () =>
                              setApplicationImportAssistantsAction(
                                item.id,
                                item.assistantIds.filter((id) => id !== contextAssistantId)
                              ),
                            "Import unlinked from this Assistant.",
                            "Could not unlink the import."
                          )
                      : null;
                  const syncing = item.status === "syncing";
                  return (
                    <TableRowMenu
                      key={item.id}
                      title={item.name}
                      actions={[
                        { label: "Open", icon: Maximize2, href },
                        {
                          label: "Copy ID",
                          icon: Copy,
                          // Toast by the result: the clipboard can be missing or refuse.
                          onSelect: () =>
                            void copyToClipboard(item.id, "ID copied.", "Could not copy the ID."),
                        },
                        canEdit && {
                          label: "Edit import",
                          icon: Settings2,
                          disabled: syncing,
                          onSelect: editImport,
                        },
                        canEdit && {
                          label: "Sync now",
                          icon: RefreshCw,
                          disabled: isPending || syncing || !item.enabled,
                          onSelect: syncNow,
                        },
                        canEdit && {
                          label: item.enabled ? "Pause" : "Resume",
                          icon: item.enabled ? Pause : Play,
                          disabled: isPending,
                          onSelect: toggleEnabled,
                        },
                        canEdit &&
                          unlink && { label: "Unlink from this Assistant", icon: Unlink, onSelect: unlink },
                        canEdit && {
                          label: "Delete",
                          icon: Trash2,
                          destructive: true,
                          onSelect: deleteImport,
                        },
                      ]}
                    >
                      <TableRow>
                        <TableCell className="align-top">
                          <TableOpenCell
                            href={href}
                            label={item.name}
                          >
                            <div className="flex w-full min-w-0 items-start gap-2">
                            {connection ? (
                              <AppBrandMark
                                provider={connection.provider}
                                size="size-5"
                                className="mt-0.5 shrink-0"
                              />
                            ) : (
                              <AppWindow className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                            )}
                            <span className="min-w-0 flex-1">
                              <Link
                                href={href}
                                className="press-text block truncate font-medium hover:underline"
                              >
                                <RollInText text={item.name} />
                              </Link>
                              <span className="text-muted-foreground block truncate text-xs">
                                {provider?.label ?? "Application"} · {importScopeSummary(item)}
                              </span>
                              <span className="text-muted-foreground block truncate text-xs">
                                {countLabel(item.assistantIds.length, "Assistant")} ·{" "}
                                <span className="capitalize">{item.cadence}</span>
                              </span>
                              {item.error && (
                                <span className="block truncate text-xs text-red-700 dark:text-red-300">
                                  {item.error}
                                </span>
                              )}
                            </span>
                            </div>
                          </TableOpenCell>
                        </TableCell>
                        <TableCell className="align-top">
                          <StatusPill
                            status={statusFromTone(applicationImportStatusTone(item.status, item.enabled))}
                            animated={item.enabled && item.status === "syncing"}
                            title={item.error || undefined}
                            primaryText={<RollInText text={applicationImportStatusLabel(item.status, item.enabled)} />}
                          />
                          {item.enabled && item.nextSyncAt && (
                            <span className="text-muted-foreground block text-xs">
                              Next: {when(item.nextSyncAt, dates)}
                            </span>
                          )}
                          {lastRun?.skippedReasons.length ? (
                            <span
                              className="block truncate text-xs text-amber-700 dark:text-amber-300"
                              title={lastRun.skippedReasons
                                .map(
                                  (reason) =>
                                    `${reason.remoteId ?? "unknown"} (${reason.reason.replaceAll("_", " ")})`
                                )
                                .join(" · ")}
                            >
                              {lastRun.skippedReasons.length} skipped
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="align-top">
                          <Link
                            href={href}
                            className="text-primary press-text font-medium hover:underline tabular-nums"
                          >
                            <RollInText text={countLabel(documentCount, "Document")} />
                          </Link>
                        </TableCell>
                        <TableCell
                          className={`align-top tabular-nums ${lastRun && lastRun.failed > 0 ? "text-destructive font-medium" : "text-muted-foreground"}`}
                          title="Failed items in the latest synchronization"
                        >
                          {lastRun ? <RollingNumber value={lastRun.failed} /> : "—"}
                        </TableCell>
                        <TableCell className="text-muted-foreground align-top whitespace-nowrap">
                          <RollInText text={when(item.lastSyncedAt, dates)} />
                        </TableCell>
                        <TableCell className="align-top text-right">
                          {canEdit && (
                            <span className="inline-flex gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isPending || syncing || !item.enabled}
                                onClick={syncNow}
                              >
                                <RefreshCw className="size-3.5" /> Sync now
                              </Button>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label="Edit import"
                                title={
                                  syncing ? "Wait for synchronization to finish" : "Edit import"
                                }
                                disabled={syncing}
                                onClick={editImport}
                              >
                                <Settings2 className="size-4" />
                              </Button>
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    </TableRowMenu>
                  );
                })}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </section>

      {contextAssistantId && availableImports.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-sm font-medium">Available organization imports</h3>
          <div className="grid gap-2 md:grid-cols-2">
            {availableImports.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 rounded-xl border px-4 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    <RollInText text={item.name} />
                  </span>
                  <StatusPill
                    status={statusFromTone(applicationImportStatusTone(item.status, item.enabled))}
                    animated={item.enabled && item.status === "syncing"}
                    className="mt-1 capitalize"
                    primaryText={item.enabled ? item.status : "Disabled"}
                  />
                </span>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isPending}
                    onClick={() =>
                      run(
                        () =>
                          setApplicationImportAssistantsAction(item.id, [
                            ...item.assistantIds,
                            contextAssistantId,
                          ]),
                        "Import linked to this Assistant.",
                        "Could not link the import.",
                        false,
                        `link:${item.id}`
                      )
                    }
                  >
                    <RollInText
                      text={busy(item.id, "link") ? "Linking…" : "Link"}
                    />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <OAuthSetupDialog
        key={`oauth:${oauth?.provider ?? "closed"}:${oauth?.connectionId ?? "new"}`}
        provider={oauth?.provider ?? null}
        connectionId={oauth?.connectionId}
        initialName={oauth?.connectionName}
        configured={oauth ? oauthAvailability[oauth.provider].configured : false}
        showSetupGuide={canManageConnections}
        onClose={() => setOauth(null)}
      />
      {slackBotConnection && (
        <SlackBotDialog key={`slack-bot:${slackBotConnection.id}`} connection={slackBotConnection}
          assistants={assistants} onClose={() => setSlackBotConnection(null)} />
      )}
      <ImportDialog
        key={`import:${importing?.connection?.id ?? "closed"}:${importing?.editing?.id ?? "new"}`}
        connection={importing?.connection ?? null}
        editingImport={importing?.editing ?? null}
        assistants={assistants}
        contextAssistantId={contextAssistantId}
        onClose={() => setImporting(null)}
      />
      {confirmDeleteModal}
    </div>
  );
}
