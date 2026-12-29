# Firestore Conventions

## Path Style

Use `.doc('collectionId/documentId')` instead of `.collection('collectionId').doc('documentId')`.

## No Subcollections

**NEVER use subcollections.** All collections MUST be top-level. Use an `owner` field to associate documents with a user instead of nesting under `/users/{uid}/`.

```javascript
// CORRECT — top-level collection with owner field
await admin.firestore().doc(`items/${id}`).set({ owner: user.auth.uid, ... });

// WRONG — subcollection under users
await admin.firestore().doc(`users/${uid}/items/${id}`).set({ ... });
```

## Batch Collection Reads

**NEVER** dump an entire collection with a bare `.get()`. Always read and process in batches of ~500 using `.limit()` with `.startAfter()` cursor pagination. This applies to routes, cron jobs, standalone scripts — anywhere we query Firestore collections that could have many documents.

```javascript
const BATCH_SIZE = 500;
let lastDoc = null;
let processed = 0;

while (true) {
  let query = db.collection('items').limit(BATCH_SIZE);

  if (lastDoc) {
    query = query.startAfter(lastDoc);
  }

  const snapshot = await query.get();

  if (snapshot.empty) {
    break;
  }

  for (const doc of snapshot.docs) {
    processed++;
    // process doc...
  }

  lastDoc = snapshot.docs[snapshot.docs.length - 1];
}
```

If you need a `.where()` filter, apply it before `.limit()`:

```javascript
let query = db.collection('items')
  .where('status', '==', 'active')
  .limit(BATCH_SIZE);
```

## Document Metadata

All Firestore documents must nest `created` and `updated` timestamps under a `metadata` parent field — never as top-level fields:

```javascript
// ✅ CORRECT — timestamps under metadata
const itemData = {
  id: data.id,
  owner: user.uid,
  metadata: {
    created: ctx.meta.startTime,
    updated: ctx.meta.startTime,
  },
};

// On update: write only the edited fields and a fresh `updated`. `{ merge: true }` keeps
// `created` and every field not named here, and replaces a list whole
await admin.firestore().doc(`items/${data.id}`).set({
  name: data.name,
  tags: data.tags,
  metadata: {
    updated: ctx.meta.startTime,
  },
}, { merge: true });

// ❌ WRONG — top-level timestamps
const itemData = {
  created: { ... },
  updated: { ... },
};
```

The stamp is the route's, never the schema's: a schema declares input, and the caller cannot set `metadata`. `ctx.meta.startTime` is the request's one instant, a `{ timestamp, timestampUNIX }` pair naming one whole second, passed whole, so `created` and `updated` agree; `ctx.metadata({ tag }, document)` re-stamps `updated` and a `tag` on a later write and never touches `created`.

## Response Format

- **Return data in the same structure as Firestore.** Do NOT reshape, rename, or restructure fields (e.g., don't convert `metadata.created.timestamp` to `createdAt`).
- For single document responses: `{ ...docData, id: docId }`
- For collection responses: `[{ ...docData, id: docId }, ...]`
- The `id` comes last, so the document's own id wins over a stored field named `id`.
- **Redaction:** Delete sensitive fields entirely from the response object. Do NOT replace them with `'[REDACTED]'`.
  - An account's record is the exception: `withoutSecrets()` answers `null` for each secret the account's schema names and keeps its key ([which ones](../client/modules.md#the-saved-copy)).

```javascript
// ✅ CORRECT: mirror the Firestore doc
const doc = await admin.firestore().doc(`items/${id}`).get();
return ctx.respond({ item: { ...doc.data(), id: doc.id } });

// ❌ WRONG: reshaping into a different structure
return ctx.respond({ item: { id, name: doc.data().name, createdAt: doc.data().metadata.created.timestamp } });

// ✅ CORRECT: redact by deleting
const data = doc.data();
delete data.accessCode;
return ctx.respond({ item: { ...data, id: doc.id } });

// ❌ WRONG: redact by replacing
data.accessCode = '[REDACTED]';
```

## The raw database routes

- Four routes reach any document, a brand's own included. They are an admin's alone, by the admin key or an account with `roles.admin`.

| Route | What it does |
|---|---|
| `GET /omega/admin/firestore` | Reads the document at `path`. It answers the document itself, and `{}` when none is there |
| `POST /omega/admin/firestore/query` | Runs the queries it is given and answers `[{ path, data }]` |
| `POST /omega/admin/firestore` | Creates the document at `path`, or changes it. `merge: false` writes over it whole |
| `DELETE /omega/admin/firestore` | Deletes the document at `path`: `{ success: true, deleted: '<path>' }`, or a 404 |

- **A write dates the document**: it sets `updated` and `tag` under `metadata`, and keeps whatever else was sent there. A `metadata` that is no object is a field of the brand's own: it is saved as sent, with no date.
- **It checks nothing of what it writes.** A person's plan, its end and their roles go through [`PUT /omega/admin/users`](common-operations.md#change-an-account), which does.
- A delete of a path that names no document, such as `feedback`, is a 400.
- **An account is never deleted here.** `users/<uid>` is a 400 that names `DELETE /omega/user`, which ends the sign-in too.
- Deleting a document leaves its subcollections.
- An order deleted here lets that person take a second free trial, since omega knows a first trial by its order.
- **A read answers every field, secrets included.** One account without its secrets: [`GET /omega/admin/users`](common-operations.md#read-an-account-or-list-them).
- Which records have routes of their own: [routes.md](routes.md#the-records-omega-keeps-and-their-routes).

## User-doc keys the framework owns

- `isWritingFrameworkField()` in `templates/firestore.framework.rules` lists the top-level `users/{uid}` keys only the server writes, and the framework's `match /users/{uid}` denies a client write that touches one.
- **An admin's browser writes none of them either.** An admin changes a plan or a role with [`PUT /omega/admin/users`](common-operations.md#change-an-account), and another field with [`POST /omega/admin/firestore`](#the-raw-database-routes). The log then holds each change.
- An admin's browser deletes nothing at or below `users/<uid>`: a person's record would go and their sign-in stay. `DELETE /omega/user` ends both.
- A brand protects keys of its own by tightening that block in its own `firestore.rules` (`allow create, update: if !isWritingAny(['xp']);`).
- Why the less obvious keys are on the list:
  - `verifications` is a RESERVED name: nothing writes it, and a client planting one must never look like server truth.
  - `consent`, `trackingConsent` and `attribution` reach the user doc through `POST /omega/user/activity` ONLY (the client sends them in the payload, the server writes them), so a direct client write could only be a forged consent answer or a rewritten campaign credit, the two records nobody may edit after the fact.
  - `usage` covers `usage.overrides` too (the admin-granted extra credits a counted feature's limit resolves against), and `owns` names the documents a feature's counters mirror onto: a client writing either would grant itself quota or aim another account's counters.
  - `connections` is a CREDENTIAL STORE, not a record: the account page renders whatever sits there as a live connection, and `GET /user/connections` hands `connections.<provider>.<id>.token.refresh_token` straight to the provider, so a client write forges a connection AND plants a token the server then spends.
  - `activity` is where and on what the person was last seen (IP, user agent, locale), written by the same route; a client writing it would edit its own audit record.
  - The names `User` derives or defines on itself (`authenticated` through `profile`, `agreed` among them): a stored key named like one makes `User` throw on every request for that account.

## See also

- [routes.md](routes.md) — the route handlers doing these reads/writes
- [usage-rate-limiting.md](usage-rate-limiting.md) — the `usage` helper owns `{doc}.usage.*` fields (never write them manually)
- [cli-firestore-auth.md](cli-firestore-auth.md) — reading/writing Firestore from the terminal
