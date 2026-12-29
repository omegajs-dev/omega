# A person's data

- **omega finds a person's data by itself.** It is every document whose [`owner`](firestore.md#the-fields-every-document-shares) is the person, in every collection of the project, omega's own and the brand's alike. No list names the collections, so none can be forgotten.
- Two things follow that one search: the copy a person asks for, and the deletion of their account.
- A brand writes a setting only for [an exception](#an-exception).
- Which file does what: [key-files.md](key-files.md).

## What a person can get, and what goes

### The copy

- **A person asks for it on the account page, under "Request your data".** It is ready after 14 days, and the page offers it for 30 days: one button, one JSON file, `my-data-<YYYY-MM-DD>.json`.
- One request can wait at a time, and a new one can be made 30 days after the last. One that still waits can be withdrawn.
- omega mails the person when a copy is asked for, withdrawn or fetched. It sends no mail when the copy is ready: the first mail and the page say to come back.
- The copy holds the data as it was when it was made, not as it is at the click.

| In the file | What it is |
|---|---|
| `exportedAt`, `authRecord` | When the copy was made, and what Firebase holds of the sign-in |
| `users`, `essays` and every other collection | A list of the documents that belong to the person, each with its `id`. `users` is a list too, with their one record |
| `chats/a/messages` | What lies below a document, under its whole path |
| `sessions` | The devices with an open session. A Firestore collection of the brand's with that name adds its documents to the same list |

- Not in it:
  - a secret: the API key and the tokens of a connected service read `null`;
  - a document of somebody else that names the person, since it holds the other one's data;
  - `usage`, the counters that are emptied each night, and a collection of the brand's with `download: false`;
  - files. The copy holds documents.

### The deletion

- A person deletes their account on the account page or on `/agree`. An admin does it with `DELETE /omega/user` and a `uid`. An account with a paid plan [cancels it first](payment-system.md#subscription-statuses).
- **The sign-in goes at once, and the rest right after it.** For most accounts that takes seconds. About 65 minutes later omega [looks a second time](#its-two-looks). The mail, the account page and the privacy page say "up to two hours".

| What | What becomes of it |
|---|---|
| Every document that belongs to the person, with all that lies below it | It goes |
| Their files under `owner/<uid>/` in the project's storage, the files of their background jobs, their open sessions | They go |
| The records of their payments: `payments-orders`, `payments-intents`, `payments-webhooks`, `payments-disputes` | They stay for the brand's books, with the amount, the dates and the payment service's number. The account, the address, the name and the person's own words are taken out |
| A document of somebody else that names the person | It stays, without their id |
| The list of whoever brought the person | Their entry stays with its date, so the count does too. The id goes |
| The logs of [the mailing list prune](marketing-campaigns.md#contact-pruning) | Their address goes |

- **The confirmation mail follows the brand's own rules**: its line on payments stands only while a payment collection is kept, and its line on what somebody else needs only while another one is. The account page and the privacy page name both, whatever the config says.
- **What a deletion does not reach**:
  - a backup made before, and what a service outside the project holds;
  - a brand's own trees in the Realtime Database. Its [`on-delete` hook](auth-hooks.md) removes those;
  - an id in a free text or a map of a brand's own. The search looks in `owner`, `seller` and `members`;
  - a mail that went to several people at once, or that a brand sent to a bare address. Its record in `emails` belongs to nobody, so it stays;
  - a payment that comes in for the account afterwards and names no order. [Its record keeps the account's id](payment-system.md#a-payment-never-creates-a-user-doc) and an alarm goes out, since money came in and a person has to look at it.
- **A [custom-server backend](index.md#custom-server-mode--projecttype-custom-584) deletes the sign-in alone, and makes no copy.** It has no triggers and no schedules.

## How a collection of yours joins in

- **Give each document its person's id as `owner`.** Then the copy holds it and the deletion takes it, with no setting.
- A document that stands under the person's id, such as `profiles/<uid>`, needs its `owner` too: the search does not look at the name a document stands under.
- A second person stands in `seller`, one id, or in `members`, a list of ids. When their account goes, `seller` is `null` and `members` is shorter by one. The document stays its owner's.
- Keep a file of a person's under `owner/<uid>/` in the project's storage. That folder goes with the account.
- **Change a person's document with `update()`.** It fails once the document is gone. `set()` with `merge: true` makes a new one there out of the fields it got. With no `owner` among them no search finds it.
- To end something at a service outside, write a [`hooks/auth/on-delete.js`](auth-hooks.md). It runs before the documents go, so it can read them.
- `omega test` names each document with no `owner`, and each id that no search would find ([the check](test-framework.md#the-check-of-the-documents)).

### An exception

```json5
targets: {
  backend: {
    type: 'backend',
    records: {
      orders: { keep: true, remove: ['address'], reason: 'The seller still needs the order' },
      'spam-scores': { download: false, reason: 'It would show how spam is found' },
    },
  },
},
```

| Key | What it does |
|---|---|
| `keep: true` | The deletion leaves the document and makes its `owner` `null` |
| `remove` | Beside `keep: true` alone: the fields that go from a kept document. A dot leads into a nested one, `request.ip` |
| `download: false` | No copy holds the collection |
| `reason` | One sentence that says why. An entry without one fails the config |

- `owner: false` stands in the same place, for [a collection that belongs to nobody](firestore.md#a-collection-that-belongs-to-nobody).
- **omega's own exceptions are the defaults of the same setting**, `collections` in [`records.json`](../../packages/config/src/records.json): the four payment collections are kept, and `usage` is in no copy. A brand's entry wins over its company's, and a company's over omega's, key by key.
  - `'payments-orders': { keep: false, reason: '...' }` lets the orders go with the account.
  - A `remove` of your own takes the place of omega's whole list for that collection. Repeat the fields that still have to go.
- **A kept document keeps its name and everything below it.** So a collection whose documents stand under a person's id does not belong among the kept ones.
- `omega test` fails on a kept collection where the owner's id stands in a field that `remove` does not name.

## How the deletion runs

1. `DELETE /omega/user` ends the sessions, stores a job, `users-deletions/<uid>`, and deletes the sign-in. Then it mails the person. Somebody who asks twice is told twice that it is done, and gets one mail.
2. `omega_authOnDelete` runs when Google tells of the deleted account, one deleted in Google's own console too. It says the goodbye while everything can still be read: the mailing lists, the referrer's list, the prune's logs, the conversion, the brand's `on-delete` hook. Then it starts the job.
3. `omega_usersDeletionOnWrite` runs the job, for up to 540 seconds. It asks Firebase first whether the account is gone. An account that still exists loses nothing: the job removes itself, with a warning.
4. It goes through the collections one after another, 50 documents at a time. First come the person's own documents, `users` before all others: with the record gone no request counts as signed in. Then the documents that name the person, the files and the sessions.

- An account with no record, such as an anonymous visitor's, gets no goodbye. What it owns goes all the same.
- A record that lacks its `owner` gets it as the deletion begins. An error in the log names it, and the command that gives it to all others: `npx omega manage --migration=users --execute`.
- An account made again under the same id later gets a deletion of its own.
- **`onDelete: The deletion of <uid> could not be stored` in the log of `omega_authOnDelete` means that Firestore did not take the job.** The function tries once more after the goodbye.
  - With `onDelete: Completed for <uid>` after it the second try worked, and there is nothing to do.
  - Without that line the function ended in this error. For an account deleted with `DELETE /omega/user` the job stands from before, and the sweep starts it.
  - For one deleted in Google's own console there is no job, so what the person owns stays. By hand: call `DELETE /omega/user` with their `uid` as an admin. It stores the job, and the sweep starts it about half an hour later.
  - An account with no record, such as an anonymous visitor's, gets a 404 there: take out by hand what it owns.
- **It costs little**: about six reads for each collection of the project, and a few for each document of the person. Each look also reads every waiting mail and every campaign once, since an id may stand deep in them.

### Its two looks

- **A second look comes about 65 minutes after the first one, when no sign-in of the person works any more.** The database rules let a sign-in through until it ends, an hour after it was made. So a page that was still open can store something behind the first look.
- The second look takes that, and what a background job of the brand's wrote meanwhile. The job stands as `waiting` until then, and that is normal. When the second look has left nothing, the job removes itself.
- Each look first gives the person's record its `owner` when one is there. So a record that an open page made again goes too.

| The job's `status` | What it means |
|---|---|
| `processing` | A function is at work on it. After half an hour without a sign the sweep starts it again |
| `pending` | It starts at once |
| `waiting` | The first look is done, and the sweep starts the second one |
| `failed` | Something is left, named in `error`. The sweep starts it again |

- The sweep runs every 10 minutes. **It is also what starts the job when Google never tells of the deleted account**, about half an hour later. The job then says the goodbye itself.
- **A collection that fails stops no other.** Each run asks everything anew, so it does what is left. After five tries the job is given up, with one loud line in the log and `deadLetter: true`.
- A job that came in more than 7 days ago is not started by itself.

### Start one again by hand

- Set its `status` to `pending`, with `POST /omega/admin/firestore`:

```json
{ "path": "users-deletions/<uid>", "document": { "status": "pending" } }
```

- One that was given up and fails again is not tried again by itself.
- A job that came in more than 7 days ago gets its second look by hand too: set it to `pending` once more when it stands as `waiting`.
- The job holds nothing of the person but the id.

### What the log says

- `npx omega logs:read --fn omega_usersDeletionOnWrite` shows the runs, and `--search <uid>` one person's.

| The line | What it means |
|---|---|
| `Deletion of <uid>: users 1, emails 14, essays 12 are gone. payments-orders 2 are kept without the person` | What one look did, omega's collections and the brand's in one list |
| `Deletion of <uid> is not finished, still there: essays (<error>), files (<error>)` | What failed, and why. The next try does it |
| `Deletion of <uid> stopped: the account still exists` | Nothing was deleted |

- A payment service's word that comes later is stored without the person ([the refusal `account-deleted`](payment-system.md#a-payment-for-a-deleted-account)).

## How the copy is made, kept and handed out

| The request's `status` | What it means |
|---|---|
| `pending` | It waits its 14 days, or its copy is being made |
| `completed` | The file is there. `file` holds its `path` and `size`, and `metadata.completed` the moment it was ready |
| `expired` | The 30 days after that moment are over, and the file is deleted |

### Making it

- **The nightly job, at midnight UTC, starts a [background job](background-jobs.md) for each request that has waited 14 days**: omega's own `data-copy`. The request stays `pending` until the file is whole.
- It reads 50 documents at a time and writes them before it reads the next, straight into the file. So the memory it needs does not grow with the account, and a copy may be bigger than the 32 MB that one answer of a function can hold.
- **A copy with a gap never goes out.** One that fails leaves the request `pending`, with an error in the log, and the next night makes it. The person does nothing.
  - It has the 530 seconds of every background job. An account that needs longer fails each night, with that error.
  - An account that is [turned off](common-operations.md#an-account-that-is-turned-off) gets its copy once it is on again.
  - `The copy of <uid> has no account record`: the record lacks its `owner`. The line names the command that gives it one.
  - `The project has no storage bucket: run npx omega manage`: that command makes one.

### Keeping it

- The file is `owner/<uid>/data-requests/<request id>.json` in the project's storage. Nobody reads it there but the backend, unless your own `storage.rules` say otherwise. It goes with the account.
- 30 days after it was ready the nightly job deletes the file, and the request is `expired`. A file that cannot be deleted leaves the request as it is, and the next night tries again.
- **Withdrawing a request deletes whatever was written of its copy.** If that fails, the request stays and the person is told to try again.

### Handing it out

- **`GET /omega/user/data-request/download` answers `{ request, url }`, a link and no data.** It asks who calls, and the link is for the caller's own newest request.
- The link opens that one file and ends after 15 minutes. Each call makes a new one, counts in `downloads` and mails the person. No log line holds the link.
- On your own computer the link is the storage emulator's, and does not end.

| It answers | When |
|---|---|
| `{ request: null }` | The person never asked |
| 400 | The request is still `pending` |
| 410, `This download is no longer available. Please submit a new request.` | It is `expired`, or its file is gone |
