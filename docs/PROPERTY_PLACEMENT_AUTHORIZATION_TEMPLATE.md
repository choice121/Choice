# Property Marketing & Managed Placement Authorization Agreement (Template)

> **Important Note:** This is an operational business template for structuring your owner/manager authorization records. Have a licensed real estate attorney in each operating state review and customize it before execution (brokerage licensing, advertising disclosure, trust-account, and Fair Housing rules vary by state).

---

## 1. Parties & Property Identification
- **Authorized Placement Partner:** Choice Properties ("Partner")
- **Property Owner / Authorized Manager:** `[Full Legal Name / LLC]` ("Owner")
- **Owner Mailing Address & Email / Phone:** `[Address] | [Email] | [Phone]`
- **Authorized Property Address (Physical):** `[Street Address, Unit, City, State, ZIP]`
- **Legal / Parcel Ref (Optional):** `[Parcel / APN]`
- **Effective Date:** `[MM/DD/YYYY]`
- **Initial Term:** `[e.g., 90 days / 6 months / 12 months]` (auto-renews or ends upon lease execution / written termination)

---

## 2. Scope of Authorization (Non-Exclusive / Exclusive)
Check one:
- [ ] **Non-Exclusive Managed Placement Authorization** — Owner may continue listing the Property directly or on public feeds; Partner is authorized to market and place qualified applicants under the Program Terms below.
- [ ] **Exclusive Leasing & Placement Authorization** — Partner is the sole authorized leasing representative during the Term.

**Permitted Activities:**
1. Publishing and distributing the Property on Choice Properties' website, curated client links, and approved marketing channels using authentic photographs and accurate physical property facts.
2. Collecting rental applications, verifying identity/income/rental history, and presenting qualified applicants to Owner (or executing under a Master Lease Addendum if checked below).
3. Coordinating lease preparation, disclosures, and move-in onboarding upon written approval.

---

## 3. Baseline Property Facts vs. Authorized Placement Program Terms
### A. Fixed Property Facts & Constraints (Owner-Confirmed)
- **Monthly Base Rent:** `$[Amount]`
- **Bedrooms / Bathrooms / Sq Ft:** `[Beds] / [Baths] / [SqFt]`
- **Minimum Lease Term (HOA/Owner Constraint):** `[e.g., 12 months]`
- **Utilities Covered by Owner:** `[e.g., None / Trash / Water — check only confirmed items]`
- **Utility Systems Present:** `[Electric / Gas / Septic / Well / HOA / Pool]`
- **Appliances Included / Hookups Only:** `[Confirm W/D included vs. hookups only]`

### B. Flexible Placement Program Terms (Authorized Under This Agreement)
Owner authorizes Partner to offer eligible applicants the following program-backed terms (check applicable):
- [ ] **Standard Deposit:** `$[1× Rent]` refundable
- [ ] **Reduced / Fixed Deposit:** `$[500 / 1,000]` refundable (or `0.5×` monthly rent)
- [ ] **$0 Upfront Deposit / Deposit Alternative:** Backed by `[Surety Bond / Risk-Mitigation Reserve / Partner Guarantee]`
- [ ] **Split Deposit Plan:** Up to `[2–3]` monthly installments
- [ ] **Move-In Concession:** `[e.g., $500 off first full month's rent]` — funded by: `[ ] Owner  [ ] Partner`
- [ ] **Flexible Screening Criteria:**
  - [ ] No minimum credit score (income stability & rental history prioritized)
  - [ ] Alternative income verification (bank statements / offer letter / self-employed proof)
  - [ ] Case-by-case review for prior evictions older than `[12 / 24]` months
  - [ ] Co-signers, guarantors, and housing vouchers accepted

---

## 4. Risk Mitigation & Optional Master Lease Addendum
- [ ] **Direct-to-Owner Lease:** Tenant signs lease directly with Owner; Partner coordinates placement and collects agreed placement fee of `[Fee / %]`.
- [ ] **Master Lease / Sublease Addendum:** Partner executes a separate Master Lease Agreement with Owner and holds primary payment/risk responsibility; Partner offers resident-facing placement terms under that addendum.

*(Attach separate Deposit-Guarantee, Lease-Guarantee, or Master Lease Addendum when selected.)*

---

## 5. Advertising Accuracy, Compliance & Content Standards
1. **Authentic Address & Photos:** Partner markets the real physical address and authorized listing photography without misleading physical alterations.
2. **Written Disclosures:** Final rent, security deposit, non-refundable fees, utilities, and lease duration are itemized clearly in the executed lease before move-in funds are collected.
3. **Fair Housing Compliance:** Both parties comply strictly with the federal Fair Housing Act and applicable state/local ordinances (including individualized screening assessments where required).
4. **Data & Application Privacy:** Applicant PII and screening materials are handled under Partner's published Privacy Policy and applicable FCRA rules.

---

## 6. Compensation, Termination & Record Retention
- **Placement / Marketing Fee:** `[Flat $ / % of 1st month / None to Owner — funded by program]`
- **Termination:** Either party may revoke authorization upon `[7 / 14 / 30]` days' written notice to the email listed above; Partner will deactivate active marketing links within `[48 hours]` of confirmed revocation (excluding applicants already under pending executed lease).
- **Record Retention:** Signed copies of this authorization and any addenda are retained for `[3–5]` years (or longer if required by state law).

---

## 7. Signatures

| **Property Owner / Authorized Agent** | **Choice Properties Representative** |
|---|---|
| Signature: `___________________________` | Signature: `___________________________` |
| Printed Name: `[Name]` | Printed Name: `[Name]` |
| Title / Entity: `[Owner / Manager]` | Title: `[Authorized Representative]` |
| Date: `[MM/DD/YYYY]` | Date: `[MM/DD/YYYY]` |

---

## Recommended Operational Folder & Workflow
1. Store one signed PDF per property linked strictly to `property_id` (e.g., `authorizations/{property_id}_{YYYY-MM-DD}.pdf` in Supabase Storage private bucket — never public).
2. Track four internal fields on each authorization record: `status` (`active` | `pending` | `expired` | `revoked`), `agreement_type` (`non_exclusive` | `exclusive` | `master_lease`), `expires_at`, and `permitted_terms_tier` (matching your 5 `client_terms_profiles` presets).
3. Use a single reusable master PDF template with merge fields (`{{address}}`, `{{owner_name}}`, `{{base_rent}}`, `{{deposit_mode}}`, `{{screening_tier}}`, `{{concession_funded_by}}`) and e-signature capture so generating an owner packet takes under 60 seconds.
