"use client";
import { StatusBadge } from "@/components/spaceui/status-badge";

import { EmptyState } from "@/components/ui/empty-state";

import { useId, useState, useTransition } from "react";
import {
  endpointPathParams,
  HTTP_FLOW_METHODS,
  type ApiEndpointSpec,
  type ApiIntegrationAuthType,
} from "@agent-hub/core";
import { Plus, Trash2 } from "lucide-react";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import {
  deleteApiIntegrationAction,
  setApiIntegrationAction,
  type ApiIntegrationView,
} from "@/app/actions";
import { Button, Hint, Input, Label } from "@agent-hub/ui";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { RollInText } from "@/components/motion/roll-in-text";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";
import { apiIntegrationProblem } from "./api-integration-problem";

/**
 * The API integration editor (spec #559): one base URL, one credential, and the
 * endpoint catalogue the assistant's model discovers, reads and queries through
 * three generic tools.
 *
 * The catalogue is not decoration: it is the allow-list. A path the model
 * produces is matched against these entries before any request goes out, so the
 * copy here says so: describing an endpoint is what makes it reachable, and
 * removing one is what makes it unreachable.
 *
 * The credential is write-only. It arrives sealed-at-rest and never comes back
 * to the browser; the field shows whether one is set, and saving without
 * touching it keeps it.
 */

const AUTH_LABELS: Record<ApiIntegrationAuthType, string> = {
  none: "None",
  bearer: "Bearer token",
  api_key: "API key header",
  basic: "Basic auth",
};

interface EndpointDraft {
  key: string;
  id: string;
  name: string;
  method: ApiEndpointSpec["method"];
  path: string;
  purpose: string;
  /** One per line: `name | path|query|header | type | description | required | server value` */
  params: string;
  /** Comma-separated. */
  responseKeys: string;
  /**
   * Where this endpoint wants an idempotency key (#901). Two fields rather
   * than one parsed string: a string had a spelling that saved as UNDECLARED
   * while the form said the endpoint was protected, which is the exact
   * "looks protected and is not" failure this feature exists to remove.
   * An empty name means the endpoint takes no key, which is a real answer.
   */
  idempotencyIn: "header" | "body";
  idempotencyName: string;
}

let draftSeq = 0;
function newKey(): string {
  draftSeq += 1;
  return `draft-${draftSeq}`;
}

function draftFrom(endpoint: ApiEndpointSpec): EndpointDraft {
  const inPath = new Set(endpointPathParams(endpoint));
  return {
    key: newKey(),
    id: endpoint.id,
    name: endpoint.name,
    method: endpoint.method,
    path: endpoint.path,
    purpose: endpoint.purpose,
    params: (endpoint.params ?? [])
      .map((p) =>
        [
          p.name,
          p.in ?? (inPath.has(p.name) ? "path" : "query"),
          p.type ?? "string",
          p.description ?? "",
          p.required ? "required" : "",
          p.value ?? "",
        ]
          .join(" | ")
          .replace(/(\s\|\s*)+$/, "")
      )
      .join("\n"),
    responseKeys: (endpoint.responseKeys ?? []).join(", "),
    idempotencyIn: endpoint.idempotency?.in ?? "header",
    idempotencyName: endpoint.idempotency?.name ?? "",
  };
}

function emptyDraft(): EndpointDraft {
  return {
    key: newKey(),
    id: crypto.randomUUID(),
    name: "",
    method: "GET",
    path: "",
    purpose: "",
    params: "",
    responseKeys: "",
    idempotencyIn: "header",
    idempotencyName: "",
  };
}

function parseParams(text: string): ApiEndpointSpec["params"] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name = "", where = "", type = "", description = "", flag = "", value = ""] = line
        .split("|")
        .map((part) => part.trim());
      return {
        name,
        in:
          where.toLowerCase() === "path"
            ? ("path" as const)
            : where.toLowerCase() === "header"
              ? ("header" as const)
              : ("query" as const),
        type:
          type === "number" || type === "boolean"
            ? (type as "number" | "boolean")
            : ("string" as const),
        description: description || undefined,
        required: flag.toLowerCase() === "required",
        ...(value ? { value } : {}),
      };
    })
    .filter((param) => param.name);
}

function toEndpoint(draft: EndpointDraft): ApiEndpointSpec {
  return {
    id: draft.id,
    name: draft.name.trim() || draft.path.trim(),
    method: draft.method,
    path: draft.path.trim().startsWith("/")
      ? draft.path.trim()
      : `/${draft.path.trim()}`,
    purpose: draft.purpose.trim(),
    params: parseParams(draft.params),
    responseKeys: draft.responseKeys
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean),
    ...(draft.idempotencyName.trim()
      ? {
          idempotency: {
            in: draft.idempotencyIn,
            name: draft.idempotencyName.trim(),
          },
        }
      : {}),
  };
}

/**
 * What a save would send, as one comparable string. Drafts carry a render key
 * that changes on every load, so the comparison runs over `toEndpoint`.
 */
function snapshotOf(fields: {
  name: string;
  baseUrl: string;
  authType: ApiIntegrationAuthType;
  authHeaderName: string;
  authUsername: string;
  endpoints: EndpointDraft[];
}): string {
  return JSON.stringify({ ...fields, endpoints: fields.endpoints.map(toEndpoint) });
}

export function ApiIntegrationEditor({
  assistantId,
  integration,
  canEdit,
}: {
  assistantId: string;
  integration: ApiIntegrationView | null;
  canEdit: boolean;
}) {
  const [name, setName] = useState(integration?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(integration?.baseUrl ?? "");
  const [authType, setAuthType] = useState<ApiIntegrationAuthType>(
    integration?.authType ?? "none"
  );
  const [authHeaderName, setAuthHeaderName] = useState(
    integration?.authHeaderName ?? ""
  );
  const [authUsername, setAuthUsername] = useState(
    integration?.authUsername ?? ""
  );
  /** null = leave the stored credential alone; a string = set (or clear) it. */
  const [credential, setCredential] = useState<string | null>(null);
  const [hasCredential, setHasCredential] = useState(
    integration?.hasCredential ?? false
  );
  const [endpoints, setEndpoints] = useState<EndpointDraft[]>(
    integration?.endpoints.map(draftFrom) ?? []
  );
  const [configured, setConfigured] = useState(integration !== null);
  const [pending, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const fieldId = useId();
  // Key order is the snapshot's JSON order, so all three uses spread this.
  const fields = { name, baseUrl, authType, authHeaderName, authUsername };
  const current = snapshotOf({ ...fields, endpoints });
  const [saved, setSaved] = useState(current);
  const dirty = credential !== null || current !== saved;

  // A reload, or a link out of the section, would drop a described catalogue
  // nobody saved.
  useUnsavedChanges({ dirty, saving: pending, confirmDelete });

  function patchEndpoint(key: string, patch: Partial<EndpointDraft>) {
    setEndpoints((prev) =>
      prev.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft))
    );
  }

  function save() {
    const problem = apiIntegrationProblem({ baseUrl, endpoints });
    if (problem) {
      toast.error(problem);
      return;
    }
    startTransition(async () => {
      try {
        const result = await setApiIntegrationAction(assistantId, {
          ...fields,
          ...(credential === null ? {} : { credential }),
          endpoints: endpoints.map(toEndpoint),
        });
        if (result.error) {
          toast.error(result.error);
          return;
        }
        if (credential !== null) setHasCredential(credential !== "");
        setCredential(null);
        setConfigured(true);
        setSaved(current);
        toast.success("API integration saved");
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not save the integration"));
      }
    });
  }

  function remove() {
    confirmDelete({
      title: "Remove this API integration?",
      description:
        "The assistant stops querying this API at once, and the stored credential and endpoint catalogue are deleted.",
      confirmLabel: "Remove integration",
      // Returned, not wrapped: the modal awaits it for its pending state and
      // turns a rejection into a toast.
      onConfirm: async () => {
        await deleteApiIntegrationAction(assistantId);
        setConfigured(false);
        setEndpoints([]);
        setHasCredential(false);
        setCredential(null);
        setSaved(snapshotOf({ ...fields, endpoints: [] }));
        toast.success("API integration removed");
      },
    });
  }

  return (
    <section>
      {confirmDeleteModal}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-muted-foreground text-sm">
            One API the assistant can query while answering. The model reads this
            catalogue, asks for the contract of the endpoints it needs, then calls
            them with the path values it learned in the conversation.{" "}
            <strong className="font-medium">
              Only a described endpoint can be reached.
            </strong>{" "}
            A path this catalogue does not cover is refused before any request
            is made.
          </p>
        </div>
      </div>

      {configured && authType !== "none" && !hasCredential && <StatusBadge status="error" primaryText="Needs setup" className="mt-3" />}
      <div className="mt-4 space-y-4">
        <div className="flex flex-wrap gap-3">
          <div className="w-48 space-y-2">
            <Label htmlFor="api-name">Name</Label>
            <Input
              id="api-name"
              placeholder="Service desk API"
              value={name}
              disabled={!canEdit}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <Label htmlFor="api-base-url">Base URL (https)</Label>
            <Input
              id="api-base-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://api.example.com/v1"
              value={baseUrl}
              disabled={!canEdit}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-3">
          <div className="w-44 space-y-2">
            <Label htmlFor="api-auth-type">Authentication</Label>
            <Select
              value={authType}
              disabled={!canEdit}
              onValueChange={(value) =>
                setAuthType(value as ApiIntegrationAuthType)
              }
            >
              <SelectTrigger id="api-auth-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(AUTH_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {authType === "api_key" && (
            <div className="w-44 space-y-2">
              <Label htmlFor="api-header">Header name</Label>
              <Input
                id="api-header"
                placeholder="x-api-key"
                value={authHeaderName}
                disabled={!canEdit}
                onChange={(e) => setAuthHeaderName(e.target.value)}
              />
            </div>
          )}
          {authType === "basic" && (
            <div className="w-44 space-y-2">
              <Label htmlFor="api-username">Username</Label>
              <Input
                id="api-username"
                autoComplete="off"
                spellCheck={false}
                value={authUsername}
                disabled={!canEdit}
                onChange={(e) => setAuthUsername(e.target.value)}
              />
            </div>
          )}
          {authType !== "none" && (
            <div className="min-w-56 flex-1 space-y-2">
              <Label htmlFor="api-credential">
                {authType === "basic" ? "Password" : "Token / key"}
              </Label>
              <Input
                id="api-credential"
                type="password"
                // A service credential, not the admin's own login: keep the
                // browser and password managers from filling or saving it.
                autoComplete="new-password"
                data-1p-ignore
                data-lpignore="true"
                placeholder={
                  hasCredential
                    ? "•••••••• stored, type to replace"
                    : "Paste the credential"
                }
                value={credential ?? ""}
                disabled={!canEdit}
                onChange={(e) => setCredential(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                Stored encrypted and never shown again. Leave blank to keep the
                one already stored.
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <Label>Endpoint catalogue</Label>
          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEndpoints((prev) => [...prev, emptyDraft()])}
            >
              <AnimatedIcon icon={Plus} size={16} /> Add endpoint
            </Button>
          )}
        </div>

        {endpoints.length === 0 && (
          <EmptyState size="sm" title="No endpoints yet"  />
        )}

        {endpoints.map((draft) => {
          const id = (field: string) => `${fieldId}-${draft.key}-${field}`;
          return (
          <div key={draft.key} className="space-y-3 rounded-lg border px-4 py-3">
            <div className="flex flex-wrap gap-3">
              <div className="w-28 space-y-2">
                <Label htmlFor={id("method")}>Method</Label>
                <Select
                  value={draft.method}
                  disabled={!canEdit}
                  onValueChange={(method) =>
                    patchEndpoint(draft.key, {
                      method: method as ApiEndpointSpec["method"],
                    })
                  }
                >
                  <SelectTrigger id={id("method")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {HTTP_FLOW_METHODS.map((method) => (
                      <SelectItem key={method} value={method}>
                        {method}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <Label htmlFor={id("path")}>
                  Path, put path parameters in {"{braces}"}
                </Label>
                <Input
                  id={id("path")}
                  spellCheck={false}
                  placeholder="/tickets/{ticketId}/comments"
                  value={draft.path}
                  disabled={!canEdit}
                  onChange={(e) =>
                    patchEndpoint(draft.key, { path: e.target.value })
                  }
                />
              </div>
              {canEdit && (
                <div className="flex items-end">
                  <Hint label="Remove endpoint">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remove endpoint"
                      onClick={() =>
                        setEndpoints((prev) =>
                          prev.filter((e) => e.key !== draft.key)
                        )
                      }
                    >
                      <AnimatedIcon icon={Trash2} size={16} />
                    </Button>
                  </Hint>
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              <div className="w-48 space-y-2">
                <Label htmlFor={id("name")}>Name</Label>
                <Input
                  id={id("name")}
                  placeholder="Ticket comments"
                  value={draft.name}
                  disabled={!canEdit}
                  onChange={(e) =>
                    patchEndpoint(draft.key, { name: e.target.value })
                  }
                />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <Label htmlFor={id("purpose")}>Purpose, what it answers</Label>
                <Input
                  id={id("purpose")}
                  placeholder="The comments on one ticket"
                  value={draft.purpose}
                  disabled={!canEdit}
                  onChange={(e) =>
                    patchEndpoint(draft.key, { purpose: e.target.value })
                  }
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor={id("params")}>
                Parameters, one per line: name | path, query or header | type |
                description | required | server value. Server values may use
                {" {{identity.subject}} or {{identity.claim}}"}.
              </Label>
              <Textarea
                id={id("params")}
                spellCheck={false}
                rows={2}
                placeholder={
                  "ticketId | path | string | The ticket identifier\ncustomer | header | string | | required | {{identity.claim}}"
                }
                value={draft.params}
                disabled={!canEdit}
                onChange={(e) =>
                  patchEndpoint(draft.key, { params: e.target.value })
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={id("response-keys")}>
                Response keys, comma separated
              </Label>
              <Input
                id={id("response-keys")}
                spellCheck={false}
                placeholder="items, total"
                value={draft.responseKeys}
                disabled={!canEdit}
                onChange={(e) =>
                  patchEndpoint(draft.key, { responseKeys: e.target.value })
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={id("idempotency-name")}>Idempotency key</Label>
              <div className="flex gap-2">
                <Select
                  value={draft.idempotencyIn}
                  onValueChange={(value) => {
                    if (value === null) return;
                    patchEndpoint(draft.key, {
                      idempotencyIn: value as "header" | "body",
                    });
                  }}
                  disabled={!canEdit}
                >
                  <SelectTrigger
                    className="h-9 w-32 shrink-0"
                    aria-label="Idempotency key location"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="header">Header</SelectItem>
                    <SelectItem value="body">Body field</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  id={id("idempotency-name")}
                  aria-label={
                    draft.idempotencyIn === "header"
                      ? "Idempotency key header name"
                      : "Idempotency key body field name"
                  }
                  spellCheck={false}
                  placeholder={
                    draft.idempotencyIn === "header"
                      ? "Idempotency-Key"
                      : "request_id"
                  }
                  value={draft.idempotencyName}
                  disabled={!canEdit}
                  onChange={(e) =>
                    patchEndpoint(draft.key, { idempotencyName: e.target.value })
                  }
                />
              </div>
              <p className="text-muted-foreground text-xs">
                {draft.method === "GET"
                  ? "A read repeats safely, so this endpoint needs no key."
                  : draft.idempotencyName.trim()
                    ? "A retry of the same call sends the same value, so your API can recognise it as one write."
                    : "Without a key, a retry of this call can write twice. Name what your API reads."}
              </p>
            </div>
          </div>
          );
        })}

        {canEdit && (
          <div className="flex gap-2">
            <Button loading={pending} onClick={save} disabled={pending}>
              <RollInText text={pending ? "Saving…" : "Save integration"} />
            </Button>
            {configured && (
              <Button variant="outline" onClick={remove} disabled={pending}>
                Remove integration
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
