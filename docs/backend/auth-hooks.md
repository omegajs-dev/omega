# Auth Hooks (Consumer Project)

Auth hooks let a consumer project add its own logic to an account's life. omega runs its own handler first, then looks for a matching hook at `hooks/auth/{event-name}.js`.

| Hook | File | When it runs | When it throws |
|------|------|----------|---|
| `before-create` | `hooks/auth/before-create.js` | Before the account exists, after omega's checks: a throwaway address, and the daily cap for each network (`targets.backend.auth.signup.maxPerIpPerDay`, default 2; [how an address is counted](usage-rate-limiting.md#anonymous-counting-is-explicit)) | An `HttpsError` blocks the sign-up |
| `before-signin` | `hooks/auth/before-signin.js` | On every sign-in Google calls it for. omega does nothing else there | An `HttpsError` blocks the sign-in |
| `on-create` | `hooks/auth/on-create.js` | Once the account exists and has its record. The person has not agreed to anything yet | Logged, and nothing fails |
| `on-signup` | `hooks/auth/on-signup.js` | Once per account, last of all: the person has agreed, the record is finished, and every other part of [the sign-up's slow work](#the-steps-of-a-sign-up) is done | It is run again, up to five tries |
| `on-delete` | `hooks/auth/on-delete.js` | Once the account is gone from Firebase, before anything of the person's is deleted. The hook can read their record and every document of theirs | Logged, and nothing fails |

- **Google waits 7 seconds for a blocking hook** (`before-create`, `before-signin`), the start of the function included. Keep it short: a slow one loses the sign-up.
- **`before-create` always runs its hook**, for a call that names no IP address and for one Google has given up on too. The daily cap counts neither.
- **Google calls `before-signin` for its own sign-ins alone.** The desktop app and the extension sign in with a token of omega's, and nobody calls it for those.
- **`on-create` may run twice.** Google can deliver one event more than once. Write the hook so that a second run does no harm.
- **`on-signup` is the hook for work on a new customer**, such as a partner's reward. A second run after a failure has to do no harm.
  - It does not run for an account of the kind `service` ([common-operations.md](common-operations.md#make-an-account-from-code)).
  - It runs for a brand with no mail provider too. A provider that refuses holds it back until the mail goes out.
- **`on-delete` is the hook for what omega cannot reach**: a customer at a service outside, or a tree of your own in the Realtime Database. The person's documents need no line there, since [omega deletes them](personal-data.md#the-deletion) after it.
- **`on-delete` may run twice.** Google can deliver the event twice within seconds. Where Google's function died half way, or Google never told of the deletion, [the deletion's job](personal-data.md#how-the-deletion-runs) runs the hook.
- **An anonymous visitor** gets no record, no `on-create` and no `on-delete`.
- **One hook runs at each place**: the brand's own file, else its company's ([the backend code a company shares](../manager/company.md#backend-code)).

## The steps of a sign-up

| Step | Function | What it does |
|---|---|---|
| 1. The gate | `omega_authBeforeCreate` | The two checks and the brand's `before-create`. It writes no record |
| 2. The base record | `omega_authOnCreate` | Writes the whole `users/{uid}`: the defaults, and what Google told us. Then `on-create`. When Google never calls it, the person's first request writes the same record |
| 3. The browser's part | `POST /omega/user/activity` | The agreement, the attribution, the place. It marks the record finished and writes the job for step 4, in one transaction |
| 4. The slow work | `omega_usersSignupOnWrite` | The guess of the name, the referral, the mailing lists, the conversion, the mails, then `on-signup` |

- An account that code makes with `omega.createAccount()` skips step 1: Google calls no blocking function for it.
- **A website of a brand with no backend sends no step 3.** Where it shares the Firebase project of a brand that has one, that brand's backend runs steps 1 and 2. Steps 3 and 4 follow once the person agrees on a site of that brand.
- **A [custom-server backend](index.md#custom-server-mode--projecttype-custom-584) runs step 3 alone.** It has no triggers and no schedules. The person's first request writes the record, nothing runs the job of step 4, and no hook of this page runs.
- The job of step 4 is `users-signups/{uid}`. Each part has its own mark in the job's `done`, so a run that comes back does only what has no mark.
- A part that fails stops no other. Every 10 minutes the frequent cron starts a job of the last 7 days again that failed, or that nothing has touched for 30 minutes. After five tries the job is marked `deadLetter`, with one loud line in the log.
- What agreeing means, and who writes it: [consent.md](consent.md).

## The shape of a hook

- A hook is an ES module whose default export is the async function, loaded through the one handler loader.
- A CommonJS hook (`module.exports = ...`) is refused by name: `<file> must be an ES module with one default export (export default async (...) => {})`.
- No top-level `await`: the file is loaded by `require()`, which refuses an async module. An `await` goes inside the default export.

```javascript
export default async ({ ctx, omega, user, context }) => {
  // omega: the instance (omega.firebase.admin, omega.firebase.functions, omega.config, ...)
};
```

## What `user` and `context` carry

| Hook | `user` | `context` |
|---|---|---|
| `before-create`, `before-signin` | `AuthUserRecord` | `AuthEventContext` |
| `on-create`, `on-delete` | firebase-admin's `UserRecord` | `EventContext`: no `ipAddress`, `userAgent` or `locale` |
| `on-delete`, called by the deletion's job | `uid` and `email` alone, from the person's record | The `EventContext` of the job's write, `params.uid` in it |
| `on-signup` | The account's `User`, built from the finished record: `user.uid`, `user.plan`, `user.attribution`, `user.personal` | The `EventContext` of the job's write, `params.uid` in it |

### The fields of `user`

- Both records of Google's have the same fields:
  - **Identity**: `uid`, `email`, `emailVerified`, `displayName`, `photoURL`, `phoneNumber`, `disabled`, `tenantId`.
  - **Sign-in**: `passwordHash`, `passwordSalt`, `customClaims`, `tokensValidAfterTime`, and `multiFactor` with its `enrolledFactors[]`.
  - `metadata`: `{ creationTime, lastSignInTime }`.
  - `providerData[]`: `{ uid, displayName, email, photoURL, providerId, phoneNumber }`.

### The fields of `context`

- **Both contexts**: `eventId`, `eventType`, `timestamp`, `resource` (`{ service, name }`) and `params`.
- **`AuthEventContext` adds**: `ipAddress`, `userAgent`, `locale`, `authType`, `additionalUserInfo`, `credential`, `emailType` and `smsType`.
- `additionalUserInfo`: `{ providerId, profile, username, isNewUser, recaptchaScore, email, phoneNumber }`.
  - `recaptchaScore` arrives only when the Firebase project runs reCAPTCHA Enterprise for authentication.
- `credential`: `{ providerId, signInMethod, claims, idToken, accessToken, refreshToken, expirationTime, secret }`, or `null` when the sign-in sent neither claims nor a token.
  - The three tokens are opt-in per trigger, and omega asks for none of them, so a hook never sees one.

## Blocking hook example (before-create)

```javascript
// hooks/auth/before-create.js: only allow Google sign-ups
const ALLOWED_PROVIDERS = ['google.com'];

export default async ({ ctx, omega, user, context }) => {
  const { https } = omega.firebase.functions;
  const provider = context.additionalUserInfo?.providerId;

  if (!ALLOWED_PROVIDERS.includes(provider)) {
    ctx.error(`hook/before-create: Blocked provider '${provider}' for ${user.uid}`);
    throw new https.HttpsError('permission-denied', 'Please sign up with Google.');
  }
};
```

## Example of a finished sign-up (on-signup)

```javascript
// hooks/auth/on-signup.js: delete the accounts of a blocked referral
const BLOCKED_AFFILIATE_CODES = ['AB12CD'];

export default async ({ ctx, omega, user }) => {
  if (!BLOCKED_AFFILIATE_CODES.includes(user.attribution.affiliate.code)) { return; }

  ctx.log(`hook/on-signup: Deleting ${user.uid}, its referral is blocked`);

  // omega then takes the address off the lists and deletes all that is stored for them
  await omega.firebase.admin.auth().deleteUser(user.uid);
};
```
