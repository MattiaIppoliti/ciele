/**
 * Reading an email that reached an Assistant's Email Address: who sent it,
 * which Conversation it names, and what is new in it. Pure, and written for
 * hostile input: every header here is what a stranger chose to send.
 */

export const EMAIL_TEXT_MAX_CHARS = 20_000;
/** The mail provider forgets an idempotency key after this, so a later retry could send twice. */
export const EMAIL_RESEND_HOURS = 24;

const ADDRESS = /^[^\s@<>(),;:"\\[\]]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/**
 * One plain address, lowercase, with the display name beside it. Null for
 * anything else: a list, a group, a route. A reply is sent only to what this
 * returned, because the transport splits its `to` on commas.
 */
export function parseMailbox(value: unknown): { address: string; name: string | null } | null {
  if (typeof value !== "string" || value.length > 1000) return null;
  const text = value.trim();
  const open = text.endsWith(">") ? text.lastIndexOf("<") : -1;
  const address = (open < 0 ? text : text.slice(open + 1, -1)).trim().toLowerCase();
  if (address.length > 320 || !ADDRESS.test(address)) return null;
  const label = open < 0 ? "" : text.slice(0, open).trim();
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(label);
  // An unquoted comma means more than one mailbox was written here.
  if (!quoted && /[,<>;]/.test(label)) return null;
  const name = (quoted ? quoted[1]!.replace(/\\(.)/g, "$1") : label).replace(/\s+/g, " ").trim().slice(0, 200);
  return { address, name: name && !name.startsWith("=?") ? name : null };
}

/**
 * The recipients at our mail domain, one per local part. `token` is what a
 * reply carries after the plus sign.
 */
export function emailRecipients(
  recipients: readonly unknown[],
  domain: string
): { localPart: string; token: string | null }[] {
  const found = new Map<string, string | null>();
  for (const recipient of recipients) {
    const address = parseMailbox(recipient)?.address;
    const at = address?.lastIndexOf("@") ?? -1;
    if (!address || address.slice(at + 1) !== domain.toLowerCase()) continue;
    const [localPart = "", token] = address.slice(0, at).split("+", 2);
    found.set(localPart, found.get(localPart) ?? (token || null));
  }
  return [...found].map(([localPart, token]) => ({ localPart, token }));
}

/** Header names compare without case; a repeated header arrives as an array. */
export function emailHeader(headers: Record<string, unknown>, name: string): string {
  const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return (Array.isArray(value) ? value : [value]).filter((item) => typeof item === "string").join(" ");
}

/** Whether a program sent it. Only a label: website forms carry these headers too. */
export function isAutomaticMail(headers: Record<string, unknown>): boolean {
  const submitted = emailHeader(headers, "auto-submitted").trim().toLowerCase();
  return (
    (submitted !== "" && !submitted.startsWith("no")) ||
    /^\s*(bulk|junk|list|auto_reply)\b/i.test(emailHeader(headers, "precedence")) ||
    emailHeader(headers, "list-id") !== ""
  );
}

/** Every `<id>` in a Message-ID, In-Reply-To or References header. */
export function messageIdsOf(value: string): string[] {
  return [...new Set(value.slice(0, 20_000).match(/<[^<>\s]{1,500}>/g) ?? [])].slice(-50);
}

// The line a mail program writes above the email it quotes, in the languages
// of the docs. A date holds a digit, which "he wrote:" in a sentence does not.
const ATTRIBUTION =
  /^(?:On\b.*\bwrote|Il\b.*\bha scritto|El\b.*\bescribió|Le\b.*\ba écrit|Am\b.*\bschrieb\b.*)\s?:$/i;
const SEPARATOR =
  /^-{2,}\s*(?:Original Message|Messaggio originale|Mensaje original|Message d['’]origine|Ursprüngliche Nachricht)\s*-{2,}$/i;
const OUTLOOK_FROM = /^\*?(?:From|Da|De|Von)\s?:/i;
const OUTLOOK_SENT = /^\*?(?:Sent|Date|Inviato|Data|Enviado(?: el)?|Fecha|Envoyé|Gesendet|Datum)\s?:/i;

function quoteStart(lines: string[]): number {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (SEPARATOR.test(line)) return index;
    // A long attribution wraps, so it is read over up to three lines.
    if (/^(On|Il|El|Le|Am)\b/i.test(line)) {
      for (let span = 1; span <= 3; span += 1) {
        const joined = lines.slice(index, index + span).join(" ").trim();
        if (joined.length <= 500 && /\d/.test(joined) && ATTRIBUTION.test(joined)) return index;
      }
    }
    if (OUTLOOK_FROM.test(line) && lines.slice(index + 1, index + 4).some((next) => OUTLOOK_SENT.test(next))) {
      return index > 0 && /^_{10,}$/.test(lines[index - 1]!) ? index - 1 : index;
    }
  }
  return -1;
}

/**
 * Cuts the history a mail program adds under a reply. Answers written between
 * the quoted lines, or a text that would leave nothing, keep everything.
 */
export function splitQuotedText(text: string): { text: string; quoted: string | null } {
  const whole = { text: text.trim(), quoted: null };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let cut = quoteStart(lines.map((line) => line.trim()));
  if (cut < 0) {
    cut = lines.length;
    while (cut > 0 && /^\s*(>.*)?$/.test(lines[cut - 1]!)) cut -= 1;
  }
  const rest = lines.slice(cut).filter((line) => line.trim());
  const firstQuoted = rest.findIndex((line) => line.trimStart().startsWith(">"));
  if (firstQuoted >= 0 && rest.slice(firstQuoted).some((line) => !line.trimStart().startsWith(">"))) return whole;
  const visible = lines.slice(0, cut).join("\n").trim();
  if (!visible || rest.length === 0) return whole;
  return { text: visible, quoted: lines.slice(cut).join("\n").trim() };
}

/** `acme-7k2m9q`: nobody chooses it, or somebody would take `billing`. */
export function emailLocalPart(name: string, random: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return `${slug || "inbox"}-${random}`;
}

export function replySubject(subject: string): string {
  const text = subject.replace(/\s+/g, " ").trim().slice(0, 900) || "(No subject)";
  return /^(re|aw|r|rif|ré?p)\s?:/i.test(text) ? text : `Re: ${text}`;
}
