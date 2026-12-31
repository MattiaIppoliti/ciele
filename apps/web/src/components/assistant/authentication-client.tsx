"use client";
import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  SSO_PROVIDER_LABELS,
  isAvailableSsoProvider,
  isOidcSsoConfig,
  type AvailableSsoProvider,
  type SsoConnectionConfig,
  type SsoProviderKind,
  type SsoValidationStatus,
} from "@agent-hub/core";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { useBrowserOrigin } from "@/lib/hooks/use-browser-origin";
import { Button, Card, CopyFeedbackIcon, Input, Label, PasswordInput, useCopyFeedback } from "@agent-hub/ui";
import { Switch } from "@/components/ui/motion-switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SectionTimeline,
  TimelineSection,
} from "@/components/settings/section-timeline";
import {
  disconnectSsoConnectionAction,
  setAssistantRequireSignInAction,
  setSsoConnectionAction,
  validateSsoConnectionAction,
} from "@/app/actions";
import { RollInText } from "@/components/motion/roll-in-text";
import {
  isRedirectError,
  useConfirmDelete,
} from "@/components/ui/confirm-delete-modal";

interface ConnectionView {
  provider: SsoProviderKind;
  config: SsoConnectionConfig;
  validationStatus: SsoValidationStatus;
}

/**
 * Identity-claim choices (#662). "none" keeps the personalization-free
 * default: only the opaque subject is captured at sign-in.
 */
const IDENTITY_CLAIMS: Array<{ value: string; label: string }> = [
  { value: "none", label: "Off, subject only" },
  { value: "email", label: "Email address (email claim)" },
  { value: "preferred_username", label: "Username (preferred_username claim)" },
];

interface ProviderSetup {
  /** Where to create the application, and what to do with the URLs below. */
  intro: string;
  clientIdLabel: string;
  clientIdPlaceholder: string;
  secretPlaceholder: string;
  /** The one setting beside the ID and the secret, and the input it fills. */
  extra: { name: "tenantId" | "issuer" | "hostedDomain"; label: string; placeholder: string; hint?: string };
}

const PROVIDER_SETUP: Record<AvailableSsoProvider, ProviderSetup> = {
  entra: {
    intro:
      "Register an app in the Entra admin center, then paste its credentials here. Add these URLs to the app's Web platform first.",
    clientIdLabel: "Application (client) ID",
    clientIdPlaceholder: "00000000-0000-0000-0000-000000000000",
    secretPlaceholder: "Value from Certificates & secrets",
    extra: {
      name: "tenantId",
      label: "Directory (tenant) ID",
      placeholder: "00000000-0000-0000-0000-000000000000",
    },
  },
  okta: {
    intro:
      "In the Okta Admin Console, create an OIDC web application with this sign-in redirect URI, then paste its credentials here.",
    clientIdLabel: "Client ID",
    clientIdPlaceholder: "0oa…",
    secretPlaceholder: "Value from Client Credentials",
    extra: {
      name: "issuer",
      label: "Okta domain",
      placeholder: "acme.okta.com",
      hint: "For a custom authorization server, enter its full issuer URL.",
    },
  },
  auth0: {
    intro:
      "In the Auth0 Dashboard, create a Regular Web Application, add this URL to Allowed Callback URLs, then paste its credentials here.",
    clientIdLabel: "Client ID",
    clientIdPlaceholder: "From the application's settings",
    secretPlaceholder: "From the application's settings",
    extra: { name: "issuer", label: "Auth0 domain", placeholder: "acme.eu.auth0.com" },
  },
  google: {
    intro:
      "In the Google Cloud console, create an OAuth client of type Web application with this redirect URI, then paste its credentials here.",
    clientIdLabel: "Client ID",
    clientIdPlaceholder: "….apps.googleusercontent.com",
    secretPlaceholder: "Value from the OAuth client",
    extra: {
      name: "hostedDomain",
      label: "Workspace domain",
      placeholder: "acme.com",
      hint: "Only accounts of this Google Workspace can sign in.",
    },
  },
  clerk: {
    intro:
      "In the Clerk Dashboard, create an OAuth application with this redirect URI and the openid, profile and email scopes, then paste its credentials here.",
    clientIdLabel: "Client ID",
    clientIdPlaceholder: "From the OAuth application",
    secretPlaceholder: "From the OAuth application",
    extra: { name: "issuer", label: "Frontend API URL", placeholder: "clerk.acme.com" },
  },
  oidc: {
    intro:
      "Register a confidential web application with this redirect URI at your provider, for example Keycloak, then paste its credentials here.",
    clientIdLabel: "Client ID",
    clientIdPlaceholder: "From your provider",
    secretPlaceholder: "From your provider",
    extra: {
      name: "issuer",
      label: "Issuer URL",
      placeholder: "https://login.acme.com/realms/main",
      hint: "Ciele reads the provider's settings from this address.",
    },
  },
};

const PROVIDERS = Object.keys(PROVIDER_SETUP) as AvailableSsoProvider[];

/** Entra's usernames are set by the directory. Elsewhere a person can pick their own. */
const claimsFor = (provider: AvailableSsoProvider) =>
  IDENTITY_CLAIMS.filter((claim) => provider === "entra" || claim.value !== "preferred_username");

const extraValue = (config: SsoConnectionConfig) =>
  isOidcSsoConfig(config) ? (config.hostedDomain ?? config.issuer) : config.tenantId;

const claimLabel = (value: string) =>
  IDENTITY_CLAIMS.find((c) => c.value === value)?.label ?? value;

function CopyField({ label, value }: { label: string; value: string }) {
  const { copyText, isCopied } = useCopyFeedback<string>();
  const copied = isCopied(value);

  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex items-center gap-2">
        <code
          title={value}
          className="bg-muted text-muted-foreground min-w-0 flex-1 truncate rounded-md px-2.5 py-1.5 text-xs"
        >
          {value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={copied ? `${label} copied` : `Copy ${label}`}
          onClick={async () => {
            if (!(await copyText(value, value))) toast.error(`Could not copy the ${label}`);
          }}
        >
          <CopyFeedbackIcon copied={copied} className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: SsoValidationStatus }) {
  return (
    <StatusPill
      status={status === "valid" ? "online" : status === "invalid" ? "error" : "offline"}
      primaryText={<RollInText text={status === "valid" ? "Validated" : status === "invalid" ? "Invalid" : "Not validated"} />}
    />
  );
}

export function AuthenticationClient({
  assistantId,
  requireSignIn,
  connection,
  canManageConnection,
  canEdit,
}: {
  assistantId: string;
  requireSignIn: boolean;
  connection: ConnectionView | null;
  canManageConnection: boolean;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [clientId, setClientId] = useState("");
  const [chosenProvider, setChosenProvider] = useState<AvailableSsoProvider>("entra");
  const [extra, setExtra] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [identityClaim, setIdentityClaim] = useState("none");
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  const origin = useBrowserOrigin();
  const provider =
    connection && isAvailableSsoProvider(connection.provider) ? connection.provider : chosenProvider;
  const setup = PROVIDER_SETUP[provider];
  const redirectUri = `${origin}/api/sso/${provider}/callback`;
  const logoutUri = `${origin}/api/sso/${provider}/logout`;

  const chooseProvider = (next: string | null) => {
    if (!next || !isAvailableSsoProvider(next)) return;
    // One provider's credentials are never another's.
    setClientId("");
    setExtra("");
    setClientSecret("");
    setIdentityClaim("none");
    setChosenProvider(next);
  };

  const run = (fn: () => Promise<void>, failed: string) =>
    startTransition(async () => {
      try {
        await fn();
      } catch (error) {
        if (isRedirectError(error)) throw error;
        toast.error(actionErrorMessage(error, failed));
      }
    });

  const connect = () =>
    run(async () => {
      const result = await setSsoConnectionAction({
        provider,
        clientId,
        [setup.extra.name]: extra,
        clientSecret,
        identityClaim: identityClaim === "none" ? undefined : identityClaim,
      });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      setClientId("");
      setExtra("");
      setClientSecret("");
      setIdentityClaim("none");
      toast.success("Connection saved, validate it to confirm the credentials.");
      router.refresh();
    }, "Could not save the connection.");

  const validate = () =>
    run(async () => {
      const result = await validateSsoConnectionAction();
      if (result.ok) toast.success("Connection validated.");
      else toast.error(result.error ?? "Validation failed.");
      router.refresh();
    }, "Could not validate the connection.");

  const disconnect = () =>
    confirmDelete({
      title: `Disconnect ${SSO_PROVIDER_LABELS[provider]}?`,
      description:
        "The stored credentials are removed. If sign-in is required, visitors can't get in until a provider is connected and validated again.",
      confirmLabel: "Disconnect",
      onConfirm: async () => {
        await disconnectSsoConnectionAction();
        toast.success("Provider disconnected.");
        router.refresh();
      },
    });

  const toggleEnforce = (next: boolean) =>
    run(async () => {
      await setAssistantRequireSignInAction(assistantId, next);
    }, next ? "Could not turn on required sign-in." : "Could not turn off required sign-in.");

  const enforceableWithoutValid =
    requireSignIn &&
    (!connection || connection.validationStatus !== "valid");

  return (
    <div className="pt-8">
      <SectionTimeline>
      {/* Identity provider setup / connection */}
      <TimelineSection title={connection ? SSO_PROVIDER_LABELS[provider] : "Identity provider"}>
      <Card size="sm" className="gap-0 p-4">
        {connection && (
          <div className="flex justify-end">
            <StatusBadge status={connection.validationStatus} />
          </div>
        )}
        {!connection && canManageConnection && (
          <div className="mb-4 space-y-1.5">
            <Label id="sso-provider">Provider</Label>
            <Select value={provider} onValueChange={chooseProvider}>
              <SelectTrigger aria-labelledby="sso-provider">
                <SelectValue>
                  {(v: string) => (isAvailableSsoProvider(v) ? SSO_PROVIDER_LABELS[v] : v)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {PROVIDERS.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {SSO_PROVIDER_LABELS[kind]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <p className="text-muted-foreground mt-1 text-sm">{setup.intro}</p>

        <div className="mt-4 grid gap-3">
          <CopyField label="Redirect URI" value={redirectUri} />
          {provider === "entra" && <CopyField label="Front-channel logout URL" value={logoutUri} />}
        </div>

        {connection ? (
          <div className="mt-6 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{setup.clientIdLabel}</Label>
                <code
                  title={connection.config.clientId}
                  className="bg-muted block truncate rounded-md px-2.5 py-1.5 text-xs"
                >
                  {connection.config.clientId}
                </code>
              </div>
              <div className="space-y-1.5">
                <Label>{setup.extra.label}</Label>
                <code
                  title={extraValue(connection.config)}
                  className="bg-muted block truncate rounded-md px-2.5 py-1.5 text-xs"
                >
                  {extraValue(connection.config)}
                </code>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Identity claim</Label>
              <code
                title={
                  connection.config.identityClaim
                    ? claimLabel(connection.config.identityClaim)
                    : "Off, subject only"
                }
                className="bg-muted block truncate rounded-md px-2.5 py-1.5 text-xs"
              >
                {connection.config.identityClaim
                  ? claimLabel(connection.config.identityClaim)
                  : "Off, subject only"}
              </code>
              <p className="text-muted-foreground text-xs">
                The verified claim identifies the signed-in user. Reconnect to change it.
              </p>
            </div>
            <p className="text-muted-foreground text-xs">
              Client secret is stored securely and never shown again.
            </p>
            {canManageConnection && (
              <div className="flex flex-wrap gap-2">
                <Button loading={isPending} onClick={validate} disabled={isPending}>
                  Validate connection
                </Button>
                <Button
                  variant="ghost"
                  onClick={disconnect}
                  disabled={isPending}
                >
                  Disconnect
                </Button>
              </div>
            )}
          </div>
        ) : canManageConnection ? (
          <div className="mt-6 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="sso-client-id">{setup.clientIdLabel}</Label>
              <Input
                id="sso-client-id"
                name="clientId"
                autoComplete="off"
                spellCheck={false}
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder={setup.clientIdPlaceholder}
                // The hint is not a value: Tab moves on instead of filling it in.
                data-text-completion="off"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sso-extra">{setup.extra.label}</Label>
              <Input
                id="sso-extra"
                aria-describedby={setup.extra.hint ? "sso-extra-hint" : undefined}
                name={setup.extra.name}
                autoComplete="off"
                spellCheck={false}
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
                placeholder={setup.extra.placeholder}
                // The hint is not a value: Tab moves on instead of filling it in.
                data-text-completion="off"
              />
              {setup.extra.hint && (
                <p id="sso-extra-hint" className="text-muted-foreground text-xs">
                  {setup.extra.hint}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sso-client-secret">Client secret</Label>
              <PasswordInput
                id="sso-client-secret"
                name="clientSecret"
                // Not the admin's own password: keep the manager from filling it.
                autoComplete="new-password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={setup.secretPlaceholder}
              />
            </div>
            <div className="space-y-1.5">
              <Label id="sso-identity-claim">Identity claim</Label>
              <Select
                value={identityClaim}
                onValueChange={(v) => setIdentityClaim(v ?? "none")}
              >
                <SelectTrigger aria-labelledby="sso-identity-claim">
                  <SelectValue>{(v: string) => claimLabel(v)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {claimsFor(provider).map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">
                Optional. Matches signed-in users to your data. Off keeps them anonymous.
              </p>
            </div>
            <Button loading={isPending}
              onClick={connect}
              disabled={
                isPending || !clientId.trim() || !extra.trim() || !clientSecret.trim()
              }
            >
              Connect
            </Button>
          </div>
        ) : (
          <p className="text-muted-foreground mt-6 text-sm">
            You don&apos;t have permission to manage this organization&apos;s SSO
            connection.
          </p>
        )}
      </Card>
      </TimelineSection>

      {/* Enforcement */}
      <TimelineSection title="Require sign-in">
      <Card size="sm" className="gap-0 p-4">
        <div className="flex items-center justify-between gap-4">
          <p className="text-muted-foreground text-sm">
            When on, visitors must sign in before this assistant will chat.
          </p>
          <Switch
            aria-label="Require sign-in"
            checked={requireSignIn}
            disabled={!canEdit || isPending}
            onCheckedChange={toggleEnforce}
          />
        </div>
        {enforceableWithoutValid && (
          <p role="status" className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            Sign-in is required but no provider is validated yet, so visitors can&apos;t get in.
          </p>
        )}
      </Card>
      </TimelineSection>
      </SectionTimeline>
      {confirmDeleteModal}
    </div>
  );
}
