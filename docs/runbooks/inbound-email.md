# Inbound email

Mail to `<name>@INBOUND_EMAIL_DOMAIN` becomes a Conversation of one Assistant, and a Member answers it
from the Inbox. Off, and shown nowhere, until all three `INBOUND_EMAIL_*` variables and
`APP_ENCRYPTION_KEY` are set. What a person sees is in `apps/docs/content/docs/self-hosting/inbound-email.mdx`.

## Turn it on for ciele.app

1. Create a Resend team for incoming mail only, on a paid plan before real use. Received mail uses the
   sending quota, so sharing the team would let a flood stop invitations and notifications.
2. Add the domain `mail.ciele.app` with sending and receiving. **Never add the root**: `ciele.app` has
   its own MX records.
3. Copy the DNS records, MX included, to the DNS of `ciele.app`, on the subdomain only.
4. Create a webhook to `https://ciele.app/api/email/inbound` with `email.received`, `email.sent`,
   `email.failed`, `email.bounced` and `email.suppressed`.
5. Set `INBOUND_EMAIL_DOMAIN`, `INBOUND_EMAIL_API_KEY` (full access) and
   `INBOUND_EMAIL_WEBHOOK_SECRET` in production only, then redeploy. A preview deployment must not have them.
6. Check by hand: write, reply, and answer from Gmail and Outlook, and see one thread on both sides.
   Forward from Gmail. Send a PDF. Reply to a dead address and see "Not delivered".
7. Move the docs page from self-hosting to publishing, and name email in the Inbox, Insights, Help Desk
   and data retention pages. They leave it out while the hosted product does not offer it.

## What the webhook answers

| Status | Meaning |
|---|---|
| 200 | Stored, a duplicate, over a limit, or not ours. Resend does not send it again |
| 401 | Wrong signature, or older than 5 minutes: check the secret |
| 413 | The event is over 256 KB |
| 503 | Not configured, the migration is missing, or a read or write failed. Resend tries again for about a day |

Resend disables an endpoint that keeps failing and mails the team. Turn it on again there, then replay the
missed events. A replay is safe: ids come from the email id.

Logs carry an outcome or an error code, never an address, a subject or a text.

## Turn it off

Remove the variables and redeploy. The Publish section goes away, stored Conversations stay readable, and a
reply is refused before it is saved. Remove the webhook too, or Resend keeps trying.

Do not change `APP_ENCRYPTION_KEY` for this alone: it keys the subject id, so a returning sender would get
a new one. Threads continue, because they are found by reply token.
