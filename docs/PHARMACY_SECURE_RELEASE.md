# Pharmacy POS secure release candidate

This draft uses the latest AI Studio UI snapshot (source commit 810cb9d6b50de3164bd3bce8eab5c59cd7d96961). It is not approved for production or full clinical use.

## Implemented
- Emerald navigation and updated POS UI, staff-only session authentication, explicit installation enrollment, role checks, session revocation/locking and login throttling.
- A single pharmacy per database; no shared multi-tenant claims.
- Atomic standalone OTC physical cash sales with server-derived FEFO, totals, stock and receipts, idempotent replay; historical simulated transactions are excluded from active cash reports.
- No fabricated payment prompts, no automatic seed or self-enrollment, no external clinical AI or automatic clinical mutation.
- Non-cash payments, prescription dispensing, patient-linked transactions, inventory changes and other legacy mutations remain held pending review.

## Before any real deployment
1. Verify deployed source and D1 schema (metadata only), confirm a recoverable Time Travel bookmark and migration/rollback rehearsal on isolated data. Never reset or reseed the existing database.
2. Validate full staff role matrix, clinical/controlled dispensing and traceability, inventory movements, audit retention, patient privacy obligations and secure owner enrollment; rotate legacy default credentials. Confirm hosting runtime limits and mobile browser rendering.
3. Review merchant-specific live authorization, callback verification and accounting before enabling any non-cash method. Existing historical simulated transactions are not evidence of receipts.
4. Issue a securely generated secret and explicitly enroll verified staff only after review. Keep the worker locked until these prerequisites are satisfied. The deployment workflow deliberately does not deploy.

## Reproduction (isolated only)
- Node 24: npm ci, npm run lint, npm run build, npm run test:pharmacy.
- node scripts/local-workerd-smoke.mjs runs synthetic fixtures in an isolated local Cloudflare runtime and checks login, role denial, held M-Pesa, transactional sale, idempotence, stock and the exclusion of historical simulated transactions.
- The separate wrangler.isolated.toml uses a dummy database ID. Do not use remote operations on the live database.
- Optional central billing fixture tests require a separate central gateway source. No provider credentials or live data are needed for the local D1 tests.
