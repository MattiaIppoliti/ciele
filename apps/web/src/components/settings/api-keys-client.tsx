"use client";

import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import { SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { useMemo, useState, useTransition } from "react";
import type { OrgApiKey } from "@agent-hub/core";
import { Ban, BookOpen, ChevronDown, KeyRound, Plus, Trash2, TriangleAlert } from "lucide-react";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { createApiKeyAction, deleteApiKeyAction, revokeApiKeyAction } from "@/app/actions";
import { MorphingModal } from "@/components/motion/morphing-modal";
import { RollInText } from "@/components/motion/roll-in-text";
import { Table, type TableColumn } from "@/components/motion/table";

import { roleLabel } from "@/lib/rbac";
import { assignableRoleChoices, type RoleChoice } from "@/lib/member-rows";
import { DialogBody, DialogFooter,
  Badge,
  Button,
  CopyFeedbackIcon,
  Hint,
  Input,
  useCopyFeedback,
} from "@agent-hub/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDates } from "@/components/date-format-provider";
import { ModalHeader } from "@/components/ui/modal-header";

/** The two confirmations a key row can ask for: revoke an active key, delete a revoked one. */
const CONFIRM = {
  revoke: {
    verb: "Revoke",
    icon: TriangleAlert,
    buttonIcon: Ban,
    body: "Anything using this key stops working immediately. This cannot be undone; you can always create a new key.",
    run: revokeApiKeyAction,
    done: "API key revoked",
  },
  delete: {
    verb: "Delete",
    icon: Trash2,
    buttonIcon: Trash2,
    body: "The key is already revoked. Deleting it removes it from this list for good.",
    run: deleteApiKeyAction,
    done: "API key deleted",
  },
} as const;

export function ApiKeysClient({
  keys,
  roles,
  capabilities,
  isOwner,
  demo,
  apiDocumentationUrl,
}: {
  keys: OrgApiKey[];
  /** Every Role of the Organization; a key can carry any of them. */
  roles: RoleChoice[];
  /** Caps the Roles offered for a new key at what the signed-in Member holds. */
  capabilities: readonly string[];
  isOwner: boolean;
  demo: boolean;
  apiDocumentationUrl: string;
}) {
  const dates = useDates();
  const [name, setName] = useState("");
  const assignable = useMemo(
    () => assignableRoleChoices(roles, { canManageOwners: isOwner, capabilities }),
    [roles, isOwner, capabilities]
  );
  const [roleId, setRoleId] = useState<string>(
    () => (assignable.find((item) => item.key === "viewer") ?? assignable[0])?.id ?? ""
  );
  const role = assignable.find((item) => item.id === roleId) ?? assignable[0];
  const [mintedSecret, setMintedSecret] = useState<string | null>(null);
  // The secret cannot be shown twice, so a stray Escape or backdrop click must
  // not throw it away before it was copied.
  const [secretCopied, setSecretCopied] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [pending, setPending] = useState<{
    key: OrgApiKey;
    action: keyof typeof CONFIRM;
  } | null>(null);
  const [isPending, startTransition] = useTransition();
  const { copyText, isCopied } = useCopyFeedback<string>();

  function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        if (!role) throw new Error("Choose a role for the key");
        const { secret } = await createApiKeyAction(name, role.id);
        setSecretCopied(false);
        setConfirmingClose(false);
        setMintedSecret(secret);
        setName("");
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not create the key"));
      }
    });
  }

  function handleConfirm() {
    if (!pending || isPending) return;
    const { verb, run, done } = CONFIRM[pending.action];
    startTransition(async () => {
      try {
        await run(pending.key.id);
        toast.success(done);
        setPending(null);
      } catch (error) {
        toast.error(actionErrorMessage(error, `Could not ${verb.toLowerCase()} the key`));
      }
    });
  }

  function closeSecret() {
    setMintedSecret(null);
    setConfirmingClose(false);
  }

  const columns: TableColumn<OrgApiKey>[] = [
    {
      key: "name",
      header: "Name",
      accessor: (key) => key.name,
      sortable: true,
      width: "30%",
      cell: (key) => (
        <div className="flex min-w-0 items-center gap-3">
          <span className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-full">
            <KeyRound className="text-foreground/70 size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium"><RollInText text={key.name} /></p>
            <p className="text-muted-foreground truncate font-mono text-xs">
              <RollInText text={`${key.secretHint}…`} />
            </p>
          </div>
        </div>
      ),
    },
    {
      key: "role",
      filterOptions: roles.map((item) => ({ value: item.name, label: item.name })),
      filterLabel: "Role",
      header: "Role",
      accessor: (key) => key.roleName ?? roleLabel(key.role),
      sortable: true,
      width: "14%",
      cell: (key) => (
        <Badge variant="outline">
          <RollInText text={key.roleName ?? roleLabel(key.role)} />
        </Badge>
      ),
    },
    {
      key: "created",
      header: "Created",
      accessor: (key) => key.createdAt,
      sortable: true,
      width: "16%",
      hideBelowSm: true,
      cell: (key) => (
        <span className="text-muted-foreground"><RollInText text={dates.day(key.createdAt)} /></span>
      ),
    },
    {
      key: "lastUsed",
      header: "Last used",
      accessor: (key) => key.lastUsedAt ?? "",
      sortable: true,
      width: "16%",
      hideBelowSm: true,
      cell: (key) => (
        <span className="text-muted-foreground">
          <RollInText text={key.lastUsedAt ? dates.day(key.lastUsedAt) : "Never"} />
        </span>
      ),
    },
    {
      key: "status",
      filterOptions: [{ value: "active", label: "Active" }, { value: "revoked", label: "Revoked" }],
      filterLabel: "Status",
      filterAnyLabel: "All statuses",
      header: "Status",
      accessor: (key) => (key.revokedAt ? "revoked" : "active"),
      sortable: true,
      width: "12%",
      cell: (key) =>
        key.revokedAt ? (
          <StatusPill status="offline" primaryText={<RollInText text="Revoked" />} />
        ) : (
          <StatusPill status="online" primaryText={<RollInText text="Active" />} />
        ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      width: "12%",
      cell: (key) =>
        key.revokedAt ? (
          <Hint label="Delete key">
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Delete ${key.name}`}
              onClick={() => setPending({ key, action: "delete" })}
            >
              <AnimatedIcon icon={Trash2} size={16} />
            </Button>
          </Hint>
        ) : (
          <Hint label="Revoke key">
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Revoke ${key.name}`}
              onClick={() => setPending({ key, action: "revoke" })}
            >
              <AnimatedIcon icon={Ban} size={16} />
            </Button>
          </Hint>
        ),
    },
  ];

  const dialog = pending ? { ...CONFIRM[pending.action], name: pending.key.name } : null;

  return (
    <div className={`mt-8 ${isPending ? "opacity-70" : ""}`}>
      <SettingsSections>
        <SettingsSection title="API keys">
          <div className="space-y-4">
            <Button
              size="sm"
              variant="outline"
              render={
                <a
                  href={apiDocumentationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              <BookOpen className="size-4" /> API Documentation
            </Button>
            {demo && (
              <Badge variant="secondary" className="text-muted-foreground">
                Demo mode, API keys are not persisted
              </Badge>
            )}

            <Table
              title="API keys"
              data={keys}
              columns={columns}
              getRowId={(key) => key.id}
              emptyState="No API keys yet, you'll need one to call the API, CLI or MCP server."
              noun="API key"
              rowMenu={(key) => ({
                title: key.name,
                actions: [key.revokedAt
                  ? { label: "Delete key", icon: Trash2, destructive: true, onSelect: () => setPending({ key, action: "delete" }) }
                  : { label: "Revoke key", icon: Ban, destructive: true, onSelect: () => setPending({ key, action: "revoke" }) }],
              })}
            />
          </div>
        </SettingsSection>

        <SettingsSection title="Create key" boxed>
          <p className="text-muted-foreground text-sm">
            The secret is shown only once. Store it somewhere safe.
          </p>
          <form onSubmit={handleCreate} className="mt-3 flex flex-wrap gap-2">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Key name (e.g. CI deploy)"
              aria-label="Key name"
              autoComplete="off"
              className="w-64"
              required
            />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={`Role: ${role?.name ?? "none"}`}
                  />
                }
              >
                <RollInText text={role?.name ?? "Choose a role"} />
                <ChevronDown className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {assignable.map((item) => (
                  <DropdownMenuItem
                    key={item.id}
                    onClick={() => setRoleId(item.id)}
                  >
                    {item.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button loading={isPending} type="submit" disabled={isPending}>
              <Plus className="size-4" />
              <RollInText text={isPending ? "Creating…" : "Create key"} />
            </Button>
          </form>
        </SettingsSection>
      </SettingsSections>

      {/* The one and only time the plaintext secret exists client-side. */}
      <MorphingModal
        viewId={mintedSecret ? "secret" : null}
        title="Your new API key"
        onClose={() => {
          if (secretCopied) closeSecret();
          else setConfirmingClose(true);
        }}
        placement="bottom"
      >
        <div className="ui-modal-stack">
          <ModalHeader icon={KeyRound} tone="neutral">Your new API key</ModalHeader>
          <DialogBody>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              Copy it now: this is the only time it will be shown. Only a hash
              is stored on our side.
            </p>
            <Button
              variant="secondary"
              size="sm"
              wrap
              type="button"
              aria-label="Copy API key"
              onClick={() =>
                mintedSecret &&
                void copyText("minted", mintedSecret).then((ok) => {
                  if (ok) {
                    setSecretCopied(true);
                    setConfirmingClose(false);
                    toast.success("API key copied");
                  } else {
                    toast.error("Could not copy the key");
                  }
                })
              }
              className="flex w-full text-left font-mono break-all"
            >
              {mintedSecret}
              <CopyFeedbackIcon
                copied={isCopied("minted")}
                className="size-4 shrink-0"
              />
            </Button>
            {confirmingClose && (
              <p role="alert" className="text-destructive text-sm">
                You have not copied this key. Once you close this, it cannot be
                shown again.
              </p>
            )}
          </DialogBody>
          <DialogFooter className="flex justify-end">
            {secretCopied || confirmingClose ? (
              <Button
                variant={secretCopied ? "default" : "destructive"}
                onClick={closeSecret}
              >
                <RollInText
                  text={secretCopied ? "Done" : "Close without copying"}
                />
              </Button>
            ) : (
              <Button onClick={() => setConfirmingClose(true)}>Done</Button>
            )}
          </DialogFooter>
        </div>
      </MorphingModal>

      <MorphingModal
        viewId={pending?.action ?? null}
        title={dialog ? `${dialog.verb} “${dialog.name}”?` : "API key"}
        onClose={() => !isPending && setPending(null)}
        placement="bottom"
      >
        {dialog && (
          <div className="ui-modal-stack">
            <ModalHeader icon={dialog.icon}>
                  {dialog.verb} &ldquo;
                  <RollInText text={dialog.name} />
                  &rdquo;?</ModalHeader>
            <DialogBody>
              <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
                {dialog.body}
              </p>
            </DialogBody>
            <DialogFooter className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => setPending(null)}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                loading={isPending}
                variant="destructive"
                onClick={handleConfirm}
                disabled={isPending}
              >
                <dialog.buttonIcon className="size-4" /> {dialog.verb} key
              </Button>
            </DialogFooter>
          </div>
        )}
      </MorphingModal>
    </div>
  );
}
