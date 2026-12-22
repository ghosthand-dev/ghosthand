# Cloud iPhones are a waitlist (human)

- Task from Tommy's coordinator, 2026-12-22 (replaces hiding them, 2026-12-19, and "invitation
  only, no waitlist" earlier that day).
- The landing page, the pricing and the setup prompt always show cloud iPhones with the word
  "waitlist": a form for the email, no link to Checkout, no position, no promised date.
- One switch, `CLOUD_PHONE_SALES`, gates the rest: errors, empty states and help for agents, and
  Checkout. It is `closed` today. Later `invite` or `open`.
- Agents explain every way to get an iPhone (USB, virtual, cloud) and ask, before they open setup.
- (agent) An invite is an email, not a user id: people are invited before they sign up. It counts
  only for a signed-in account with that verified email.
- (agent) One table for invites and the waitlist, managed on `/admin/invites`. An env list like
  `CLOUD_ADMINS` was lost: each invite would need a deploy.
- (agent) The CLI gets the switch at build time from `website/wrangler.jsonc`. A flag from the
  server was lost: `--help` and the MCP tool descriptions must work with no network.
- Lives in: `website/src/cloud/sales.ts`, `website/src/cloud/access.ts`, `npm/scripts/build.ts`.
