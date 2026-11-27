# Keep cloud phone schema and product code public (human)

- User, 2026-11-27: keep cloud phones in the public schema; move only what shows the underlying
  implementation, not everything that touches cloud phones. The exact words are in the private
  copy, `cloud/cloud/plans/decisions/cloud-schema-public.md`.
- Extract only implementation-specific host integration and app download/install internals. Do not move the whole cloud module.
- Keep generic scheduling, leases, billing, customer and admin UI, tests, and deployment configuration public unless a specific part reveals the underlying implementation.
- Split mixed files at that boundary; remove implementation-specific comments instead of moving otherwise generic files.
- Keep cloud phone tables, relations, and migration history in the top-level `db/` package.
- Remove implementation-specific vendor names from schema comments; keep generic cloud phone terminology.
- The private package does not hold `db/src/schema.ts`, `db/drizzle/`, or `db/drizzle.config.ts`.
- Why: cloud phone data structures may remain public; the host implementation and app installation internals belong in the private package.
- Lost: hiding the cloud database structure. A public checkout no longer installs or builds `website/` without the private submodule.
- Open: none for schema ownership.
- Lives in: `db/src/schema.ts`, `db/drizzle/`, `db/drizzle.config.ts`, `website/src/cloud/`; the private half is `@ghosthand/cloud` (`cloud/cloud/AGENTS.md`).
