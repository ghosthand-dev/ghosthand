# Cloud iPhones are invitation only (human)

- Task from Tommy's coordinator, 2026-12-22 (replaces hiding them, 2026-12-19): cloud iPhones are
  back on the landing page and in the pricing as invitation only. No waitlist.
- Invited accounts buy and renew as before. A person without an invite can leave an email to hear
  when access opens: no position, no promised date.
- (agent) An invite is an email, not a user id: people are invited before they sign up. It counts
  only for a signed-in account with that verified email.
- (agent) One table for invites and notice requests, managed on `/admin/invites`. An env list like
  `CLOUD_ADMINS` was lost: each invite would need a deploy.
- Lives in: `website/src/cloud/access.ts`.
