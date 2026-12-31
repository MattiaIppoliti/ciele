"use client";

import { windowCornerRadius } from "@/lib/widget-style";
import { useRef, useState, useTransition } from "react";
import { parseAllowedDomains, type Assistant } from "@agent-hub/core";
import type { EmailAddressState } from "@ciele/ops";
import dynamic from "next/dynamic";
import { ExternalLink, Plane, RotateCcw, CloudOff } from "lucide-react";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { useBrowserOrigin } from "@/lib/hooks/use-browser-origin";
import { EMBED_SITES_WINDOW_DAYS, listHosts, unlistedEmbedHosts } from "@/lib/widget-embed-sites";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import {
  publishAssistantAction,
  republishAction,
  unpublishAssistantAction,
  updateAssistantAction,
} from "@/app/actions";
import { MorphingModal } from "@/components/motion/morphing-modal";
import {
  SectionTimeline,
  TimelineSection,
} from "@/components/settings/section-timeline";
import { celebrate } from "@/lib/celebration";
import { SlideToConfirm } from "@/components/ui/slide-to-confirm";
import { DialogBody, DialogFooter,
  Badge,
  Button,
  Card,
  CopyFeedbackIcon,
  Input,
  Label,
  cn,
  useCopyFeedback,
} from "@agent-hub/ui";

import { RollInText } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import {
  isRedirectError,
  useConfirmDelete,
} from "@/components/ui/confirm-delete-modal";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";
import { useDates } from "@/components/date-format-provider";
import { ModalHeader } from "@/components/ui/modal-header";

// Only a deployment that receives email loads this section.
const EmailChannel = dynamic(
  () => import("@/components/assistant/email-channel").then((module) => module.EmailChannel),
  { loading: () => null },
);

interface PublicationSummary {
  id: string;
  version: number;
  createdAt: string;
}

function CopyBlock({ label, code }: { label: string; code: string }) {
  const { copyText, isCopied } = useCopyFeedback<string>();
  const copied = isCopied(code);

  async function copyCode() {
    if (await copyText(code, code)) toast.success("Copied");
    else toast.error("Could not copy the code");
  }

  return (
    <div>
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{label}</p>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Copy ${label}`}
          onClick={() => void copyCode()}
        >
          <CopyFeedbackIcon copied={copied} className="size-3.5" />
          <RollInText text={copied ? "Copied" : "Copy"} />
        </Button>
      </div>
      {/* Focusable: at phone width the snippet scrolls sideways, and a
          keyboard can only scroll what it can focus. */}
      <pre
        tabIndex={0}
        className="bg-muted focus-visible:ring-ring/50 mt-1 overflow-x-auto rounded-xl p-3 text-xs leading-relaxed outline-none focus-visible:ring-3"
      >
        {code}
      </pre>
    </div>
  );
}

export function PublishClient({
  assistant,
  publications,
  canPublish,
  recentHosts,
  email,
}: {
  assistant: Assistant;
  publications: PublicationSummary[];
  canPublish: boolean;
  /** Host names the Widget was recently loaded from, newest first. */
  recentHosts: string[];
  email: EmailAddressState;
}) {
  const dates = useDates();
  const [domains, setDomains] = useState(
    (assistant.allowedDomains ?? []).join(", ")
  );
  const [domainsError, setDomainsError] = useState("");
  const domainsRef = useRef<HTMLInputElement>(null);
  const [confirmView, setConfirmView] = useState<string | null>(null);
  // One transition per action, so saving the domains never reads as
  // "Publishing…" and each button reports only its own work.
  const [savingDomains, startSaveDomains] = useTransition();
  const [publishing, startPublish] = useTransition();
  const [unpublishing, startUnpublish] = useTransition();
  const busy = publishing || unpublishing;
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  const origin = useBrowserOrigin();

  const latest = publications[0] ?? null;
  const domainsDirty = domains !== (assistant.allowedDomains ?? []).join(", ");
  useUnsavedChanges({
    dirty: domainsDirty,
    saving: savingDomains,
    confirmDelete,
    description: "The edits to the allowed domains are not saved yet.",
  });

  const scriptSnippet = `<script src="${origin}/widget.js"\n        data-assistant="${assistant.id}"\n        async></script>`;
  const drawerSnippet = `<script src="${origin}/widget.js"\n        data-assistant="${assistant.id}"\n        data-mode="drawer"\n        async></script>`;
  const iframeSnippet = `<iframe src="${origin}/widget/${assistant.id}"\n        width="380" height="640"\n        allow="clipboard-write; microphone"\n        style="border:none;border-radius:${windowCornerRadius(assistant.style)}px"></iframe>`;

  function saveDomains() {
    // The widget compares bare host names, so an address is reduced to its
    // host and anything else is refused here, not saved to block every site.
    const parsed = parseAllowedDomains(domains);
    if (parsed.invalid.length > 0) {
      setDomainsError(
        `"${parsed.invalid[0]}" is not a domain. Enter host names such as example.com, separated by commas.`
      );
      domainsRef.current?.focus();
      return;
    }
    // The list is enforced: a website it leaves out loses its Widget at the
    // next publish. Ask first when that website is one visitors still use.
    const ownHost = URL.canParse(origin) ? new URL(origin).hostname : null;
    const leftOut = unlistedEmbedHosts(recentHosts, parsed.domains, ownHost);
    if (leftOut.length > 0) {
      confirmDelete({
        title: leftOut.length === 1 ? `Save without ${leftOut[0]}?` : `Save without ${leftOut.length} websites in use?`,
        description: `The Widget was loaded from ${listHosts(leftOut)} in the last ${EMBED_SITES_WINDOW_DAYS} days. ${
          leftOut.length === 1 ? "This website is" : "These websites are"
        } not in the list, so after the next publish the Widget does not load there.`,
        confirmLabel: "Save anyway",
        onConfirm: () => persistDomains(parsed.domains),
      });
      return;
    }
    startSaveDomains(async () => {
      try {
        await persistDomains(parsed.domains);
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not save the allowed domains"));
      }
    });
  }

  async function persistDomains(list: string[]) {
    await updateAssistantAction(assistant.id, { allowedDomains: list });
    setDomains(list.join(", "));
    toast.success("Allowed domains saved, publish to make them live");
  }

  function publish() {
    setConfirmView(null);
    startPublish(async () => {
      try {
        const result = await publishAssistantAction(assistant.id);
        if (typeof result === "object") {
          // The refusal names the Flow to fix (a Connector on a dead or
          // personal Connection, #839); nothing was published.
          toast.error(result.error);
          return;
        }
        toast.success(`Published v${result}, the widget now serves this snapshot`);
        void celebrate();
      } catch (error) {
        if (isRedirectError(error)) throw error;
        toast.error(actionErrorMessage(error, "Could not publish"));
      }
    });
  }

  function unpublish() {
    setConfirmView(null);
    startUnpublish(async () => {
      try {
        await unpublishAssistantAction(assistant.id);
        toast.success("Unpublished, the widget is offline until the next publish");
      } catch (error) {
        if (isRedirectError(error)) throw error;
        toast.error(actionErrorMessage(error, "Could not unpublish"));
      }
    });
  }

  function republish(p: PublicationSummary) {
    // A rollback replaces what every embed serves, so it asks first, like
    // Publish does.
    confirmDelete({
      title: `Republish v${p.version}?`,
      description:
        "This snapshot goes live again as a new version on every page the widget is embedded on.",
      confirmLabel: "Republish",
      onConfirm: async () => {
        const version = await republishAction(assistant.id, p.id);
        toast.success(`Rolled back, republished as v${version}`);
      },
    });
  }

  return (
    <div className="pt-8 pb-16">
      <SectionTimeline>
        {/* Allowed domains */}
        <TimelineSection title="Allowed domains">
          <Card size="sm" className="gap-0 p-4">
            <p className="text-muted-foreground text-sm">
              Only the websites you list can show the Widget. On any other
              website the Widget does not load and its requests are refused. A
              host name also covers its subdomains. Leave the list empty to
              allow every website. A change goes live with the next publish.
            </p>
            <p className="text-muted-foreground mt-2 text-sm">
              Brand color and launcher placement live in{" "}
              <span className="font-medium">Style</span>.
            </p>
            <div className="mt-4 flex flex-wrap items-end gap-4">
              <div className="min-w-64 flex-1 space-y-2">
                <Label htmlFor="domains">Domains</Label>
                <Input
                  ref={domainsRef}
                  id="domains"
                  name="allowedDomains"
                  autoComplete="off"
                  spellCheck={false}
                  // The hint is an example, never a value Tab should fill in.
                  data-text-completion="off"
                  aria-invalid={domainsError ? true : undefined}
                  aria-describedby={domainsError ? "domains-error" : undefined}
                  value={domains}
                  onChange={(e) => {
                    setDomains(e.target.value);
                    if (domainsError) setDomainsError("");
                  }}
                  placeholder="example.com, app.example.com"
                />
                {domainsError && (
                  <p id="domains-error" className="text-destructive text-sm">
                    {domainsError}
                  </p>
                )}
              </div>
              <Button
                onClick={saveDomains}
                disabled={savingDomains || !domainsDirty}
                variant="outline"
              >
                <RollInText text={savingDomains ? "Saving…" : "Save"} />
              </Button>
            </div>
          </Card>
        </TimelineSection>

        <TimelineSection title="Publication">
          {/* Publish, live state is the one thing on this page worth reading from
          across the room, so a published assistant tints its own card: an
          emerald edge plus a wash that fades out towards the buttons, leaving
          them on the plain card surface. Unpublished keeps the neutral card,
          which is what makes the tint mean something. */}
          <Card
            size="sm"
            className={cn(
              "gap-0 p-4",
              // The ring colour also feeds the curved frame. Mark this custom
              // gradient surface explicitly: merging background classes drops
              // Card's bg-card class, which normally opts it into squircle paint.
              latest &&
                "squircle-card relative ring-emerald-500/40 bg-gradient-to-r from-emerald-500/10 via-emerald-500/5 to-transparent dark:from-emerald-500/15 dark:via-emerald-500/[0.06] [--squircle-fill-image:linear-gradient(var(--tw-gradient-stops))] [--squircle-fill-size:100%_100%]",
            )}
          >
            {/* Card's pseudo-elements own the curved frame and fill. Keep the live
            publication highlights on separate decorative layers. */}
            {latest && (
              <>
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-8 -top-6 h-12 rounded-[50%] bg-emerald-400/25 blur-xl dark:bg-emerald-400/30 forced-colors:hidden"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 top-0 h-px bg-[linear-gradient(to_right,transparent,var(--color-emerald-400)_50%,transparent)] opacity-70 dark:opacity-90 forced-colors:hidden"
                />
              </>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">
                  {latest ? (
                    <>
                      Live: v<RollingNumber value={latest.version} />
                    </>
                  ) : (
                    "Not published yet"
                  )}
                </h2>
                <p className="text-muted-foreground mt-1 text-sm">
                  {latest
                    ? `Published ${dates.dateTime(latest.createdAt)}`
                    : "The widget stays offline until the first publish."}
                </p>
              </div>
              {canPublish ? (
                <div className="flex items-center gap-2">
                  {latest && (
                    <Button
                      variant="destructive"
                      onClick={() => setConfirmView("unpublish")}
                      disabled={busy}
                    >
                      <CloudOff className="size-4" /> Unpublish
                    </Button>
                  )}
                  <Button
                    onClick={() => setConfirmView("publish")}
                    disabled={busy}
                  >
                    <AnimatedIcon icon={Plane} size={16} />
                    <RollInText
                      text={
                        publishing
                          ? "Publishing…"
                          : latest
                            ? "Publish new version"
                            : "Publish"
                      }
                    />
                  </Button>
                </div>
              ) : (
                <Badge variant="secondary">
                  Only owners and admins can publish
                </Badge>
              )}
            </div>

            {publications.length > 1 && (
              <div className="mt-4 space-y-1 border-t pt-4">
                <p className="text-muted-foreground mb-2 text-xs font-semibold">
                  Previous versions
                </p>
                {publications.slice(1).map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm"
                  >
                    <span className="font-mono">v{p.version}</span>
                    <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
                      <RollInText text={dates.dateTime(p.createdAt)} />
                    </span>
                    {canPublish && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => republish(p)}
                      >
                        <AnimatedIcon icon={RotateCcw} size={14} /> Republish
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TimelineSection>

        {/* Embed */}
        <TimelineSection title="Website & embed">
          <Card size="sm" className="gap-0 p-4">
            <p className="text-muted-foreground text-sm">
              Add a chat button to any page, or embed the chat inline.
            </p>
            <div className="mt-4 space-y-5">
              <CopyBlock
                label="Website, floating card"
                code={scriptSnippet}
              />
              <CopyBlock
                label="Website, full height side panel"
                code={drawerSnippet}
              />
              <CopyBlock label="iFrame (inline)" code={iframeSnippet} />
              <a
                href={`/widget/${assistant.id}`}
                target="_blank"
                rel="noreferrer"
                className="text-primary inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
              >
                Open the published widget <ExternalLink className="size-3.5" />
              </a>
            </div>
          </Card>
        </TimelineSection>

        {email.available && (
          <TimelineSection title="Email">
            <EmailChannel assistantId={assistant.id} state={email} canPublish={canPublish} />
          </TimelineSection>
        )}
      </SectionTimeline>

      <MorphingModal
        viewId={confirmView}
        title={
          confirmView === "publish"
            ? latest
              ? "Publish new version?"
              : "Publish this assistant?"
            : "Unpublish this assistant?"
        }
        onClose={() => setConfirmView(null)}
        placement="bottom"
      >
        {confirmView === "publish" ? (
          <div className="ui-modal-stack">
            <ModalHeader icon={Plane} tone="primary">
                  {latest ? "Publish new version?" : "Publish this assistant?"}</ModalHeader>
            <DialogBody>
              <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
                Visitors will see your latest changes on every page with this
                widget. Slide to confirm.
              </p>
              <div className="flex justify-center">
                <SlideToConfirm
                  onConfirm={publish}
                  label="Slide to publish"
                  confirmedLabel="Publishing"
                />
              </div>
            </DialogBody>
          </div>
        ) : (
          <div className="ui-modal-stack">
            <ModalHeader icon={CloudOff}>
                  Unpublish this assistant?</ModalHeader>
            <DialogBody>
              <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
                The widget goes offline everywhere it is embedded
                {latest ? ` (currently v${latest.version})` : ""}. This removes
                all published versions, so you can&apos;t go back to one of
                them. You can publish again at any time.
              </p>
            </DialogBody>
            <DialogFooter className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirmView(null)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={unpublish} disabled={busy}>
                <CloudOff className="size-4" /> Unpublish
              </Button>
            </DialogFooter>
          </div>
        )}
      </MorphingModal>
      {confirmDeleteModal}
    </div>
  );
}
