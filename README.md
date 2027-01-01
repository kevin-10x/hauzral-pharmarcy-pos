# Hauzral Pharmacy POS & Healthcare ERP

The main application remains the original Vite/React and Cloudflare D1/Worker pharmacy application. This draft adds a **separate private synthetic SaaS billing pilot** in `staging/pharmacy/`. It is intentionally not mounted by `server/worker.js`, `server/apiHandler.js`, Express or the production frontend. It does not use the configured Cloudflare D1 database, any live merchant account, existing user/medicine/customer/prescription records, or a real Paystack provider. Do not deploy or merge this draft for production access.

## Approved private software-license catalog

**Hauzral Pharmacy POS: KSh 500 per 30 days** (50,000 KES minor units), manual one-time renewal. This is the software fee to Hauzral only, not a retail-sale total, medicine charge, healthcare payment, pharmacy merchant deposit or patient record. It is not public pricing or an actual payment. M-Pesa and card are local simulations; no phone numbers, card numbers, SMS, STK push or auto-renewal. No real access is granted. For an eventual separately approved live checkout, Paystack's hosted checkout handles provider authentication: a customer may receive an M-Pesa STK prompt and enter their PIN with M-Pesa, or a card issuer may require an OTP/3-D Secure challenge. Not every payment triggers an OTP. Hauzral does not collect, send, store or ask for payment OTPs or PINs; do not enter those into the pharmacy app. No real OTP or prompt is sent by this local fixture. Wait for server verification and check the saved reference after connection loss rather than paying again.

## Safe local setup (free, no deployment)

Use Node.js 22.18+ or 24. The staging pilot needs only Node built-ins, no npm dependency installation, real API keys or connected databases. It binds only `127.0.0.1` and requires explicit synthetic mode. Do not expose it through a tunnel, a public interface, or a real customer-facing deployment.

```sh
# From this repository's draft branch checkout (kevin-10x/hauzral-pharmarcy-pos)
install -d -m 700 "$HOME/.hauzral-pharmacy-central-pilot"
export PHARMACY_STAGE_MODE=synthetic
export PHARMACY_STAGE_DB="$HOME/.hauzral-pharmacy-central-pilot/pharmacy-stage.sqlite"
export PHARMACY_STAGE_PORT=41938

# Use an individual synthetic password of at least 16 characters for each account.
read -rsp 'Synthetic owner password: ' PHARMACY_STAGE_PASSWORD; echo
export PHARMACY_STAGE_PASSWORD
npm run stage:seed -- demo-eldoret owner owner-eldoret@example.com
unset PHARMACY_STAGE_PASSWORD

read -rsp 'Synthetic staff password: ' PHARMACY_STAGE_PASSWORD; echo
export PHARMACY_STAGE_PASSWORD
npm run stage:seed -- demo-eldoret staff staff-eldoret@example.com
unset PHARMACY_STAGE_PASSWORD

read -rsp 'Synthetic second owner password: ' PHARMACY_STAGE_PASSWORD; echo
export PHARMACY_STAGE_PASSWORD
npm run stage:seed -- demo-nairobi owner owner-nairobi@example.com
unset PHARMACY_STAGE_PASSWORD
```

Obtain/extract the pinned **Hauzral Central Billing candidate** at commit `bcf0575295e407f2bc21a90d1f2d89657567ca97`. The central pilot verifies its Worker, authentication, catalog and migration fingerprints before import:

```sh
export PHARMACY_STAGE_BILLING_MODE=central-fixture
export PHARMACY_STAGE_CENTRAL_CANDIDATE_DIR=/absolute/path/to/hauzral-central-billing-candidate
npm run stage:pharmacy
```

On the same computer, open **http://127.0.0.1:41938/login**. The isolated SQLite stage creates synthetic per-tenant medicine-inventory examples (search, add/restock/delete, expiry/reorder alerts), based on the application's emerald branding and inventory workflows but **not the existing medical/retail backend**. Use only the reserved fictional example-domain email identities above. Passwords are salted scrypt hashes, sessions use revocable random hashed tokens with expiry and survive restart, and existing roles/tenant membership are resolved from this stage database on each request. Staff can search/restock their tenant only. Owners can also add/remove tenant inventory and manage the software license. Same-origin checks, CSRF tokens and separate owner password confirmation protect billing.

In the Software license screen, the server signs a short-lived `pharmacy-pos` assertion using the stored stable tenant and actor IDs, private synthetic email and an independent product assertion key. The browser cannot choose price, tenant, actor or email. Central mode uses a second local SQLite file `pharmacy-central-stage.sqlite`, the exact pinned central Worker with an in-process D1 adapter, and a deliberately simulated provider. All generated fixture secrets remain server-side; no environment Paystack key is read, no external fetch is permitted, and no actual financial service is contacted. If the response is ambiguous, verify the saved central reference rather than creating another checkout. Set “Lost notification; verify later” in simulated M-Pesa checkout to exercise low-connectivity recovery and click **Check saved central payment**. A durable logical key, central one-open-reference constraint and immutable unique provider transaction ledger prevent duplicate receipts; webhook replay never extends access. Both local databases persist through restart. No fixture database or private credentials are committed.

The default `direct-mock` mode is a distinct illustrative calendar-month pilot using its own local test ledger, not the approved central catalog. It cannot contact a provider without an explicitly injected simulator. Direct checkout/webhook routes are disabled in central mode; central missing-key diagnostic `PHARMACY_STAGE_CENTRAL_NO_KEY=1` fails closed rather than falling back. Do not confuse either synthetic pilot with a real product deployment.

## Verification

Run the always-available standalone tests without external calls:

```sh
npm run test:pharmacy
# To also execute the actual pinned local central Worker through the real stage HTTP server:
PHARMACY_CENTRAL_TEST_DIR=/absolute/path/to/hauzral-central-billing-candidate npm run test:pharmacy
```

The tests exercise strict authorization, stored owner identity, server amounts, cross-tenant inventory access, independent owner/staff roles, persisted sessions, forged and replayed payment events, missing-key failure, no default network transport, central product/tenant reference isolation, lost notification and ambiguous initialization recovery after restart. The actual Worker HTTP test is intentionally skipped in hosted CI if its external local candidate directory is absent; run it locally with the pinned source. The GitHub PR CI builds the unchanged Vite frontend and runs the synthetic tests. The existing Cloudflare deployment workflow runs only for pushes to `main`; this draft must remain unmerged pending separate approval. The base lockfile was missing optional platform variants, preventing `npm ci`; the draft repairs them and updates Vite 8.3.6 → 8.4.6 and ws 8.22.1 → 8.23.4 (plus their required related transitive dependencies) within declared ranges to address discovered critical/high advisories. No manifest dependency range, application route or deployment configuration was changed. Do not run the legacy publicly bound development server with any actual data.

## Production launch blockers (not implemented)

Inspection of this exact repository's base commit `8ea3b120905b32acb1a39c9c16c9704ccf6c7e0d` found global user, branch, medicine, batch, customer, prescription, sales and merchant payment tables without a reliable tenant-membership key. For example, the inventory batch GET route reads global stock without an authentication requirement, and the legacy Express token middleware has an unsafe fallback secret. The Worker and Express paths must not be assumed tenant-safe solely because role/username claims exist. The production application may have protected medical information; no real records were accessed.

Before connecting billing to the actual application:
1. Establish authoritative persisted tenant and individual memberships with independent billing-owner permission, revocable secure sessions, no fallback JWT secret, password recovery and rate-limits. Audit all production read/write/API routes and default-deny authorization.
2. Introduce tenant scope to each relevant D1 table/relation, all joins/unique constraints, branch ownership, inventory/POS/sales/suppliers/employees/customers/prescriptions/reports/settings/notifications and all exports/third-party calls. Verify every mutation and read against authenticated tenant membership and least privilege. Review data migration, backup/restore and handling of real clinical data separately; no customer/clinical data belongs in billing.
3. Provision only an approved dedicated central test Worker/D1 store, verify the actual HTTPS transport, separate Pharmacy assertion key and Paystack test credential securely, sign/route one approved central webhook and test with synthetic records. The local fixture transport is intentionally not a public network client and pins the exact candidate.
4. Implement reviewed real entitlement and expiry/renewal/reconciliation/refund/reversal controls only after tenant isolation is proven; never receive pharmacy sales or medical payments as Hauzral SaaS fees. Independently approve actual account/payout routing, merchant eligibility, live credentials, terms and public/commercial launch. No live-mode implementation exists in this pilot.


## Private Popup fixture (central v0.2.0)

A new explicit `central-popup-fixture` mode uses the reviewed shared candidate commit `8504408704fee24efbccb28bae8b2222d568018d` (version 0.2.0). Unpack it locally and use the existing individually provisioned synthetic owner/staff accounts:

```sh
export PHARMACY_STAGE_MODE=synthetic
export PHARMACY_STAGE_BILLING_MODE=central-popup-fixture
export PHARMACY_STAGE_CENTRAL_CANDIDATE_DIR=/absolute/path/to/hauzral-central-billing-popup-v2
npm run stage:pharmacy
```

Open the same loopback UI at http://127.0.0.1:41938/login. This mode verifies exact shared Worker, envelope, catalog, auth and both migration fingerprints; it keeps a separate `pharmacy-central-popup-stage.sqlite` file with a generated synthetic encryption key, a central encrypted provider session envelope, and a separate stable logical-key table in the stage DB. Earlier v0.1 central and direct mocks remain separate; do not mix their receipts or enable automatic migration of production data.

Sign in with an individual synthetic owner account, select manual M-Pesa or card and initialize one saved KSh500/30-day renewal. Initialization does **not** open a modal or complete a payment. Click **Open simulated Popup** to retrieve the provider-generated synthetic `accessCode` from the authenticated, same-origin CSRF-protected server endpoint for this exact initiating owner/reference. The central Worker enforces product/tenant/actor/email binding, test mode, encrypted code, expiry rules and immutable references. The code is absent from HTML, never logged or placed in local/session storage, and passed only in memory to a local fake SDK's one-argument `resumeTransaction(accessCode)`. No real Paystack script, iframe, provider network, SMS, OTP, payment PIN, phone number or card entry is enabled; CSP allows only same-origin scripts/connects and disallows frames.

Closing the simulated Popup or receiving any success signal is not payment confirmation. Choose “Lost notification; verify later”, close/reopen the existing Popup if necessary, then explicitly click **Check saved central payment**. Only independent server verification/webhook processing changes the persisted test receipt. Provider session URL/code are cleared after verification. If the same reference has a hosted URL but no access code, a separate explicit fallback requires confirmation that payment has not completed and resumes that same simulated redirect; it never initializes another intent automatically. Missing encryption configuration, nonowner, bad reference or ambiguous intent fails closed; check the saved reference rather than starting a duplicate.

An eventual approved actual HTTPS sandbox would use the documented Paystack Popup SDK (https://paystack.com/docs/v2/ke/payments/online/checkout/popup): the backend initializes and provides the access code, then an explicitly clicked client runs `new PaystackPop().resumeTransaction(accessCode)`. Configure a separately reviewed, narrow CSP for official SDK/checkout origins and real test Worker TLS, securely provision distinct assertion + encryption + Paystack test keys, use the provider's own M-Pesa prompt/PIN or issuer OTP/3DS if required, and verify actual webhook delivery and provider callback with the saved server reference. Not all payments trigger OTP. Do not add any Hauzral OTP/PIN input or collect a real card/phone. Actual provider SDK/OTP/3DS and real central D1 are **unverified here**; no public launch or real entitlement.

Test the two central snapshots independently, plus the fake SDK controller and previous suites:

```sh
PHARMACY_CENTRAL_TEST_DIR=/absolute/path/to/hauzral-central-billing-candidate PHARMACY_POPUP_TEST_DIR=/absolute/path/to/hauzral-central-billing-popup-v2 npm run test:pharmacy
```

Optional actual central tests skip in hosted CI when their exact local artifact is unavailable; both passed independently locally. The Popup integration test checks code absent from HTML, encrypted central storage, exact owner-only resumption (including different signed actor in same tenant), cross-product/tenant refusal, no-key failure, same-intent fallback, restart with same code, independent verification, clearing provider access, and idempotent replay. Phone-sized browser test verifies explicit open, close/reopen, lost notification and verified receipt with no external requests or client storage. No production code or deploy settings changed.

## Retail M-Pesa availability correction (separate from software licenses)

The exact user-reported plan-upgrade/“M-Pesa prompt sent” labels were not found in this pharmacy source. However, the original retail `POST /api/pos/sale` accepted M-Pesa, trusted the client-supplied total as paid and generated a random MP-prefixed reference before marking the sale and payment completed, without any verified payment provider. This draft narrowly blocks the M-Pesa retail method (including common spelling variants) before any inventory, patient, prescription, sale or payment database access. No prompt, OTP, provider transaction, stock decrement or receipt occurs, even with client-supplied paid/reference claims or demo/live flags. The POS and payment settings visibly disable M-Pesa; they cannot override the server guard. The login description also clarifies the unavailable live retail method.

The separate KSh 500 / 30-day software-license fixture remains an isolated synthetic test, never used to collect retail or healthcare payments. Other existing retail methods are preserved outside this narrow correction; their legacy accounting, provider verification and tenant safety must be separately reviewed before production. Do not treat historical generated references or sample/demo payment rows as evidence of successful external provider settlement; reconcile them separately rather than altering any existing records. A real retail M-Pesa integration requires a separately approved merchant account, provider-hosted verified payment setup, secure tenant authorization, transaction-backed inventory/payment settlement and deliberate confirmation handling — no fake success, no real OTP/PIN collection or immediate simulated upgrades. No real prompt is sent by this draft.

The retail regression tests execute the actual route with a synthetic signed staff identity and a database trap to demonstrate zero access for M-Pesa, including fabricated reference/payment claims. A separate, minimal in-memory synthetic purchase confirms the existing cash path remains unchanged. No real customer, medical, inventory or merchant records are loaded.
