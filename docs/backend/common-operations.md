# Common Operations

Inside-the-handler patterns for the most frequent operations. See [docs/backend/routes.md](routes.md) for the route file structure itself.

## Authenticate User

The pipeline authenticates before the route runs, so the route reads the caller off its argument (`ctx.user` is the same `User`):

```javascript
export default async ({ ctx, user }) => {
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }
};
```

`ctx.authenticate()` resolves the caller into `ctx.user` for code that runs outside the pipeline, and settles once per request.

### When the caller cannot be looked up

- **A failed lookup is never taken for "nobody".** The backend asks the database who calls, and Google whether a token is good. When either fails, the request ends with a 503. The route has not run, and nothing is counted.
- The caller reads "Something went wrong on our side. Try again in a moment.", and `omega.request()` treats it as every 5xx. The first error stays in the log and goes to the error reports once, as the `cause`.
- `ctx.authenticate()` rejects with that error, for code outside the pipeline.
- **A key or a token that is not good makes a visitor**, and nothing is reported:
  - a key of nobody, and any key that is no text;
  - a token that is expired, forged, from another project, or of an account that is gone;
  - a custom token, and one whose claims cannot be read.
- One of an account that is turned off makes no visitor: it is [a 401](#an-account-that-is-turned-off).
- `lookUp(work)` in [src/omega/libraries/look-up.js](../../packages/backend/src/omega/libraries/look-up.js) is what each such lookup runs through.
- `accountByEmail(admin, email)` beside it finds the account of an address. It rejects when the lookup fails, and its caller decides.

### An account that is turned off

- **Its API key and its sign-in are a 401 on every route, a public one too**, from the moment [an admin turns it off](#change-an-account): `This account has been disabled. Please contact support.` The route does not run, and nothing is counted. Turned on again, the same key works.
- `auth.disabled` in the account's record says so. The backend reads that record for each caller anyway, so the check costs no read of its own.
- On that 401 a page asks Google whether the session still lives, and signs the person out ([the session probe](../client/index.md#the-session-probe-omegaauthprobesession)).
- **Whatever else lets somebody in by a key or by a record gives the same refusal**:
  - an assistant sees no tools, and gets no key for a sign-in ([mcp.md](mcp.md#roles));
  - a connect that is under way stores nothing ([connections.md](connections.md#whose-record-a-connection-is-stored-on));
  - a background job that waits does not run ([background-jobs.md](background-jobs.md#how-a-job-ends)).
- **The site's admin key is never refused**, so an admin can still mend or delete such an account. A key of the account beside it names the account.
- In the database rules the account [has no role](index.md#firestore-rules-compiled-not-managed), an admin's neither. Its own records follow the sign-in token there, which ends within an hour.
- `disabledAccountError(record)` in [src/omega/libraries/user-doc.js](../../packages/backend/src/omega/libraries/user-doc.js) is the one check, and `ACCOUNT_DISABLED` of `@omega.js/account` the one home of the sentence.
- **On the emulator a sign-in of such an account is a visitor**, since Firebase itself refuses its token there. Its key is a 401 there as it is live.
- **An account with a running plan cannot be turned off**, since its person could then neither sign in nor cancel ([when an account may end](personal-data.md#when-an-account-may-end)). End the plan first, with "Cancel plan" on the users page.
  - A checkout that was open before can still be paid. That payment is stored and [reported](payment-system.md#a-payment-for-an-account-that-is-turned-off).

### An account always has its record

- `ensureUserDoc()` in [src/omega/libraries/user-doc.js](../../packages/backend/src/omega/libraries/user-doc.js) is the one writer of an account's base record, `users/{uid}`. Three places call it for a person whose record may be missing, so no single missed call leaves an account without one:
  - `omega_authOnCreate`, once the account exists;
  - `authenticate()`, on the first request of a person whose record is missing. A token this project signed proves that the account is real;
  - `POST /user/connections`, before it [stores a connection](connections.md#whose-record-a-connection-is-stored-on).
- **A record that is there is left as it is.** A missing one is made in one transaction, and what a document without an `auth.uid` holds already, such as the role `omega manage` gave it, wins over the defaults.
- **A read that fails is tried again**, three times in all, and never taken as "no record".
- The base record says "not agreed" and "not finished". The browser's part comes after it ([the steps of a sign-up](auth-hooks.md#the-steps-of-a-sign-up)).
- **An account more than a day old whose record is missing has lost it.** The new record is finished, so nobody is welcomed twice, and the person is asked for the terms again.
- The new record names its person as [`owner`](firestore.md#the-fields-every-document-shares), and says whether Firebase Auth has the account turned off.
- `metadata.tag` says who wrote it: `auth:on-create`, `auth:first-request`, `account:create`, `admin/users/sync` or `user/connections`.
- An account that is deleted while its record is being written leaves none: [the deletion](personal-data.md#how-the-deletion-runs) starts again and takes it.

Two kinds of callers get no record:

- **An anonymous visitor.** A route that needs an account refuses one.
- **A uid with no account in Firebase Auth.** The other direction is refused too: [a payment never creates a user doc](payment-system.md#a-payment-never-creates-a-user-doc).

## Make an account from code

- Firebase does not say who made an account, so the code that makes one says what it is for:

```javascript
const { uid } = await omega.createAccount({ kind: 'person', email: 'ann@example.com', password });
```

| `kind` | Its record says | For |
|---|---|---|
| `'person'` | Not agreed and not finished. The person agrees at their first visit and gets the welcome mail then | An account made for somebody |
| `'service'` | Agreed, with the source `service`, and finished. No mail, no referral, no mailing list | An account only programs use |

- `kind` has no default. A call without it is refused and makes no account.
- The other fields are Firebase's own: `email`, `password`, `uid`, `displayName`, `emailVerified`. The answer is `{ uid, doc }`, `doc` the account's record.
- Over HTTP it is `POST /omega/admin/users`, for the admin key or an admin alone. It answers `{ uid }`, and 409 for an address that has an account.
- An account made around it, with `admin.auth().createUser()`, counts as a person who has not agreed.

## Read an account, or list them

- `GET /omega/admin/users` answers an admin alone, in development too.
- **The list** is the newest first, 20 at a time unless `limit` says another number, in [the shape every list has](routes.md#the-shape-of-a-records-routes).
  - Each row joins the record with what Firebase Auth alone knows: the providers, whether the sign-in is disabled, whether the address is confirmed, and the last sign-in.
  - `charged` in a row says whether a payment service will still take money for the plan, by the record.
  - `search` finds the addresses that start with it, or the account whose whole uid it is.
- **`uid` or `email` reads one account**: `user` is its row of the list, with `record`, the whole stored record.
  - A secret in the record reads `null` and its key stays: `api.privateKey`, and each `token` under `connections`.
  - A sign-in with no record, an anonymous visitor's, has `record: null`. With neither it is a 404, `User not found`.
- When Firebase cannot be read, one account is a [503](#when-the-caller-cannot-be-looked-up). When Firebase Auth alone does not answer, the list stands without it: `auth` is `null` in each row, and one warning is in the log.

## Change an account

- `PUT /omega/admin/users` changes one account: its `uid`, and at least one of these. What is not sent stays as it is.

| Field | What it takes | What changes |
|---|---|---|
| `disabled` | `true` or `false` | The account, off or on. `true` ends the sign-in at Firebase Auth, the open sessions and [the API key](#an-account-that-is-turned-off), and `false` gives the sign-in and the key back |
| `plan` | The id of a plan the brand sells by subscription, or `basic` | The plan. It counts at once, whatever ended the one before |
| `expires` | A date with its time and offset, such as `2027-01-31T23:59:59Z` | The end date of the plan |
| `roles` | Each role that changes, `true` or `false`: `{ blogger: true }`. The roles are `admin`, `betaTester`, `developer` and `blogger` | Those roles alone |

- An admin alone may call it, by the admin key or an account with `roles.admin`, in development too.
- **Everything is checked before anything is written.** One fault is a 400 that names it, and nothing changes.
- The answer is the account, as [a read of one](#read-an-account-or-list-them) gives it, its secrets `null`.
- `disabled` needs a sign-in, the other three a record. An account without it is a 404, `User not found`.
  - An anonymous visitor has a sign-in and no record, so `disabled` switches the sign-in alone.
- Nobody disables their own account, or takes the admin role from it.
- **The record is written first, then the sign-in.** A record that cannot be written leaves the sign-in as it was.
  - A sign-in that then cannot be switched is a 500, and the record stays changed: the key is refused already. Send the same call again: it does no harm.
- Each of the two is one line in the log, under the id of the changed account. Turning one off is both: `Changed by <uid>: auth.disabled false to true` for the record, then `Changed by <uid>: disabled false to true` for the sign-in.
  - The admin key has no uid, so its line reads `Changed by the admin key`.
  - A plan that had ended and is given back names its status too: `status cancelled to active`.
- **While a payment service still charges the account, `disabled: true` and `plan: 'basic'` are refused**: a 400 with the code `plan-running` that names the service and the plan's number there. So neither leaves somebody paying for what they no longer have. An admin reads the same words for an account of their own.
  - End the plan first: "Cancel plan" on the users page, or [`POST /omega/payments/cancel`](payment-system.md#post-paymentscancel) with the `uid`. The change works right after it.
  - A service that does not answer is a 503, and nothing changes.
- **Any other plan moves no money.** A person who pays goes on paying for the plan they bought, and the payment service's next event sets it back.
- **A plan given over one that nobody charges any more, ended or cancelled with time left, drops the old one's number at the payment service and its pending cancellation.** Else the account would count as charged for good, or the given plan would end on the old one's last day.
  - The order keeps that number, and the person still counts as one who has paid. A late event of the old plan [changes its order alone](payment-system.md#a-late-word-about-a-plan-that-is-over).
  - `omega manage` does the same as it gives the brand's admins their plan.
  - The account page shows none of "Change plan", "Manage billing", "Cancel subscription" and "Undo cancellation" for a plan given by hand, since no payment service holds it.
- **The end date ends nothing by itself.** A plan counts by its status, so take a given plan back with `plan: 'basic'`.
- The users page of the admin pages and the tool [`update_user`](mcp.md) change an account through it. On the page, an end date that is emptied changes nothing.
- A role of a brand's own, and every other field, goes through [`POST /omega/admin/firestore`](firestore.md#the-raw-database-routes).

## Delete an account

- `DELETE /omega/user` acts on the caller's own account, or for an admin on the one whose `uid` it gets, an anonymous visitor's sign-in too. A uid nobody has is a 404.
- **A person's own account waits 14 days first**: the answer holds `waiting: true`, and `DELETE /omega/user/deletion` keeps the account ([the wait](personal-data.md#the-wait)). **To end one at once**, ask as an admin with its `uid`.
- **An account that somebody can still be charged for is a 400**, with the code `plan-running` or `checkout-open` and what to do ([the checks](personal-data.md#when-an-account-may-end)).
- It is the one way: `npx omega auth:delete` and omega's own pages send this request, and Google's own delete is off.
- Everything stored for the person goes with it, in a brand's own collections too. What stays, how it runs and how to start it again: [personal-data.md](personal-data.md#the-deletion).

## Read/Write Firestore

```javascript
const admin = omega.firebase.admin;

// Read
const doc = await admin.firestore().doc('users/abc123').get();
const data = doc.data();

// Make a document of a person's
await admin.firestore().doc('essays/essay-1').set({ owner: 'abc123', title: 'Bees' });

// Change a document that is there
await admin.firestore().doc('users/abc123').update({ field: 'value' });
```

- `update()` fails on a document that is gone. `set()` with `merge: true` would bring one of a deleted account back, [with no `owner`](personal-data.md#how-a-collection-of-yours-joins-in).

## Handle Errors

```javascript
// Send an error response (a 5xx is captured to Sentry, a 4xx never is)
return ctx.respond(new Error('Something went wrong'), { code: 500 });

// Or throw: report() decorates, logs and captures without sending, and the
// pipeline answers a thrown error with its own code
throw ctx.report('Bad request', { code: 400 });
```

## Send Response

```javascript
// Success
ctx.respond({ success: true, data: result });

// With custom status
ctx.respond({ created: true }, { code: 201 });

// Redirect
ctx.respond('https://example.com', { code: 302 });
```
