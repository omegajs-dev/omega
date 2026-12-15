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
    created: {
      timestamp: ctx.meta.startTime.timestamp,
      timestampUNIX: ctx.meta.startTime.timestampUNIX,
    },
    updated: {
      timestamp: ctx.meta.startTime.timestamp,
      timestampUNIX: ctx.meta.startTime.timestampUNIX,
    },
  },
};

// On update — preserve created, refresh updated
const updated = _.merge({}, existing, data, {
  metadata: {
    created: existing.metadata.created,
    updated: {
      timestamp: ctx.meta.startTime.timestamp,
      timestampUNIX: ctx.meta.startTime.timestampUNIX,
    },
  },
});

// ❌ WRONG — top-level timestamps
const itemData = {
  created: { ... },
  updated: { ... },
};
```

The stamp is the route's, never the schema's: a schema declares input, and the caller cannot set `metadata`. `ctx.meta.startTime` is the request's one instant, so `created` and `updated` agree; `ctx.metadata({ tag }, document)` re-stamps `updated` and a `tag` on a later write and never touches `created`.

## Response Format

- **Return data in the same structure as Firestore.** Do NOT reshape, rename, or restructure fields (e.g., don't convert `metadata.created.timestamp` to `createdAt`).
- For single document responses: `{ id: docId, ...docData }`
- For collection responses: `[{ id: docId, ...docData }, ...]`
- **Redaction:** Delete sensitive fields entirely from the response object. Do NOT replace them with `'[REDACTED]'`.

```javascript
// ✅ CORRECT — mirror the Firestore doc
const doc = await admin.firestore().doc(`items/${id}`).get();
return ctx.respond({ item: { id: doc.id, ...doc.data() } });

// ❌ WRONG — reshaping into a different structure
return ctx.respond({ item: { id, name: doc.data().name, createdAt: doc.data().metadata.created.timestamp } });

// ✅ CORRECT — redact by deleting
const data = doc.data();
delete data.api?.privateKey;
return ctx.respond({ item: { id: doc.id, ...data } });

// ❌ WRONG — redact by replacing
data.api.privateKey = '[REDACTED]';
```

## User-doc keys the framework owns

- `isWritingFrameworkField()` in `templates/firestore.framework.rules` lists the top-level `users/{uid}` keys only the server writes, and the framework's `match /users/{uid}` denies a client write that touches one.
- A brand protects keys of its own by tightening that block in its own `firestore.rules` (`allow create, update: if !isWritingAny(['xp']);`).
- Why the less obvious keys are on the list:
  - `verifications` is a RESERVED name: nothing writes it, and a client planting one must never look like server truth.
  - `consent`, `trackingConsent` and `attribution` reach the user doc through the signup route ONLY (the client sends them in the payload, the server writes them), so a direct client write could only be a forged consent answer or a rewritten campaign credit, the two records nobody may edit after the fact.
  - `usage` covers `usage.overrides` too (the admin-granted extra credits a counted feature's limit resolves against), and `owns` names the documents a feature's counters mirror onto: a client writing either would grant itself quota or aim another account's counters.
  - `connections` is a CREDENTIAL STORE, not a record: the account page renders whatever sits there as a live connection, and the status route hands `connections.<provider>.<id>.token.refresh_token` straight to the provider, so a client write forges a connection AND plants a token the server then spends.
  - `activity` is the sign-in and security trail (IP, user agent, locale) the before-signin auth event writes; a client writing it would edit its own audit record.
  - The names `User` derives or defines on itself (`authenticated` through `profile`): a stored key named like one makes `User` throw on every request for that account.

## See also

- [routes.md](routes.md) — the route handlers doing these reads/writes
- [usage-rate-limiting.md](usage-rate-limiting.md) — the `usage` helper owns `{doc}.usage.*` fields (never write them manually)
- [cli-firestore-auth.md](cli-firestore-auth.md) — reading/writing Firestore from the terminal
