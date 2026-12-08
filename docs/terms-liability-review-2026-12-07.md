# Public Service liability terms

## Scope

Revised `public/terms.html` for the free BuildVision Psychrometrics website, REST API, MCP endpoint, shared charts, and exports. The existing terms excluded indirect damages but did not exclude direct damages or set an aggregate cap. The revised text adds a broad exclusion, a US $0 aggregate cap to the extent lawful, express ordinary-negligence language, defined protected parties, warranty disclaimers, user verification responsibilities, a limited release, third-party indemnification, severability, and survival. A prominent opening notice links directly to those provisions.

The existing public-access model, privacy disclosures, MIT and third-party licenses, and separately signed agreements remain in effect. No governing law, forum, arbitration requirement, or legal entity name was invented. The revision is prospective and does not claim to release accrued claims retroactively. The last-updated date remains December 7, 2026 because the prior text was also dated today.

## Limits and legal review

This is a proposed contractual allocation of risk, not confirmation that BuildVision has no liability. A US $0 cap or release can be unenforceable in whole or in part. Mandatory liability and consumer rights cannot be removed merely by stating a zero-dollar limit. The mandatory exceptions govern the exclusions, cap, release, and indemnity. Counsel should review enforceability for the actual operator, user locations, professional uses, and applicable law before publication.

The current website relies on footer links and a statement that use constitutes agreement. No affirmative acceptance flow, versioned acceptance record, or account was found. The API and MCP allow direct anonymous access. Revising a terms page does not establish that users actually received notice or agreed. Downloads and downstream recipients present the same issue, and a user cannot waive the rights of people they do not represent. These limitations are not fixed by this text-only change.

For a separate implementation, provide conspicuous notice and an explicit acceptance action before use, retain proportionate evidence of the accepted terms version and action, and address direct API/MCP use and shared-link entry points. Coordinate any retention or storage changes with the privacy policy. A browser-only dialog would not establish acceptance by direct API callers. Do not describe assent as implemented until those entry points and records are actually covered.

Counsel also needs to confirm BuildVision’s exact contracting entity and any governing-law or dispute-resolution provisions. Existing signed customer contracts are not overridden by these public terms. Website terms cannot reliably eliminate independent statutory, regulatory, or third-party claims.

## Primary authorities checked December 7, 2026

- [California Supreme Court, New England Country Foods, LLC v. VanLaw Food Products, Inc., S282968, opinion, pages 6 to 8 and 13](https://supreme.courts.ca.gov/sites/default/files/supremecourt/default/2026-08/S282968%20-%20R.pdf): the court discusses restrictions on releases for gross negligence and willful injury, including limits that only partly restrict damages. This is one jurisdictional example, not a determination that California law governs this Service.
- [Ninth Circuit, Berman v. Freedom Financial Network, LLC, No. 20-16900, pages 12 to 14](https://cdn.ca9.uscourts.gov/datastore/opinions/2022/04/05/20-16900.pdf): the court addresses conspicuous notice and unambiguous assent in online contract formation. Application to this Service is a risk assessment, not a ruling about this website.
- [UK Consumer Rights Act 2015, section 65](https://www.legislation.gov.uk/ukpga/2015/15/section/65): where applicable, consumer terms or notices cannot exclude death or personal injury liability resulting from negligence. This illustrates why the text preserves mandatory rights rather than promising universal immunity.

## Validation

Passed: `.venv/bin/pytest -q tests/test_site_metadata.py tests/test_response_security.py` (13 tests). HTML checks confirmed balanced markup, 12 sections, valid in-page links, and unique IDs. The changed files contain no em dashes. The scoped diff whitespace check passed. An independent read-only review found no internal contradictions or broken cross-references. These are technical and editorial checks, not a legal enforceability opinion.

## Release status

Local source revision only. No deployment or change to production has been performed for this revision. Unrelated in-progress work in the shared checkout is outside this scope.
