# The certificates service — Apple signing material

The `certificates` service reconciles Apple signing certificates, bundle IDs, and provisioning
profiles for brands with a desktop or mobile target, via the App Store Connect API. It is the
only thing that WRITES the signing tree; nothing copies the tree anywhere, because every reader
reads it in place ([#891](https://github.com/omegajs-dev/omega/issues/891)).

## Where each signing file is read and written

- Each file is looked up on its own through the ONE cascade ([the ruling](../shared/rulings.md)): the brand's own `.omega/certificates/apple/`, else the same path in its company's tree (`company: { id }`, [#677](https://github.com/omegajs-dev/omega/issues/677)).
- A brand holding no signing file uses its company's whole tree, and one that wants its own Apple account holds its own files. A standalone brand has its own alone.
- Nothing checks that the files found belong together. A brand holding one half of a pair and its company the other does not sign: openssl refuses the export and the walk reports it.
- ONE function answers for every surface, `@omega.js/config`'s `heldFile`, by the file's row in the env schema ([the rows](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission)): the walk here, and every desktop reader through the one derivation at the env load (`@omega.js/devkit/signing-env`).
- **READ**: its `path` is the brand's file, else the company's. A certificate the company answers prints `reused from company`.
- **WRITE**: its `home` is the place the file is already held, so a renewal replaces the file its read came from. A file no level holds goes to the company tree when the brand has a company on this machine, else to the brand's.
- **Two files are written beside another one**: a `.p12` beside the `.cer` it is made from, and a private key beside its request. So a brand's certificate never overwrites the company's `.p12`, and a `.p12` is fresh or stale by the file in that folder.

Layout of a tree, under the gitignored `.omega/certificates/apple/` of the brand root or the company tree:

```
AuthKey_{APPLE_API_KEY_ID}.p8                           App Store Connect API key
certificates/{TYPE}.cer + .p12                          downloaded or created, then exported
csr/{TYPE}/{private.key,request.csr}                    PRESERVED: the issued cert needs this key
profiles/{BRAND_ID}/{TYPE}/{PLATFORM}.mobileprovision   per-brand — a profile binds ONE bundle ID
```

## What it reconciles

- **`api-key`** — the sanity checkpoint: which Apple account (issuer, team, key) the
  downstream operations act on.
- **`certificates`**: per cert type, REUSE before anything else (#892). Apple only issues so
  many certificates, so a valid one on the account is never minted over: it is downloaded when
  neither level holds the `.cer` (delete it to force a re-download) and exported to `.p12` with
  the `csr/{TYPE}/private.key` the tree finds.
  No valid cert and automatable → created via a reused CSR, downloaded, exported; no valid cert
  and manual (`DEVELOPER_ID_*`) → the local `.cer` is validated, and a missing one prints the
  portal URL and warns. Each type's ONE `.p12`, the one a build signs with, is then imported into
  the macOS login keychain (best-effort, never in dry-run).

  Then the VALIDITY line, per type, from the ONE expiry reader
  (`certificateExpiry`, [@omega.js/devkit](../devkit/index.md)):

  | Days left | Line | Status |
  |---|---|---|
  | 30 or more | `expires 2030-11-23 (1533 days)` | success |
  | under 30 | `⚠ expires 2026-10-02 (20 days)` | **warned** (it still signs) |
  | expired | `✗ EXPIRED 2026-08-01 (42 days ago)` | **error** |

  Two more states are ERRORS ([#891](https://github.com/omegajs-dev/omega/issues/891)), not
  warnings, because the type cannot produce signing material at all and the mac build that
  reads it would ship unsigned:

  - **no private key**: a valid certificate with no key at either level. The message names the
    type, every `csr/{TYPE}/private.key` path it looked at, and the two fixes: copy the key
    from the machine whose CSR created it, or (a truly lost key) revoke the certificate in the
    portal and re-run so a new one is issued from a CSR this machine holds.
  - **export failure**: openssl refused, for a key of another request say. Neither path makes a
    create call, and a refused export leaves no `.p12`.
  - **With no list from Apple nothing is made.** A key without admin access may not read the account's certificates: a manual type is judged from its local file, and any other fails the step on Apple's reason.
- **`bundle-ids`**: the brand's bundle ID exists with the required capabilities. It is
  `composeBundleId(certificates.providers.apple.bundleIdPrefix, brand.id)`, a reverse-DNS
  prefix plus the brand id with hyphens as dots. Platforms derive from the enabled targets
  (desktop → MACOS, mobile → IOS).
  - Each missing capability is a change of its own, so one Apple refuses fails the step and is named.
- **`profiles`** — provisioning profiles for the brand's bundle ID × every applicable cert
  type and platform, downloaded per brand. Device lists are fetched lazily, only when a
  development profile actually needs creating. **Developer ID types ask for NONE**
  ([#891](https://github.com/omegajs-dev/omega/issues/891)): `DEVELOPER_ID_APPLICATION` and
  `DEVELOPER_ID_APPLICATION_G2` map to a null profile type, exactly as the installer types
  always did, because Developer ID is DIRECT distribution (signed, notarized, no profile
  embedded) and a profile only carries entitlements Apple reviews. Requesting one anyway
  produced a per-brand file every build then had to be told to ignore, and a stale copy in a
  target dir was the only thing desktop's `validate-certs` had left to complain about.

## Config and credentials

| Key | Meaning |
|---|---|
| `certificates.enabled: false` (or `certificates: false`) | Skip. Also skipped with no desktop or mobile target. |
| `certificates.providers.apple.bundleIdPrefix` | The reverse-DNS prefix, the brand's own else its company's. Onboarding makes one where neither names it ([README](../../packages/manager/README.md#what-a-new-brand-takes-from-its-company)), and a run that finds none ASKS ([#635](https://github.com/omegajs-dev/omega/issues/635)). |
| `certificates.providers.apple.certificates` | Which cert types to reconcile. |

`APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, `APPLE_TEAM_ID` are required, each saved for every brand of the company, as the prefix is ([company.md](company.md#where-an-answer-is-saved)).
`CSC_KEY_PASSWORD` is auto-generated on the first real run and persisted to the SIGNING ROOT's
`.env` (the company tree for a brand of a company: shared `.p12` files need the one shared
password), only when no level holds one. `APPLE_KEYCHAIN_PASSWORD` is optional and suppresses macOS keychain prompts.

## Gotchas

- **Never rotate `CSC_KEY_PASSWORD`.** A `.p12` must carry a real password (modern macOS
  rejects an empty one with "MAC verification failed"), and rotating orphans every existing
  `.p12`.
- **The `.p8` downloads ONCE**: Apple never re-serves it. An interactive run opens the keys
  page Enter-gated and watches `~/Downloads` for `AuthKey_<APPLE_API_KEY_ID>.p8`, filing it into
  the signing tree. That one name is the one the desktop build reads too, so another key's file
  beside it is never used.
- **`DEVELOPER_ID_*` certs have no API path.** Apple requires an Account Holder login to issue
  them, so the interactive walkthrough stages the CSR itself, opens the portal create page, and
  watches Downloads for the issued `.cer`, taking one by its type and expiry alone; a headless
  run keeps printed guidance and converges on rerun.
- **Apple's agreements are a wait, never a failure.** Until someone accepts them at Apple, the steps warn and name them, and the run goes on.
- **The per-brand profile segment matters.** A new profile lands in the company's shared tree,
  but a profile binds one bundle ID: without `profiles/{BRAND_ID}/`, the company's brands
  would overwrite each other's profiles.
- **`--force-recreate` was not ported.** Delete the local `.cer` to force a re-download;
  expired certs recreate automatically.
- **The legacy seed is a one-time, by-hand copy.** A brand migrating off omega-manager copies
  the legacy `_shared/certificates/apple/` tree into the company tree (`AuthKey_*.p8`,
  `certificates/*.cer`, `csr/*/{private.key,request.csr}`; skip `_backups` and the legacy
  `.p12` files) and lets the walk re-export every `.p12` with the password it mints or reads.
  The step is in the [migration playbook](migration.md); [#885](https://github.com/omegajs-dev/omega/issues/885)'s
  migrate verb automates it later.
