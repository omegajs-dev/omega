# Firestore Conventions

## Path Style

Use `.doc('collectionId/documentId')` instead of `.collection('collectionId').doc('documentId')`.

## No Subcollections

**NEVER use subcollections.** All collections MUST be top-level. Use an [`owner` field](#the-fields-every-document-shares) to associate documents with a user instead of nesting under `/users/{uid}/`.

```javascript
// CORRECT — top-level collection with owner field
await admin.firestore().doc(`items/${id}`).set({ owner: user.auth.uid, ... });

// WRONG — subcollection under users
await admin.firestore().doc(`users/${uid}/items/${id}`).set({ ... });
```

## The fields every document shares

- **A document names its person as `owner`**: the person's id, or `null` for nobody. The rules' `isOwner()` asks for that field alone, and so does [the search for a person's own documents](personal-data.md), which their copy and the deletion of their account follow.
- **One list holds the shared fields**: each one's name, what it holds and the wrong names it is known by. They stand there alone, and no guide repeats them.
  - In omega it is [`packages/config/src/records.json`](../../packages/config/src/records.json), which code reads through `@omega.js/config/records`.
  - In a brand it is `node_modules/@omega.js/backend/dist/vendor/config/records.json`.
- **A document that stands under a person's id needs its `owner` too**, such as `users/{uid}`: a search by `owner` does not look at the name a document stands under.
- **A second person has a field of their own, never `owner`.** `seller` holds one id, and `members` a list of ids and nothing else. No search finds a person in `members: { bob: 'editor' }`.
- A document below another one needs no `owner`, since it goes with the one above it. The id of somebody else in it is a fault.

| What holds you to the list | When | What it judges |
|---|---|---|
| [The plugin's fields hook](../../agent-plugins/claude/README.md#the-fields-hook) | At an agent's write | The names a file stores, asks for or compares |
| [`omega test`](test-framework.md#the-check-of-the-documents) | After the last suite | The documents the suites left in the emulator |

- **Some names are wrong only with an id in them**:
  - `accountId` with a person's id is called `owner`. With an account of a payment service in it, it is right.
  - `docId` with the document's own id is called `id`. With the id of another document in it, it is right. The hook cannot know a document's own id, so `omega test` alone says this one.

### A collection that belongs to nobody

- It goes into the config, with the reason. Its documents need no `owner` then:

```json5
targets: {
  backend: {
    type: 'backend',
    records: {
      'newsletter-sources': { owner: false, reason: 'The feeds the brand reads' },
    },
  },
},
```

- **omega's own exceptions are the default**, `collections` in the same list. A brand's entry wins over its company's, and a company's over omega's, key by key. So `owner: true` takes one of omega's back.
- An entry with no `reason` fails the config, and so does a key nobody knows. The line names the collection.
- **An entry can say more than `owner: false`**: `keep` and `remove` say what a deleted account leaves, and `download` what stands in no copy ([an exception](personal-data.md#an-exception)).
- omega's list has four keys of its own, which a brand's entry does not take:

| Key | What it says |
|---|---|
| `ids` | Fields that may hold a person's id beside `owner`, `seller` and `members`. A payment service sends our own id back in its answer, say |
| `scan` | The id may stand deep in those fields, so a deletion reads the whole collection |
| `nobody` | The text that takes the place of a deleted person's id, where `null` would mean everybody |
| `files` | Each document has files in the project's storage, which go with it |

### A field for the list

- **A new field is one entry under `fields`, and no other file changes.** The hook and `omega test` hold to it at once, and a brand gets it with its next update of omega.

| Key | What it says |
|---|---|
| `holds` | What the field holds, in one sentence. The hook's refusal prints it |
| `person` | `one` for a field with one person's id, `list` for a list of them. Any other field has none |
| `insteadOf` | Names that are wrong whatever they hold |
| `insteadOfId` | Names that are wrong with an id in them alone: a person's, or for `id` the document's own |

- A dot in a name is a nested field, such as `metadata.created`. A wrong name is looked for on the first level of a document.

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
- A write answers `{ path, metadata }`, `metadata` as it was just dated.
- **To write over a document and lose nothing newer**, send `before` with `merge: false`: the document as you read it, whole. When the stored one is another by now, or gone, the write is a 409 and nothing changes: `The document was changed meanwhile: read it again, then save once more`.
  - Without `before` nothing is compared. After a write the next `before` is what you sent, with the `metadata` of the answer.
  - The admin's database page saves this way, so a field deleted there is gone. On a 409 it keeps the typed text and offers "Load it again".
  - The record of a person who is using the site changes often, so a save of it is refused more easily. A plan and a role are changed on the users page.
  - A save sends the document twice. So on a server of the brand's own (`projectType: 'custom'`) the 100 KB limit of a body is reached at half that size.
- **It checks nothing of what it writes.** A person's plan, its end and their roles go through [`PUT /omega/admin/users`](common-operations.md#change-an-account), which does.
- A delete of a path that names no document, such as `feedback`, is a 400.
- **An account is never deleted here.** `users/<uid>` is a 400 that names `DELETE /omega/user`, which ends the sign-in too.
- Deleting a document leaves its subcollections.
- An order deleted here lets that person take a second free trial, since omega knows a first trial by its order.
- **A read answers every field, secrets included.** One account without its secrets: [`GET /omega/admin/users`](common-operations.md#read-an-account-or-list-them).
- Which records have routes of their own: [routes.md](routes.md#the-records-omega-keeps-and-their-routes).

### A time, a place and a link as JSON

- JSON has no word for five kinds of value. The two reads answer each the way Google's own library writes it in a page, and the write makes that kind of it again:

| Kind | As JSON |
|---|---|
| A time | `{ "type": "firestore/timestamp/1.0", "seconds": 1767225600, "nanoseconds": 0 }` |
| A place | `{ "type": "firestore/geoPoint/1.0", "latitude": 52.5, "longitude": 13.4 }` |
| A link to a document | `{ "type": "firestore/documentReference/1.0", "referencePath": "teams/red" }` |
| Bytes | `{ "type": "firestore/bytes/1.0", "bytes": "<base64>" }` |
| A list of numbers for a search | `{ "type": "firestore/vectorValue/1.0", "vectorValues": [0.1, 0.2] }` |

- So a document that is read and written back keeps every kind, whoever does it: the admin's page, an assistant, a program.
- One of these names with values that do not fit it, or with a field too many, is a 400 that names the field: `Unreadable <type> at <the field's path>`. Any other `type` is a field like the rest.
- A number JSON has no word for (`NaN`) reads as `null`, and a write back stores `null`.

## A list in a list

- **Firestore refuses a list that holds a list, and its emulator takes one.** So a test of a table you store yourself is green on the emulator, and the write fails live. Store it as JSON text, or each row as an object.
- `data`, the parts and the result of a [background job](background-jobs.md#what-data-a-part-and-a-result-may-be) are kept as JSON text, so a table is safe there.

## User-doc keys the framework owns

- `isWritingFrameworkField()` in `templates/firestore.framework.rules` lists the top-level `users/{uid}` keys only the server writes, and the framework's `match /users/{uid}` denies a client write that touches one.
- **An admin's browser writes none of them either.** An admin changes a plan or a role with [`PUT /omega/admin/users`](common-operations.md#change-an-account), and another field with [`POST /omega/admin/firestore`](#the-raw-database-routes). The log then holds each change.
- An admin's browser deletes nothing at or below `users/<uid>`: a person's record would go and their sign-in stay. `DELETE /omega/user` ends both.
- A brand protects keys of its own by tightening that block in its own `firestore.rules` (`allow create, update: if !isWritingAny(['xp']);`).
- Why the less obvious keys are on the list:
  - `owner` is [how a person's documents are found](#the-fields-every-document-shares), their own record too. A page that could write it could put the record under somebody else's name.
  - `auth` holds the mark of [an account that is turned off](common-operations.md#an-account-that-is-turned-off), `auth.disabled`, beside the person's id and address.
  - `deletion` says that [the account waits to be deleted](personal-data.md#the-wait). A page that could write it could end the wait early, or an account nobody asked to delete.
  - `verifications` is a RESERVED name: nothing writes it, and a client planting one must never look like server truth.
  - `consent`, `trackingConsent` and `attribution` reach the user doc through `POST /omega/user/activity` ONLY (the client sends them in the payload, the server writes them), so a direct client write could only be a forged consent answer or a rewritten campaign credit, the two records nobody may edit after the fact.
  - `usage` covers `usage.overrides` too (the admin-granted extra credits a counted feature's limit resolves against), and `owns` names the documents a feature's counters mirror onto: a client writing either would grant itself quota or aim another account's counters.
  - `connections` is a CREDENTIAL STORE, not a record: the account page renders whatever sits there as a live connection, and `GET /user/connections` hands `connections.<provider>.<id>.token.refresh_token` straight to the provider, so a client write forges a connection AND plants a token the server then spends.
  - `activity` is where and on what the person was last seen (IP, user agent, locale), written by the same route; a client writing it would edit its own audit record.
  - The names `User` derives or defines on itself (`authenticated` through `profile`, `charged` and `agreed` among them): a stored key named like one makes `User` throw on every request for that account.

## See also

- [routes.md](routes.md) — the route handlers doing these reads/writes
- [usage-rate-limiting.md](usage-rate-limiting.md) — the `usage` helper owns `{doc}.usage.*` fields (never write them manually)
- [cli-firestore-auth.md](cli-firestore-auth.md) — reading/writing Firestore from the terminal
