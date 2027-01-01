# A person's data

- **omega finds a person's data by itself.** It is every document whose [`owner`](firestore.md#the-fields-every-document-shares) is the person, in every collection of the project, omega's own and the brand's alike. No list names the collections, so none can be forgotten.
- Two things follow that one search: the copy a person asks for, and the deletion of their account.
- A brand writes a setting only for [an exception](#an-exception).
- Which file does what: [key-files.md](key-files.md).

## What a person can get, and what goes

### The copy

- **A person asks for it on the account page, under "Request your data".** omega makes it after 14 days, and the page offers it for 30 days: one button, one JSON file, `my-data-<YYYY-MM-DD>.json`.
- One request can wait at a time, and a new one can be made 30 days after the last. One that still waits can be withdrawn, and [asking for the deletion](#the-wait) of the account cancels it.
- omega mails the person when a copy is asked for, ready, withdrawn or fetched. No mail holds the data or a link to the file.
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

- A person asks for it on the account page or on `/agree`, and **their account then [waits 14 days](#the-wait)**. An admin ends somebody else's at once with `DELETE /omega/user` and a `uid`, and `npx omega auth:delete` sends the same request.
- **An account ends on the backend alone, and only when nobody can still charge its person** ([the checks](#when-an-account-may-end)).
- **Once it ends, the sign-in goes at once, and the rest right after it.** For most accounts that takes seconds. About 65 minutes later omega [looks a second time](#its-two-looks).

| What | What becomes of it |
|---|---|
| Every document that belongs to the person, with all that lies below it | It goes |
| Their files under `owner/<uid>/` in the project's storage, the files of their background jobs, their open sessions | They go |
| The records of their payments: `payments-orders`, `payments-intents`, `payments-webhooks`, `payments-disputes` | They stay for the brand's books, with the amount, the dates and the payment service's number. The account, the address, the name and the person's own words are taken out |
| A document of somebody else that names the person | It stays, without their id |
| The list of whoever brought the person | Their entry stays with its date, so the count does too. The id goes |
| The logs of [the mailing list prune](marketing-campaigns.md#contact-pruning) | Their address goes |

- **The mails of a deletion follow the brand's own rules**: their line on payments stands only while a payment collection is kept, and their line on what somebody else needs only while another one is. The account page and the privacy page name both, whatever the config says.
- **What a deletion does not reach**:
  - a backup made before, and what a service outside the project holds;
  - a brand's own trees in the Realtime Database. Its [`on-delete` hook](auth-hooks.md) removes those;
  - an id in a free text or a map of a brand's own. The search looks in `owner`, `seller` and `members`;
  - a mail that went to several people at once, or that a brand sent to a bare address. Its record in `emails` belongs to nobody, so it stays;
  - a payment that comes in for the account afterwards and names no order. [Its record keeps the account's id](payment-system.md#a-payment-never-creates-a-user-doc) and an alarm goes out, since money came in and a person has to look at it.
- **A [custom-server backend](index.md#custom-server-mode--projecttype-custom-584) deletes the sign-in alone, at once, and makes no copy.** It has no triggers and no schedules. The pages speak of a wait all the same.

### The wait

- **Whoever deletes their own account has 14 days to take it back.** The request stands on their record as `deletion`, and the account works as before.

| Who deletes | What happens |
|---|---|
| A person their own account, an admin's own too: on the account page, on `/agree` or with their API key | It waits 14 days |
| A person whose sign-up was never finished: on `/agree`, or after a sign-in with Google by accident | It goes at once, with no mail |
| An admin somebody else's, the admin key, `npx omega auth:delete` | It goes at once |
| Anybody whose sign-in is gone already | It goes at once, since nobody could keep it |

- [The checks](#when-an-account-may-end) come first, so nobody who still pays begins to wait.

#### Asking, and keeping the account

- **`DELETE /omega/user` answers `{ success: true, waiting: true }` for an account that waits**, and `{ success: true }` for one that is gone. No answer says when.
  - It writes when the person asked, cancels every data request of theirs that is still open, and mails them. The first two are one step: both are there, or neither is.
  - Asking twice changes nothing: one mail, and the days count from the first time.
  - A data request whose half-made file cannot be deleted refuses it with a 500, and nothing has changed.
- A copy that is ready stays, and can be downloaded until the account goes. A new request is a 409 during the wait.
- **`DELETE /omega/user/deletion` takes the request back.** That is the button "Keep my account".
  - It works for the caller alone and ignores a `uid`, so an admin cannot keep somebody else's account with it.
  - It is a success where nothing waited too, and a 409 once the account is being deleted. It sends no mail.
  - It brings no data request back. The person can ask for a new one at once.
- Somebody who is turned off meanwhile is deleted all the same.

#### The night it runs

- The nightly job at midnight UTC takes each account whose days are over, the oldest first, and asks the checks anew:

| What it finds | What it does |
|---|---|
| Nothing stands in the way | [The account ends](#how-the-deletion-runs), and the person gets the mail |
| A plan runs, or a checkout can still be paid | The account stays. `deletion.held` holds the sentence, and the page shows it. The first such night sends a mail |
| It was held, and nothing stands in the way now | A new wait of 14 days begins, with the first mail again |
| The payment service does not answer | Nothing changes, and the next night asks again. omega [reports](../shared/monitoring.md) the error, with what the service said |

- So somebody whose plan held the deletion for a year is not deleted the night after they cancel it.
- **"Keep my account" wins until the deletion starts**, during the night's checks too. The person stays signed in everywhere then.
  - Somebody who keeps the account and asks once more during those checks begins a new wait.
- One that fails stops no other. The night has five minutes for all of its jobs, so what is left goes the next night.
- No page of the admin lists who waits. `brand.contact.email` gets a copy of the first mail, and `brand.contact.carbonCopy` too where it is set. It holds the reason the person gave.
  - That mail's record in `emails` holds the reason too, and goes with the account. The person's own record does not hold it.

#### What a person is told of it

- **No page, no mail and no answer names the 14 days, or a day.** They say `This can take up to the longest time the law allows.` A named day is a promise, and a deletion that is held would break it. Write it so in a text of your own.
- That holds for a data request and for a deletion. The 30 days a copy can be downloaded stay on the page.
- The number stands once in the code, `REQUEST_WAIT_DAYS` in [each-due.js](../../packages/backend/src/omega/events/cron/helpers/each-due.js), for both nightly jobs.

| Mail | When it goes out |
|---|---|
| `account/data-request` | A copy is asked for |
| `account/data-request-ready` | The copy is ready. It leads to the account page |
| `account/data-request-download` | The person asked for the link to it |
| `account/data-request-cancelled` | The person withdrew the request by hand, never beside a deletion |
| `account/delete-request` | The wait begins. It says how to keep the account, what goes and what stays, which data request is cancelled, and what to do if it was somebody else |
| `account/delete-held` | The first night that something holds the deletion, with the sentence that says what |
| `account/delete` | The account is gone. No copy of it is kept in `emails` |

- A mail that fails stops nothing: the log says why. An account with no address gets none.
- The privacy page also says that a person in Europe can lodge a complaint with their local data protection authority.

### When an account may end

- One list of checks says whether an account may end, in [src/omega/libraries/person/may-end.js](../../packages/backend/src/omega/libraries/person/may-end.js). Turning an account off asks its check of the plans alone, since that locks the person out in the same way.

| What the account has | Can it be deleted? | Can it be turned off? | Why |
|---|---|---|---|
| A plan that runs, a free trial included | No | No | The next charge comes by itself |
| A plan whose payment failed (`suspended`) | No | No | The payment service tries the charge again |
| A checkout that can still be paid | No | Yes | Its payment would find no account. One that is turned off is still there, and [the payment is reported](payment-system.md#a-payment-for-an-account-that-is-turned-off) |
| A plan that is cancelled with time left | Yes | Yes | No charge comes any more. The time left ends with the account |
| A plan that has ended, or one given by hand | Yes | Yes | Nobody charges for it |
| An order bought once and paid | Yes | Yes | There is no second charge |
| A dispute, open or not | Yes | Yes | It takes money from the brand, never from the person |

- **The plans it looks at**, each once:
  - the one on the person's record;
  - each one among their orders, since an order can name a plan that the record lost;
  - each one that a payment event of theirs names which omega [could not book](payment-system.md#payments-webhooks-retry-state). It can be charged while neither the record nor an order knows it.
- **The payment service's word counts.** The record, or an order, that calls its plan `cancelled` is left out. Every plan that is still named is asked at its service, and one that service does not know is charged by nobody.
  - A plan that an unbooked event names is asked about even when the record or an order calls it `cancelled`, since the word that failed may be the one that it runs again. A plan known by such an event alone is called by its number.
- **A checkout is open** while its intent is `pending`, until the end the payment service gave it. PayPal names none, so there it is 24 hours.
- **When a payment service or the database cannot answer, nothing happens**: the answer is a [503](common-operations.md#when-the-caller-cannot-be-looked-up).
  - So the account stays held while a service cannot be asked, also when an old order, or an event omega could not book, names one whose key is gone. The way out is to put the key back into the `.env` and to deploy.
- The plans are checked first, then the checkouts. The first that holds is the answer, a 400 with a sentence for people and a code for a page, `error.properties.additional.code`:

| Code | The person reads | An admin reads |
|---|---|---|
| `plan-running` | `Your plan <name> is still being charged. Cancel it on your billing page, then your account can be deleted. If it is not there, contact us.` | The payment service, the plan and its number there, and "Cancel plan" as the way out |
| `checkout-open` | `A checkout you opened can still be paid until <time>. Your account can be deleted after that.` | The time and the payment service, and to try again after it |

| Who asks | Where | What is asked |
|---|---|---|
| The person, on the account page or `/agree` | `DELETE /omega/user` | The whole list |
| The nightly job, for an account whose wait is over | [the night it runs](#the-night-it-runs) | The whole list |
| An admin, or `npx omega auth:delete` | The same, with a `uid` | The whole list |
| The page that takes back [an account made by accident](../web/libs.md#an-account-made-by-accident) | The same | The whole list |
| An admin who turns somebody off | `PUT /omega/admin/users`, `disabled: true` | The plans alone |
| An admin who gives the free plan | The same, `plan: 'basic'` | The plans alone |

- **To end the plan of somebody else**, an admin presses "Cancel plan" on the users page, or calls [`POST /omega/payments/cancel`](payment-system.md#post-paymentscancel) with their `uid`. The account can end right after it.
  - The row reads `cancelled` when the plan ended at once. When it runs to its last day the row stays, and a message says so.
- A paid plan younger than a day cannot be cancelled by its person, so they cannot ask for the deletion that day either.
- **Google's own delete is off**, so no page can delete an account past the checks ([the switch](../manager/cloud.md#an-account-is-deleted-by-the-backend-alone)).
- What still deletes with no check: Google's own console, and code of a brand's own with Google's Admin SDK.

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

1. omega ends the account: in the night its [wait](#the-wait) is over, or in `DELETE /omega/user` for one that goes at once. [The checks](#when-an-account-may-end) come first. Then it ends the sessions, stores a job, `users-deletions/<uid>`, and deletes the sign-in.
   - Last it mails the person. An account that never finished its sign-up got no welcome mail, and gets none here.
   - An admin who asks twice is told twice that it is done, and the person gets one mail.
2. `omega_authOnDelete` runs when Google tells of the deleted account, one deleted in Google's own console too. It says the goodbye while everything can still be read: the mailing lists, the referrer's list, the prune's logs, the conversion, the brand's `on-delete` hook. Then it starts the job.
3. `omega_usersDeletionOnWrite` runs the job, for up to 540 seconds. It asks Firebase first whether the account is gone. An account that still exists loses nothing: the job removes itself, with a warning.
4. It goes through the collections one after another, 50 documents at a time. First come the person's own documents, `users` before all others: with the record gone no request counts as signed in. Then the documents that name the person, the files and the sessions.

- An account with no record, such as an anonymous visitor's, gets no goodbye. What it owns goes all the same.
- A record that lacks its `owner` gets it as the deletion begins. An error in the log names it, and the command that gives it to all others: `npx omega manage --migration=users --execute`.
- An account made again under the same id later gets a deletion of its own.
- **`onDelete: The deletion of <uid> could not be stored` in the log of `omega_authOnDelete` means that Firestore did not take the job.** The function tries once more after the goodbye.
  - With `onDelete: Completed for <uid>` after it the second try worked, and there is nothing to do.
  - Without that line the function ended in this error. For an account that omega ended the job stands from before, and the sweep starts it.
  - For one deleted in Google's own console there is no job, so what the person owns stays. By hand: call `DELETE /omega/user` with their `uid` as an admin. It stores the job, and the sweep starts it about half an hour later.
  - That needs their record. One that had none, such as an anonymous visitor's, is a 404 once its sign-in is gone: take out by hand what it owns. While the sign-in is there, the same call deletes it as any other.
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

- **The nightly job, at midnight UTC, starts a [background job](background-jobs.md) for each request that has waited 14 days**: omega's own `data-copy`. The request stays `pending` until the file is whole. Then it is `completed`, and the person gets one mail that says so.
- It reads 50 documents at a time and writes them before it reads the next, straight into the file. So the memory it needs does not grow with the account, and a copy may be bigger than the 32 MB that one answer of a function can hold.
- **A copy with a gap never goes out.** One that fails leaves the request `pending`, with an error in the log, and the next night makes it. The person does nothing.
  - It has the 530 seconds of every background job. An account that needs longer fails each night, with that error.
  - An account that is [turned off](common-operations.md#an-account-that-is-turned-off) gets its copy once it is on again.
  - `The copy of <uid> has no account record`: the record lacks its `owner`. The line names the command that gives it one.
  - `The project has no storage bucket: run npx omega manage`: that command makes one.

### Keeping it

- The file is `owner/<uid>/data-requests/<request id>.json` in the project's storage. Nobody reads it there but the backend, unless your own `storage.rules` say otherwise. It goes with the account.
- 30 days after it was ready the nightly job deletes the file, and the request is `expired`. A file that cannot be deleted leaves the request as it is, and the next night tries again.
- **Withdrawing a request deletes whatever was written of its copy**, and so does [asking for the deletion](#the-wait). If that fails, the request stays and the person is told to try again.

### Handing it out

- **`GET /omega/user/data-request/download` answers `{ request, url }`, a link and no data.** It asks who calls, and the link is for the caller's own newest request.
- The link opens that one file and ends after 15 minutes. Each call makes a new one, counts in `downloads` and mails the person. No log line holds the link.
- On your own computer the link is the storage emulator's, and does not end.

| It answers | When |
|---|---|
| `{ request: null }` | The person never asked |
| 400 | The request is still `pending` |
| 410, `This download is no longer available. Please submit a new request.` | It is `expired`, or its file is gone |
