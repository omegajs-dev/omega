# The account service — the brand's required accounts

The `account` service makes sure the configured admin accounts exist in the brand's Firebase
Auth with the resolved passwords, carry the admin role and the highest plan on their Firestore
user doc — and that NO ONE ELSE holds the admin role. It runs AFTER the update/deploy pass,
because the calls it makes, for a new account and for marketing, reach the live brand backend.

## What it reconciles

One operation, `users`. Per configured entry:

- **`account: true`, no account yet**: the brand's deployed backend makes it, asked with the admin key (`POST /omega/admin/users`), then `roles.admin` and the highest plan are set on its user doc.
  - It is a person's account like any other: they agree to the terms at their first visit, and get the welcome mail then.
  - When the backend does not answer, no account is made, the step fails and says to deploy the backend first, and `omega manage` exits 1. The next run makes it.
  - A refused role loses nothing either: the next run finds it missing and gives it.
- **`account: true`, an account there**: the password is converged, `roles.admin` and the highest plan are set on the user doc, and the contact is synced to marketing when flagged.
  - The password is written only when Google says the one in place is wrong, since a write signs the admin out everywhere. With no Firebase key in the config it is not checked. A check Google refuses warns, and no answer ends the step.
- **`marketing: true` only**: the contact is pushed to the marketing providers when the auth user
  exists, and skipped quietly when it does not.

Then the AUDIT, whatever was refused before it: any other user holding `roles.admin` FAILS the
service. An unauthorized admin is not a warning.

## Config

| Key | Meaning |
|---|---|
| `account.enabled: false` (or `account: false`) | Skip. |
| `account.admins[]` | The required accounts, `{ email, account, marketing }`, with `{domain}` templated from `brand.url`. The schema default is `support@{domain}` ONLY; a company's own list lives in its company omega.json5 and replaces the default whole. |
| `cloud.config.apiKey` | Read for password verification and backend calls (the cloud service lands it). |
| `cloud.shared: true` | Skip — the owning brand manages accounts. |

The service also skips with no `backend` target, when
`.omega/secrets/service-account.json` is missing (run the cloud service first), with no
`brand.url`, and with a `brand.url` on a default Pages host (`*.github.io`, the address an unset
`brand.url` resolves to, [config.md](../shared/config.md)), whose reason is
`brand.url is the hosting provider's default address (<host>): no domain to manage`.

**Passwords** resolve per account through the owner channels, lazily — nothing happens until
an account actually needs one: `OMEGA_ACCOUNT_PASSWORD__*` env var →
`config/hooks/account/password.js` → a lazy `ACCOUNT_PASSWORD_SEED` derivation. A brand fully
covered by env vars or hooks never grows a seed in its `.env`.

- An `OMEGA_ACCOUNT_PASSWORD__<EMAIL>` line has a row in the env schema that names no target, so no deploy sends it anywhere ([config.md](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission)).

## Gotchas

- **De-ITW'd from omega-manager.** The account list used to be hardcoded company Gmail
  addresses and the password a company-specific formula in code; both are config and owner
  channels now.
- **`firebase-admin` is not used.** The service talks to the Identity Toolkit REST API and
  `FirestoreREST` over the brand's own service account, which is what keeps it runnable from
  the manager without the admin SDK's ambient credentials.
