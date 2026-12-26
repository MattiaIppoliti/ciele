import { inkOn, escapeMarkup, type OrganizationBrand } from "@agent-hub/core";
import { publicAssetUrl } from "@agent-hub/db";
import type { EmailMessage } from "./email";

/**
 * The HTML shell for emails: Ciele's own for the public site, and an
 * Organization's for the ones its Members get once it turned branding on.
 *
 * Written as one function returning a string rather than a React component:
 * email HTML is tables and inline styles, none of which benefits from JSX, and
 * a string keeps the module inside the `.test.ts`-only vitest include.
 *
 * Three constraints shape every choice here, and they are why this does not
 * look like the site's CSS:
 * - **Nothing depends on an image.** Gmail and Outlook block remote images by
 *   default. Ciele's wordmark is text in a serif stack that lands near Sorts
 *   Mill Goudy on every platform (Georgia is the practical floor); an
 *   Organization's logo carries its name as styled alt text.
 * - **No web fonts.** They fail in Outlook and Gmail's app; the site's Goudy
 *   and Host Grotesk are approximated by stacks, not loaded.
 * - **Inline styles only.** The `<style>` block carries the dark-mode override
 *   and nothing load-bearing, because Gmail strips it.
 *
 * Colours are the light-theme tokens from globals.css transcribed to hex,
 * since oklch() is not safe in mail clients.
 */

const PAGE = "#f5f5f5";
const CARD = "#ffffff";
const BORDER = "#e6e6e6";
const INK = "#252525";
const MUTED = "#8a8a8a";
const BUTTON = "#252525";
const BUTTON_INK = "#fafafa";

const SERIF = "'Sorts Mill Goudy', Georgia, 'Times New Roman', serif";
const SANS =
  "'Host Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

export interface BrandedEmail {
  /** The line the inbox shows after the subject. Hidden inside the message. */
  preheader: string;
  heading: string;
  /** Body copy, one entry per paragraph. */
  paragraphs: string[];
  cta?: { label: string; url: string };
  /**
   * The CTA's URL repeated as text. Some clients strip buttons, and a
   * confirmation the reader cannot copy out is a dead end.
   */
  showUrlFallback?: boolean;
  /** Small print under the rule. */
  footnotes?: string[];
  /** The Organization the message speaks for. Absent, the shell is Ciele's. */
  brand?: EmailBrand;
}

export interface EmailBrand {
  name: string;
  /** An https image; anything else is left out rather than sent broken. */
  imageUrl: string | null;
  imageHeight: number;
  color: string | null;
}

/** The header, in place of Ciele's wordmark. The white cell keeps a dark
 * transparent logo visible in dark mode. */
function brandHeader(brand: EmailBrand): string {
  const name = escapeMarkup(brand.name);
  const text = `font-family:${SANS};font-size:18px;font-weight:600;line-height:24px;color:${INK};`;
  return brand.imageUrl
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:#ffffff;border-radius:8px;padding:4px;"><img src="${escapeMarkup(brand.imageUrl)}" alt="${name}" height="${brand.imageHeight}" style="display:block;height:${brand.imageHeight}px;width:auto;max-width:232px;border:0;${text}" /></td></tr></table>`
    : `<span class="wordmark" style="${text}">${name}</span>`;
}

export function renderBrandedEmail(input: BrandedEmail): string {
  const { brand } = input;
  const button = brand?.color ?? BUTTON;
  const buttonInk = brand?.color ? inkOn(brand.color) : BUTTON_INK;
  // The dark-mode override paints `.cta`; a button in a brand color keeps it.
  const ctaClass = brand?.color ? "" : ` class="cta"`;
  const paragraphs = input.paragraphs
    .map(
      (text) =>
        `<p style="margin:0 0 16px;font-family:${SANS};font-size:15px;line-height:24px;color:${INK};">${escapeMarkup(text)}</p>`
    )
    .join("");

  const cta = input.cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0;">
        <tr><td${ctaClass} style="border-radius:999px;background:${button};">
          <a href="${escapeMarkup(input.cta.url)}" style="display:inline-block;padding:13px 26px;font-family:${SANS};font-size:15px;font-weight:500;line-height:20px;color:${buttonInk};text-decoration:none;border-radius:999px;">${escapeMarkup(input.cta.label)}</a>
        </td></tr>
      </table>`
    : "";

  const fallback =
    input.cta && input.showUrlFallback
      ? `<p style="margin:24px 0 0;font-family:${SANS};font-size:13px;line-height:20px;color:${MUTED};">Or paste this into your browser:</p>
         <p style="margin:6px 0 0;font-family:${MONO};font-size:12px;line-height:20px;word-break:break-all;"><a href="${escapeMarkup(input.cta.url)}" style="color:${MUTED};">${escapeMarkup(input.cta.url)}</a></p>`
      : "";

  const footnotes = input.footnotes?.length
    ? `<hr style="margin:32px 0 20px;border:0;border-top:1px solid ${BORDER};" />
       ${input.footnotes
         .map(
           (note) =>
             `<p style="margin:0 0 8px;font-family:${SANS};font-size:12px;line-height:19px;color:${MUTED};">${escapeMarkup(note)}</p>`
         )
         .join("")}`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<meta name="supported-color-schemes" content="light dark" />
<style>
  @media (prefers-color-scheme: dark) {
    .page { background:#121212 !important; }
    .card { background:#191919 !important; border-color:rgba(255,255,255,0.12) !important; }
    .ink, .ink p, .ink .wordmark { color:#fafafa !important; }
    .cta { background:#fafafa !important; }
    .cta a { color:#252525 !important; }
  }
  @media (max-width:600px) {
    .card { padding:28px 22px !important; }
    .display { font-size:24px !important; line-height:31px !important; }
  }
</style>
</head>
<body class="page" style="margin:0;padding:0;background:${PAGE};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeMarkup(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="page" style="background:${PAGE};">
  <tr>
    <td align="center" style="padding:40px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
        <tr>
          <td class="card ink" style="background:${CARD};border:1px solid ${BORDER};border-radius:20px;${brand?.color ? `border-top:4px solid ${brand.color};` : ""}padding:36px 34px;">
            ${brand ? brandHeader(brand) : `<a href="https://ciele.app" class="wordmark" style="font-family:${SERIF};font-size:20px;line-height:24px;color:${INK};text-decoration:none;letter-spacing:0.01em;">Ciele</a>`}
            <h1 class="display" style="margin:26px 0 14px;font-family:${brand ? SANS : SERIF};font-size:${brand ? "20px;line-height:28px;font-weight:600" : "28px;line-height:35px;font-weight:400"};color:${INK};">${escapeMarkup(input.heading)}</h1>
            ${paragraphs}
            ${cta}
            ${fallback}
            ${footnotes}
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:18px 8px 0;font-family:${SANS};font-size:12px;line-height:19px;color:${MUTED};">
            ${brand ? "Sent with Ciele" : "Ciele"} · <a href="https://ciele.app" style="color:${MUTED};text-decoration:underline;">ciele.app</a>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

const https = (url: string | null) => (url?.startsWith("https://") ? url : null);

/**
 * A Member's email in their Organization's look: the same subject and text
 * part, plus HTML saying the same. Returned untouched while branding is off.
 * `text` is the sentence before the link, `cta` the link itself, and
 * `paragraphs` replaces `text` in the body when the mail says several things.
 */
export function brandMemberEmail(
  message: EmailMessage,
  brand: OrganizationBrand | null,
  content: { text: string; paragraphs?: string[]; cta?: { label: string; url: string } }
): EmailMessage {
  if (!brand?.branding.enabled) return message;
  const wide = brand.branding.wideLogoPath ? https(publicAssetUrl(brand.branding.wideLogoPath)) : null;
  return {
    ...message,
    html: renderBrandedEmail({
      preheader: content.text,
      heading: message.subject,
      paragraphs: content.paragraphs ?? [content.text],
      cta: content.cta,
      brand: {
        name: brand.name,
        imageUrl: wide ?? https(brand.logoUrl),
        imageHeight: wide ? 40 : 48,
        color: brand.branding.color,
      },
    }),
  };
}
