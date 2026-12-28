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
- `lookUp(work)` in [src/omega/libraries/look-up.js](../../packages/backend/src/omega/libraries/look-up.js) is what each such lookup runs through.
- `accountByEmail(admin, email)` beside it finds the account of an address. It rejects when the lookup fails, and its caller decides.

### An account always has its record

- `ensureUserDoc()` in [src/omega/libraries/user-doc.js](../../packages/backend/src/omega/libraries/user-doc.js) is the one writer of an account's base record, `users/{uid}`. Two places call it, so no single missed call leaves an account without one:
  - `omega_authOnCreate`, once the account exists;
  - `authenticate()`, on the first request of a person whose record is missing. A token this project signed proves that the account is real.
- **A record that is there is left as it is.** A missing one is made in one transaction, and what a document without an `auth.uid` holds already, such as the role `omega manage` gave it, wins over the defaults.
- **A read that fails is tried again**, three times in all, and never taken as "no record".
- The base record says "not agreed" and "not finished". The browser's part comes after it ([the steps of a sign-up](auth-hooks.md#the-steps-of-a-sign-up)).
- **An account more than a day old whose record is missing has lost it.** The new record is finished, so nobody is welcomed twice, and the person is asked for the terms again.
- `metadata.tag` says who wrote it: `auth:on-create`, `auth:first-request`, `account:create` or `admin/users/sync`.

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
  - `search` finds the addresses that start with it, or the account whose whole uid it is.
- **`uid` or `email` reads one account**: `user` is its row of the list, with `record`, the whole stored record.
  - A secret in the record reads `null` and its key stays: `api.privateKey`, and each `token` under `connections`.
  - A sign-in with no record, an anonymous visitor's, has `record: null`. With neither it is a 404, `User not found`.
- When Firebase cannot be read, one account is a [503](#when-the-caller-cannot-be-looked-up). When Firebase Auth alone does not answer, the list stands without it: `auth` is `null` in each row, and one warning is in the log.

## Read/Write Firestore

```javascript
const admin = omega.firebase.admin;

// Read
const doc = await admin.firestore().doc('users/abc123').get();
const data = doc.data();

// Write
await admin.firestore().doc('users/abc123').set({ field: 'value' }, { merge: true });
```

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
