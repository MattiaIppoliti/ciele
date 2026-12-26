import { CloudCallout } from "@/components/marketing/cloud-callout";
import { LIVE_DEMO_URL } from "@/lib/demo/mode";
import { CtaSection } from "@/components/marketing/cta-section";
import type { FeatureEntry } from "@/components/marketing/feature-catalog";
import { FeatureLinks } from "@/components/marketing/feature-links";
import { FeaturePoints } from "@/components/marketing/feature-points";
import { FeatureWindow } from "@/components/marketing/feature-window";
import { KanbanMock } from "@/components/marketing/feature-mocks";
import { PreviewCoda } from "@/components/marketing/preview-coda";
import { GroupCoda } from "@/components/marketing/group-coda";
import { SectionHeading } from "@/components/ui/section-heading";

/* A feature page is one claim, one picture of the screen that backs it, and
   three supporting points, in that order, so a visitor can stop reading as
   soon as they have what they came for. */
export function FeatureContent({ feature }: { feature: FeatureEntry }) {
  return (
    <main className="relative px-4 pb-8 pt-28 sm:px-8 sm:pt-36 lg:px-12">
      <div className="mx-auto w-full max-w-6xl">
        <SectionHeading
          variant="marketing"
          icon={feature.icon}
          eyebrow={feature.eyebrow}
          title={feature.headline}
          description={feature.standfirst}
        />

        <div className="mt-14">
          <FeatureWindow shot={feature.shot} label={feature.label} />
        </div>

        <div className="mt-14">
          <FeaturePoints feature={feature} />
        </div>

        {/* The coda gets no shell round its picture: the kanban dissolves at
            its own edges, and the widget preview already is a bordered card,
            the one the product draws. */}
        {feature.coda && (
          <section className="mt-24 overflow-hidden">
            {/* Title on the left, the sentence that qualifies it on the right,
                the picture centred underneath. Same shape as the section
                headers on the Enterprise page. */}
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between lg:gap-12">
              <div className="lg:max-w-xl">
                <p className="text-muted-foreground font-mono text-xs font-medium uppercase tracking-wider">
                  {feature.coda.eyebrow}
                </p>
                <h2 className="text-foreground mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
                  {feature.coda.headline}
                </h2>
              </div>
              <p className="text-muted-foreground text-base leading-relaxed text-pretty lg:max-w-md">
                {feature.coda.body}
              </p>
            </div>
            <div className="mt-12">
              {feature.coda.mock === "preview" ? (
                <PreviewCoda />
              ) : feature.coda.mock === "group" ? (
                <GroupCoda />
              ) : (
                <KanbanMock />
              )}
            </div>
          </section>
        )}

        <CloudCallout
          expression="curious"
          eyebrow="Always exploring"
          title="Curious about everything you know"
          body="Point it at your websites, documents and FAQs. It keeps digging until it can answer with a citation, and says so when it can't."
          cta={{ label: "Try it on your knowledge", href: "/contact/sales" }}
        />

        {/* The rest of the product, then the sign-off. This sits below the
            mascot band on purpose: the cloud closes the feature's own pitch,
            and a reader who is still browsing gets the other nine features
            after it, with the call to action last rather than mid-page. */}
        <nav aria-label="Other features" className="mt-24 border-t pt-10">
          <h2 className="text-muted-foreground font-mono text-xs font-medium uppercase tracking-wider">
            Keep looking
          </h2>
          <FeatureLinks except={feature.slug} />
        </nav>

        <CtaSection
          lead="Built on your knowledge."
          trail="Answering today."
          primary={{ label: "Try the live demo", href: LIVE_DEMO_URL }}
          secondary={{ label: "See pricing", href: "/pricing" }}
        />
      </div>
    </main>
  );
}
