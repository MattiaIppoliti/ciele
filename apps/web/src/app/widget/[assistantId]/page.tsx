import type { Metadata } from "next";
import { Suspense } from "react";
import { WidgetChat } from "@/components/widget/widget-chat";
import { starterSkills } from "@/lib/composer/skills";
import { brandedLinkMetadata, getActiveBrand } from "@/lib/branding";
import { getLatestPublicationCached } from "@/lib/widget-db";

/**
 * Static per Publication: the page uses no dynamic APIs, the Publication
 * arrives through the tagged cache (busted by Publish) and the ?c= Context
 * Hint is read client-side in WidgetChat, so the rendered shell is cached
 * and re-served until the next Publish instead of rendering per request.
 */
// Prerender nothing at build; render each assistant's shell on first visit
// and cache it (NextFaster's long-tail pattern, 1M pages, zero build cost).
export function generateStaticParams(): Array<{ assistantId: string }> {
  return [];
}

/** Reads the cache only: a cookie or header here would make the page dynamic. */
export async function generateMetadata({ params }: { params: Promise<{ assistantId: string }> }): Promise<Metadata> {
  const publication = await getLatestPublicationCached((await params).assistantId);
  if (!publication) return {};
  const { assistant } = publication.config;
  const brand = await getActiveBrand(assistant.organizationId);
  if (!brand) return {};
  const title = assistant.nickname || assistant.title;
  return brandedLinkMetadata(brand, { title, description: assistant.description || `Chat with ${title}` });
}

export default async function WidgetPage({
  params,
}: {
  params: Promise<{ assistantId: string }>;
}) {
  const { assistantId } = await params;
  const publication = await getLatestPublicationCached(assistantId);

  if (!publication) {
    return (
      <div className="flex h-screen items-center justify-center bg-background px-6 text-center">
        <p className="text-muted-foreground text-sm">
          This chat isn&apos;t available right now.
        </p>
      </div>
    );
  }

  const { assistant, collections } = publication.config;
  const skills = starterSkills(publication.config.skills ?? []);

  return (
    // useSearchParams in WidgetChat needs a Suspense boundary on a static
    // page; the shell above it renders immediately.
    <Suspense fallback={null}>
      <WidgetChat
        assistantId={assistantId}
        nickname={assistant.nickname || assistant.title}
        avatarUrl={assistant.avatarUrl}
        welcomeMessage={assistant.welcomeMessage}
        aiDisclaimer={assistant.aiDisclaimer}
        suggestedQuestions={assistant.suggestedQuestions}
        quickReplies={assistant.quickReplies ?? []}
        brandColor={assistant.style?.brandColor ?? "#0a0a0a"}
        style={assistant.style ?? null}
        collections={collections}
        contactLabel={
          assistant.helpDeskSettings?.contactButtonLabel?.trim() ||
          "Contact support"
        }
        hideEscalation={assistant.helpDeskSettings?.hideEscalationButton ?? false}
        requireSignIn={assistant.requireSignIn ?? false}
        // Whether this Assistant opened the model picker at all, which the
        // snapshot knows on its own. The rows themselves depend on live
        // Provider Connections, so they are fetched by the client instead:
        // reading them here would make this page dynamic and cost every
        // Assistant an origin round-trip for a feature almost none use.
        modelChoice={(assistant.allowedModels ?? []).length > 0}
        skills={skills}
        attachmentsEnabled={assistant.attachmentsEnabled ?? false}
        voiceEnabled={assistant.voice?.enabled ?? false}
        satisfactionSurvey={assistant.satisfactionSurvey ?? false}
        studyMode={assistant.tools?.studyMode}
      />
    </Suspense>
  );
}
