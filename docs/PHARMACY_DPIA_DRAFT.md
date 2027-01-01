# Hauzral Pharmacy POS — draft data protection impact assessment and production gates
**Version:** 0.1 — 1 January 2027. **Status:** preliminary vendor technical evidence; unsigned, not submitted, not approval.  
**Scope:** the secure, staff-facing, single-pharmacy release candidate and the fictional-data QA environment. This draft does not authorize processing real personal data, national exchange, or retail payments. The licensed pharmacy operator must complete and review this assessment with its data-protection lead and qualified Kenyan advisors.

## 1. Controller, processor and consultation
| Item | Required before real processing |
| --- | --- |
| Pharmacy controller, premises and PPB registration | Name, physical site, license, permitted activities, facility/registry IDs, accountable pharmacist; not yet established. |
| Hauzral vendor/processor | Confirm registration/legal entity, whether it acts as processor, controller or both for particular purposes, contracts, contact, subprocessors and ODPC registration evidence. |
| Privacy lead and security owner | Named and authorized people; contact and escalation channels; approval signatures; dates of periodic review. |
| Consultation | Licensed pharmacist, facility manager, data-protection lead, affected staff and relevant patient representatives; document views, changes, and unresolved risks. No consultation is claimed. |

## 2. Processing and purpose
Staff record authentic existing prescriptions for known patients, dispense non-controlled medicines following an independently enrolled pharmacist's review, account for stock and payment, and maintain auditable records. Administrators manage branch configuration and authorized staff. The release is not a diagnosis, prescribing, clinical AI, or patient-facing service. New-patient registration, controlled-drug dispensing, clinical online payment, external HIE transactions and live real-data operation are not authorized in this candidate.

| Data category | Necessary purpose | Access or restrictions |
| --- | --- | --- |
| Staff account, role, branch, active status, authentication and session metadata | Authenticate eligible staff and enforce role restrictions | No plain-text passwords; scoped session data; professional enrollment independently verified. |
| Existing patient identity, contact details, demographics and limited medical information | Identify patient and support licensed pharmacist review | Clinical role only, minimum necessary access; no public patient pages, advertising or third-party AI. |
| Verified existing prescription reference, prescriber, medication/quantity, relevant dates, dispense state | Record and validate an existing prescription and medication fulfilment | Clinical role only, no issuance or diagnostic decision support; do not duplicate patient details in finance receipts. |
| Stock lot, expiry, quantities, branch, supplier and inventory journal | Stock integrity, traceability and reconciliation | Authorized staff; batch/branch checks; no real supplier payment simulation. |
| Verified OTC cash / transaction receipt; separate provider token, amount and status if later approved | Account for purchases and reconcile settlements | No M-Pesa PIN, card number or OTP kept in app; no patient/clinical data sent to payment processor. Digital payment module locked pending separate merchant approval. |
| Security and transaction audit | Detect anomalous access, investigate incidents, demonstrate accountability | Minimized event metadata and internal references, restricted review, no raw request payload, clinical notes, secrets or authentication cookies. Audit records themselves can be sensitive and need controlled access. |

**Proposed flow:** staff browser over HTTPS → authenticated Worker → isolated relational database → authorized response. Payment and registry connectors are disabled/not live. The QA D1 installation contains only fictional fixtures and has no real patient or supplier feeds. Production topology, hosting location, data replication, exports, incident logging and recovery locations are unapproved. State them accurately in the final DPIA with a diagram, named recipients, purpose and data minimization policy.

## 3. Necessity, proportionality, lawful basis and rights
- The licensed controller needs to document the lawful basis and additional conditions authorizing each health-data purpose, as well as confidentiality duties. Do not treat consent as universally sufficient or collect more identifiers merely to pass a checklist. Provide a clear privacy notice before collection and an intake process for requests, corrections, access, objections and other applicable rights; authenticate the requester and record/disclose the minimum necessary.
- Any use involving children or other vulnerable people needs a separately approved workflow and safeguards. Do not permit unreviewed registration or guardian workflows.
- Agree a records schedule based on actual legal and clinical obligations, including audit, financial, backup, exports and legal holds. No invented retention period. Configure and verify secure disposal and correction procedures without silently rewriting clinical or financial history.
- Keep production and QA isolated. Debug only with synthetic data or appropriately authorized minimized extracts. Never post sensitive health information in support chats, analytics, unreviewed application logs or GitHub.
- International transfers and localization require separate legal/technical assessment: hosting, backups, telemetry, keys, TLS termination and all recipients. Cloudflare D1's documented locations/jurisdictions do not establish Kenyan health-data residency. Provider encryption alone does not resolve sovereignty. Select and approve a lawful deployment architecture before any real records are imported.

## 4. Risk register (preliminary; no residual risk has been accepted)
| Scenario | Inherent risk | Existing candidate evidence or mitigation | Residual action required |
| --- | --- | --- | --- |
| Stolen staff account or inappropriate record access | High | Server-side roles and opaque expiring sessions; verified pharmacist enrollment; scoped single-installation access, scrypt password storage and rate controls | Confirm identity lifecycle, MFA and revocation, access review, audit clinical access and test staff training and abuse cases. |
| Incorrect medication, quantity, stale batch, duplicate receipt | High | Synthetic tests of pharmacist-reviewed non-controlled dispensing, batch-lot selection and atomic sale/stock operations; duplicate request handling | Independent pharmacist review, safety/UAT including real-world exceptions, downtime and reconciliation; separate controlled-drug/clinical workflows remain out of scope. |
| Foreign storage or onward disclosure | High | QA uses fictional data. Cloudflare documents managed AES-256 at rest and TLS for D1 transit | Determine approved location, encryption key custody/access, subprocessors, contract and documented transfer basis/localization. Do not place real data in QA. |
| Data modification or loss | High | Transaction checks, stock and clinical journals, distinct QA and production; provider recovery feature documented | Test restorable encrypted backups on isolation; approve RPO/RTO, validate retention, audited safe restore and reconciliation; independent audit anchoring. |
| Misreported or fabricated payment | High | Cash checkout verified in tests; OTC Paystack adapter is non-live and mock-tested; provider-owned authorization design | Pharmacy-specific approved merchant, live verification/settlement/refunds, no clinical data to payment provider; no payment charges during QA. |
| Unlawful exchange or unverified national identifiers | High | HIE and IDSR transmission held; no real records sent | DHA sandbox credentials and assigned scope, professional/facility identity and consent, terminology, supported profiles, tests, independent approval and safe retry/receipt. |
| Service outage/clinical workflow interruption | High | Isolated tests and transaction safety | Approve uptime/capacity, documented offline manual procedure, emergency continuity, restore drills and reconciliation. Free QA hosting is not production SLA evidence. |
| Privacy incident / unauthorized export | High | Role-gated endpoints and minimal data flow, security controls reviewed in candidate | Complete incident response, monitoring and escalation, notification assessment/timelines, vendor contracts, subject-rights and export controls; exercise before launch. |

## 5. Eight DHA self-attestation gaps
| Gap | Evidence in candidate | Release requirement |
| --- | --- | --- |
| ODPC registration | No registration claimed | Determine controller/processor roles, apply via [ODPC portal](https://cie.odpc.go.ke/Account/Register) with verified information; obtain evidence. |
| DPIA | This unsigned preliminary draft | Complete operator-specific information/consultation and signed risk assessment, submit as required and obtain necessary review before processing. ODPC guidance calls for submission 60 days before new high-risk processing; a proposed date must not be represented as an authorization to go live. |
| Encryption at rest | Provider-managed D1 encryption documented | Confirm actual approved production storage, encrypted backups/exports/logs, key management and residency. No customer-held/field-level encryption claim. |
| Encryption in transit | QA website HTTPS; D1 provider TLS documented | Verify all live client, internal, service, backup and exchange connections; secure origin/access and TLS policies. |
| Immediate reportable diseases | Not live | Establish applicable pharmacy IDSR scope, approved case definitions, authorized report reviewers and official transport; test only official sandbox without real patient data. |
| Kenya HIE connectivity | Not connected to national HIE | Obtain approved sandbox credentials; validate facility/practitioner/patient registry IDs, consent, terminology and supported FHIR resources; successful DHA UAT and approvals. |
| Tamper-resistant audit trail | Candidate journals; enhanced audit implementation reviewed separately | Verify audit coverage, tamper detection, secret/key and independent anchor custody, authorization, retention, quarterly review, monitoring, evidence and recovery drills before attestation. |
| Weekly IDSR reporting | Not live | Confirm applicable reporting and current approved schema/channel with DHA/MOH; verify counts, reports, dates, no duplication and acknowledgement in official sandbox. |

## 6. Evidence and go-live checklist (all approvals open unless separately documented)
- Named licensed pharmacy and pharmacist, registration and configuration verified; no legacy patient records inspected during QA.
- Document ODPC registration, processing contracts, approved hosting/locality, DPIA, privacy notices, retention and rights handling; consult if unresolved.
- Pin the exact code commit and QA test environment, record security test results, independent review and remediation evidence; security testing must be separately scoped and authorized.
- Complete access control and auth lifecycle tests, tamper evidence/anchor tests, encryption and transport evidence, backup restore rehearsal on fictional data, incident-response exercise and capacity review.
- Implement and validate applicable reporting, consent, HIE and claims requirements under the official integration program; no external health-data submission from synthetic QA except approved official sandbox when credentials and authority exist.
- Obtain DHA certification and facility-specific go-live approval before real clinical operations. Merchant approval is separate. Production remains locked and untouched until all applicable gates pass, the controller accepts residual risk and a reviewed non-destructive migration/rollback plan is authorized.

## 7. Sign-off
Controller: [not established]. Responsible pharmacist: [not established]. Processor/privacy/security owner: [not established]. Consultation date, review decision and signature: [pending]. Residual risk approval and authorization to process: **not granted**. Planned dates require confirmation by actual operator and regulator; no commitments or fees entered automatically.

## Official source register (reviewed 1 January 2027)
- [DHA certification process and evidence](https://certification.dha.go.ke/process); [DHA pharmacy system functional guidance (section 2.4)](https://www.dha.go.ke/uploads/Digital_Health_Solutions_Standards_and_Guidelines_1f27d8ac8f.pdf#page=27); [Health Information Management Procedures Regulations 2025](https://www.dha.go.ke/uploads/The_Digital_Health_Health_Information_Management_Procedures_Regulations_2025_d3437d6834.pdf).
- [ODPC DPIA guidance](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Data-Protection-Impact-Assessment-1.pdf); [health-data guidance](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Processing-of-Health-Data.pdf); [cross-border guidance](https://odpc.go.ke/wp-content/uploads/2026/04/Guidance-Note-on-Cross-border-Data-Transfers.pdf); [data-subject rights](https://www.odpc.go.ke/rights-of-a-data-subject/).
- [DHA developer onboarding](https://afyaconnect.dha.go.ke/get-started); [HIE shared-health-record API](https://hie-docs.dha.go.ke/sharedhealthrecord/shr-records); [Kenya ePrescription IG development build](https://fhir.dha.go.ke/ig/erx/use-cases.html).
- [Cloudflare D1 security](https://developers.cloudflare.com/d1/reference/data-security/), [locations](https://developers.cloudflare.com/d1/configuration/data-location/), [Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/).
