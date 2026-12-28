# The certificates service — Apple signing material

- The `certificates` service looks after what a brand has at Apple, through the App Store Connect API.
- A brand with a desktop or mobile target gets its signing certificates, its bundle ID and its provisioning profiles.
- A brand that lists its phone apps gets each app's bundle ID, whatever its targets, and [the push key](#push-keys) those apps need.
- With no such target and no listed app the service is passed over.
- It is the only thing that WRITES the signing tree. Every reader reads the tree in place.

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
AuthKey_{APPLE_PUSH_KEY_ID_SANDBOX}.p8                  push key of the sandbox environment
AuthKey_{APPLE_PUSH_KEY_ID_PRODUCTION}.p8               push key of production, the same file where one key serves both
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
- **`bundle-ids`**: each app of the brand has its bundle ID at Apple, with its capabilities.
  - **The brand's own comes first**, where a desktop or mobile target signs with it. It is the one the first desktop target declares (`targets.<name>.app.appId`), and it is registered exactly as declared.
  - With none declared it is `composeBundleId(certificates.providers.apple.bundleIdPrefix, brand.id)`: a reverse-DNS prefix plus the brand id with hyphens as dots. `brandBundleId(config)` in `@omega.js/config` answers both.
  - The prefix is asked for only where neither is there.
  - Platforms derive from the enabled targets (desktop → MACOS, mobile → IOS).
  - **Then each listed app**, `certificates.providers.apple.apps`, whatever Apple said of the one before it.
  - Each missing capability is a change of its own, so one Apple refuses fails the step and is named.
- **`push-keys`**: the push key of each environment an app is sent to in ([below](#push-keys)). With no such app it says so and goes on.
- **`profiles`** — provisioning profiles for the brand's bundle ID × every applicable cert
  type and platform, downloaded per brand. Device lists are fetched lazily, only when a
  development profile actually needs creating. **Developer ID types ask for NONE**
  ([#891](https://github.com/omegajs-dev/omega/issues/891)): `DEVELOPER_ID_APPLICATION` and
  `DEVELOPER_ID_APPLICATION_G2` map to a null profile type, exactly as the installer types
  always did, because Developer ID is DIRECT distribution (signed, notarized, no profile
  embedded) and a profile only carries entitlements Apple reviews. Requesting one anyway
  produced a per-brand file every build then had to be told to ignore, and a stale copy in a
  target dir was the only thing desktop's `validate-certs` had left to complain about.
  - **A profile counts only while Apple takes it.** One that expired, that Apple turned invalid (a changed capability does that, Push Notifications too), or that was made for another app id is made anew.
  - A file here that is of an earlier profile is replaced by the one that counts.
  - The service deletes none at Apple. If Apple refuses the name, it says which old one to delete.

- **A brand that only lists apps** passes `certificates` and `profiles` over with one line each, is asked for no prefix, and gets no `CSC_KEY_PASSWORD`.

## The apps a brand lists

- A phone app that no target of the brand builds is named by hand, so that it gets its bundle ID and its notifications.

```json5
certificates: {
  providers: {
    apple: {
      apps: [
        {
          bundleId: 'com.acme.app.mobile',
          name: 'Acme for iPhone',
          push: ['sandbox', 'production'],
        },
      ],
    },
  },
},
```

| Field of an item | Meaning | With none |
|---|---|---|
| `bundleId` | The app's whole identifier. No two items have the same. | The load fails: it is required |
| `name` | Its name at Apple | `brand.name` |
| `capabilities` | Its capabilities. Push Notifications joins them by itself where the app is sent to. | `certificates.providers.apple.capabilities` |
| `push` | Where it is sent to: `sandbox` is a build Xcode put on a phone, `production` is TestFlight and the App Store | `certificates.providers.apple.push` |
| `pushFrom` | Who sends to it: `backend`, `desktop` (the app on the owner's own computers), or both | `certificates.providers.apple.pushFrom` |

- `push`, `pushFrom` and `capabilities` beside the list fill in every item that says nothing of its own.
- A `push` beside the list counts for the brand's own identifier too, but only where a desktop or mobile target signs with it. A phone app that has the brand's own identifier and no such target is listed here.
- With no `pushFrom` anywhere it is the brand's backend. A brand with no backend sends from its desktop app. With neither nobody sends, and the key is only kept.
- `pushFrom: ['backend']` with no backend target fails the load, as an unknown word does. The line names the item.
- How a message is sent, from either place: [desktop/push.md](../desktop/push.md).

## Push keys

- Apple signs in whoever sends a notification by a push key, one `.p8` file. One key serves every app of the Apple team, so a company holds one for all its brands.
- A team has room for two. An older key works for both environments; a new one is made for one environment alone.
- **Apple has no API that makes one**, so a person makes it once, on Apple's page. omega does everything around it.
- The key is a file of [the signing tree](#where-each-signing-file-is-read-and-written), and its id is `APPLE_PUSH_KEY_ID_SANDBOX` or `APPLE_PUSH_KEY_ID_PRODUCTION` in the company's `.env`. The id of a key in the brand's own folder is in the brand's `.env`.

### What the `push-keys` step does

| What it finds | What it does |
|---|---|
| The id, and its file | One line. Nothing is asked. |
| No file here, but the key in [this computer's copy](#who-gets-the-key), of the same team and of the id the `.env` names, if any | Puts it back in the signing tree, with its id |
| The id, and its file nowhere | Warns, naming each place it looked at and both ways out: copy the file from the computer that has it, or delete the id's line to be asked for a new one. It never opens Apple's page for a second key. |
| No id, and a key held for the other environment | Asks Apple whether that key works here too, and keeps it for both when it does |
| No id, and Apple does not say whether the held key works here | Warns, opens no page, and the next run asks again |
| No key, and somebody at the keyboard | The walk below |
| No key, and nobody at the keyboard | Warns with Apple's page, and where the file and its id go |

- **The walk** opens [Apple's keys page](https://developer.apple.com/account/resources/keys/list) and says what to choose: the name `<company name> Push Sandbox` or `<company name> Push Production`, Apple Push Notifications service (APNs), the environment, and Team Scoped.
- It then watches the Downloads folder for a push key, one that was there before the run included. The App Store Connect key is never taken for one.
- **Every key is checked with Apple before it is kept**: omega sends one notification to a device that cannot exist. No phone gets anything.
- A key Apple refuses stays in Downloads with the reason, and Apple is asked about it again after 30 seconds.
- The kept key files, this one and the App Store Connect key, are made readable by their owner alone before they are moved.
- A dry run says what it would ask, take over or write, and does none of it.
- After a new key for an app the backend sends to, one line says the live backend gets it with its next `omega deploy`.

### Who gets the key

- **A backend** gets the key at each build and each deploy, worked out from the kept file: one line of base64 with the key, its id and the team's id, under `APPLE_PUSH_KEY_SANDBOX` or `APPLE_PUSH_KEY_PRODUCTION`. No line for it goes in a `.env`.
  - A brand whose backend sends to no app gets neither.
  - A deploy with a missing key stops, and names where it looked ([deploys.md](../shared/deploys.md)).
  - A value typed there wins over the kept file. It must be that same line: a path or the file's own text is refused, by the walk with a warning and by a deploy with a stop. Delete the line, and omega works it out.
- **A desktop app** holds no key, since anyone can unpack an app. The step writes the key to `~/.omega/push-keys/<company id>.json` on this computer, for its owner alone, and the brand's desktop app reads it there.
  - It is written only for a brand with an app its desktop sends to, and it keeps the keys the company's other brands wrote.
  - `<company id>` is the company brand's `brand.id`, or the brand's own with no company.
  - A key a brand keeps in its own folder beside its company's is not written there: the step warns, and that brand's desktop app cannot send. Its backend gets the brand's own key all the same.
- **A second computer** needs one of the two: the company's folder with the key file, or a copy of that file. A run of the service then does the rest.
- **To replace a key**, delete its id's line in the `.env` (both lines, where one key serves both environments), its file in the signing tree, and this computer's copy in `~/.omega/push-keys/`, then run the service again. While that copy is there, the step takes the old key over from it without a question.
- `npx omega status` lists each push key the brand holds: its environment, id and file. `--json` adds the team.

## Config and credentials

| Key | Meaning |
|---|---|
| `certificates.enabled: false` (or `certificates: false`) | Skip. Also skipped with no desktop or mobile target and no listed app. |
| `certificates.providers.apple.bundleIdPrefix` | The reverse-DNS prefix, the brand's own else its company's. Onboarding makes one where neither names it ([README](../../packages/manager/README.md#what-a-new-brand-takes-from-its-company)), and a run that finds none ASKS ([#635](https://github.com/omegajs-dev/omega/issues/635)). |
| `certificates.providers.apple.certificates` | Which cert types to reconcile. |
| `certificates.providers.apple.apps`, `push`, `pushFrom`, `capabilities` | The apps beside the brand's own identifier, and where notifications are sent ([above](#the-apps-a-brand-lists)). |
| `targets.<name>.app.appId` | The identifier a desktop target declares, in place of the prefix and the brand id. |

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
  beside it is never used. A push key downloads once too, and its id tells it apart.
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
