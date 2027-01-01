# Pharmacy POS secure production candidate

The UI was restored from the latest verified AI Studio source snapshot (810cb9d6b50de3164bd3bce8eab5c59cd7d96961). This release candidate supports separate database/Worker installations, not a shared multi-tenant database.

## Implemented and tested with fictional records
- Explicit active branch selection, verified staff enrollment, native scrypt password storage (OWASP 32768/8/3), role checks, session revocation/locking, throttling and fail-closed sign-in.
- Transactional counter cash sales, FEFO pricing, no fake receipt, no default branch or automatically seeded accounts.
- Physical stock receipt and audited batch correction, exact lot/branch/receipt and count checks, duplicate prevention, immutable journal (no invented supplier payments). Controlled stock and ambiguous legacy lots fail closed.
- Verified licensed-pharmacist enrollment, recording existing-patient original prescriptions, partial and full non-controlled dispensing with FEFO and cash receipt, auditable cancellation. No medical AI, auto-prescribing, historic prescription re-dispensing, controlled-drug operations or electronic prescription payments.
- Independently enrolled pharmacy-owned Paystack M-Pesa/card checkout; no app PIN or OTP, transactional reservation, provider-specific authoritative confirmation, verified signed webhook and idempotent receipt, reconciliation required when results are uncertain. Subscription fees and retail payments remain independent. Neither real credentials nor provider live activation are configured.
- Current reports include only confirmed secure ledger transactions. Historic simulated receipts are not automatically recognized as revenue.

## Production database and recovery
The production schema metadata was reviewed without reading records. It lacks five columns and two tables expected by the latest source. `0000_legacy_compatibility.sql` is ONLY for that exact missing-column legacy schema; it must never be blindly applied to existing upgraded/fresh databases. New installations use schemaStatements then 0001–0005. The synthetic compatibility test preserves the old sale and item, leaves historical invoice/VAT fields null, and enrolls nobody. Do not reseed any existing D1. Time Travel is seven days on the free plan: record a current bookmark immediately before changes, ensure a quiet maintenance window, and independently validate restorable backups. No restore, remote migration or production data copy was made during this review.

## Before any real-data rollout
1. Confirm whose legal licensed pharmacy owns the existing database, authorized processing/hosting and clinical privacy obligations (including cross-border safeguards; existing D1 metrics show Western Europe), and the correct owner email/staff identities. Each pharmacy and Hauzral QA need distinct D1 installations and secrets.
2. Recheck schema migration compatibility and relevant indexes, capture an immediate recovery point, then apply additive migration only. Do not delete or overwrite data; reconcile legacy inventory, prescription and receipts with approved staff.
3. Provision the verified administrator using a privately entered strong new password (no legacy sample passwords, no credentials in chat or repo). Have the licensed responsible operator independently confirm pharmacist enrollment and clinical settings. The release gate remains locked until this.
4. Confirm production Cloudflare reliability, authenticated browser flows and CPU quotas. Free D1 caps reads and writes; workers.dev is intended for non-business-critical applications. Avoid weakening password hashing to fit platform limits. Obtain any required upgrade separately.
5. Enroll the pharmacy's own approved live Paystack merchant (not Hauzral's software subscription merchant), configure secure webhook secrets, verify actual merchant settlement, refund/reversal and authorized live checkout according to the provider. Keep digital payments unavailable until those checks pass.

## Validation
Node 24: npm ci; npm run lint; npm run build; npm run test:pharmacy; npm run test:cloudflare. All local tests use synthetic data; two optional central gateway tests require separate fixture source and skip if absent. The workerd retail fixture routes outbound fetch to a local fake provider and cannot verify real Paystack approval or cash settlement. CI deliberately verifies only and does not change production.

Hosted synthetic QA proved Cloudflare caps PBKDF2 at 100000 iterations. Native scrypt at N=32768, r=8, p=3 passed the hosted probe; only new verified staff enrollments with fresh scrypt hashes are permitted. Do not weaken security or reuse historical password hashes.
