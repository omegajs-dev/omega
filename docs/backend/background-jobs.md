# Background jobs

- **For work that takes longer than a request may.** A route behind `api.<brand>` has [60 seconds](routes.md#a-route-has-60-seconds). A background job has up to 530, and the page shows how far it is.
- A page or a route starts the job and has its id at once. omega runs the job's file, writes how it stands on one document, and the page listens to that document.
- The brand writes the work and one call on the page. The start, the status, the parts, the failure, the time limit, the counted use and the clean-up are omega's.

## A whole one

```javascript
// src/jobs/essay.js: the work, found by its name.
// A page may start it, and each start counts one essay
export const fromPage = { feature: 'essays' };

export default async ({ ctx, data, progress }) => {
  const { content } = await ctx.ai.request({
    provider: 'anthropic',
    message: { content: `Write an essay about ${data.topic}` },
    onPart: progress,
  });

  return content;
};
```

```javascript
// src/schemas/jobs/essay/post.js: what a page may send, as for every route
export default () => ({
  topic: { type: 'string', required: true, max: 300 },
});
```

```javascript
// The page: one call. It also finds the essay that was being written before a reload
const essay = omega.jobs.watch('essay', ({ status, progress, result, error }) => {
  if (status === 'failed') {
    return showError(error);
  }

  show(result || progress || '');
});

form.on('submit', ({ data }) => essay.start({ topic: data.topic }));
```

- The standing example is the export of the Notes page in [`brands/playground-omega`](../../brands/playground-omega/targets/backend/src/jobs/notes-export.js).

## The job's file

- `src/jobs/<name>.js`, an ES module whose default export is an async function receiving one object. The name is lowercase letters, digits and hyphens.
- **omega's own job is `data-copy`**, [the copy of a person's data](personal-data.md#making-it). A brand's file takes the place of one of omega's own with the same name, so leave that name free.
- **A company can share a job with its brands** ([where its file goes](../manager/company.md#backend-code)). A brand's file of the same name takes its place.

| Key | What it is |
|---|---|
| `ctx` | The job's own `Context`. Its lines and its mails name the owner, and `ctx.usage` counts on them |
| `omega` | The instance |
| `user` | The owner's account, as in a route of theirs. A signed-out `User` for a visitor |
| `data` | What the start handed over |
| `job` | The job: its `id`, `name`, `owner` and `retryCount`, which is 1 on [a second run](#how-a-job-ends) |
| `files` | The path of each [file](#files) by its name |
| `progress(value)` | Tells [how far it is](#parts-while-it-works) |

- What the function returns is the job's `result`.
- To refuse with a sentence for the page, throw it: `throw ctx.report('Pick another topic', { code: 400 })`.
- Two more exports may stand beside it: `fromPage` ([below](#from-a-page)) and `failed` ([below](#a-record-of-the-brands-own)).

## Starting one

### From a page

- `export const fromPage = { feature, amount, visitors }` in the job's file lets a page start it, with [`omega.jobs.watch()`](#on-the-page). A page can start no other job.

| Key | What it says |
|---|---|
| `feature`, `amount` | The counted feature one start uses, and how many of it (1 unless given). Both may be left out |
| `visitors` | `true` lets somebody who is not signed in start it, counted by their address. It needs a `feature`, since nothing else limits them |

- **The job needs a schema**, `src/schemas/jobs/<name>/post.js`, checked and trimmed as a route's. A `max` on a text [cuts a longer one](schemas.md) and refuses nothing. A job that takes nothing has one of `{}`.
- omega's one route for it is `POST /omega/background-jobs` with `{ name, data }`, and answers `{ job }`, the id:

| It answers | When |
|---|---|
| 404, `No job named <name>` | No file has that name, or its file has no `fromPage`. Both read the same |
| 401 | Nobody is signed in, and the job is not for visitors |
| 400 | The schema refuses the data |
| 429 | The limit of the feature is spent |

### From a route of your own

- With more to check first, or with a record of the brand's own, a route starts the job. The job's file is the same:

```javascript
// src/routes/essays/post.js
export default async ({ ctx, user, data }) => {
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const job = await ctx.jobs.start('essay', { topic: data.topic }, { feature: 'essays' });

  return ctx.respond({ job });
};
```

- `ctx.jobs.start(name, data, options)` answers the id. It works in an event and in a cron job too.

| Option | What it does |
|---|---|
| `feature`, `amount` | Counts the use before anything is stored. A spent limit is the caller's 429 |
| `usage` | Another counter than `ctx.usage`: the owner's or a visitor's |
| `store(transaction, id)` | Writes [a record of the brand's own](#a-record-of-the-brands-own) together with the job |
| `files` | Bigger things, [by name](#files) |

- **The job belongs to the account its context names**: the caller, or the account of `ctx.forUser(uid)`.
  - For a visitor: `usage: ctx.usage.forKey(ctx.request.geolocation.ip)`.
  - In a nightly job: `ctx.forUser(uid).jobs.start('digest', data, { feature: 'digests', usage: ctx.usage.forUser(uid) })`.
  - A use is counted on the owner or on a visitor, never on a third person. A route that lets somebody else pay counts that use itself.
- **When the job cannot be stored, nothing is**, and the counted use is given back.
- Refused by name: a name with no file, and a backend that runs as a server (`projectType: 'custom'`), which has nothing to run a job with.
- The page can read `data`, so no secret goes into it.

## What `data`, a part and a result may be

- Whatever JSON can hold: texts, numbers, lists, plain objects, and a list in a list. A date comes back as its text, and a field that is `undefined` is left out.
- **What JSON has no word for is an error**: a function, a number such as `NaN`, an instance of a class, an object that holds itself. As `data` it stops the start, and as a result it ends the job as `failed`. A part of that kind is left out, with one warning in the log.

| Value | At most |
|---|---|
| `data` | 200 KB, else a 413 |
| A part | 100 KB. A bigger one is left out, with one warning in the log |
| The whole document | Firestore's own 1 MB. A result past it ends the job as `failed` |

- The sizes are those of the JSON. Bigger things go in as [files](#files).

## Parts while it works

- `progress(value)` returns at once and never throws. It takes what a result may be.
- omega writes the first part after 1 second and then one every 3 seconds at most, always the newest. So call it as often as you like.
- The last part is there when the job ends, beside the result.
- **An AI's answer in parts** is one option, `onPart: progress` ([ai-library.md](ai-library.md#a-reply-in-parts)). An answer in JSON comes in parts too: a page shows step 1 while step 3 is being written.

## How a job ends

| What happens | What the page gets |
|---|---|
| The function returns | `completed` and the result |
| It throws | `failed` and the error's own words. It is not tried again: the person can press again |
| It is not done after 530 seconds | `failed`, `This took too long and was stopped. Please try again.` |
| It is cut off, by a crash or a full memory | Nothing yet. The job is started once more, 30 to 40 minutes later |
| It is cut off a second time | `failed`, `This was cut off twice and was stopped. Please try again.` |
| Its owner's account was turned off since the start | `failed`, `This account has been disabled. Please contact support.` Its file does not run, and one that was cut off is not started once more |
| Its owner's account is gone | The job is removed, and its file does not run |

- **Each failure gives the counted use back, once.** After midnight UTC it counts for the new day.
- A plain error reaches Sentry, and one thrown with a 4xx code does not, as in a route.
- omega cannot stop a function that is over its time. What it still does is heard by nobody.
- **A second run starts from the beginning** with `job.retryCount` 1. For work that must not happen twice, `job.id` is the mark to look for.
- Work over 9 minutes is not covered. A job may start the next one.

## A record of the brand's own

- A record that waits for a job, a chat say, is written in the same transaction as the job. So the two are there together or not at all:

```javascript
// In the route: the chat and its job are stored in one write, or neither is
const chat = omega.firebase.admin.firestore().doc(`chats/${chatId}`);
const job = await ctx.jobs.start('answer', { chatId }, {
  feature: 'questions',
  store: (transaction, id) => transaction.update(chat, { job: id, asked: data.message }),
});
```

```javascript
// In src/jobs/answer.js: the chat hears that its answer failed, whatever ended the job
export const failed = async ({ omega, data, transaction }) => {
  transaction.update(omega.firebase.admin.firestore().doc(`chats/${data.chatId}`), { job: null });
};
```

- `failed` gets `{ ctx, omega, user, data, job, transaction }` at every bad end, the sentence in `job.error`. A page that hears `failed` finds the record right.
- **Both read first and then write, and do nothing else.** Firestore may run a transaction twice.
- A `store` that throws stops the start, and the caller gets its error. A `failed` that throws is reported, and the job ends without it.
- A good end needs no such function: the work itself stores what it made.

## Files

- `files` takes a path or a `Buffer` by name. `files: ctx.request.multipart.files` hands on what a form has uploaded.
- The job gets the path of each on its own disk, which `attachments` of `ctx.ai.request()` takes as it is. A path brings its ending along. Name a `Buffer` with one, `photo.jpg`, since the ending says what is in it.
- omega keeps them in the project's own storage until the job has ended, well or badly. Nobody but the backend reads them there, unless your `storage.rules` say otherwise.
- With no bucket the start fails and names `npx omega manage`, which makes one.
- A page sends files through a route of the brand's own, which checks what may be uploaded, how big and by whom.

## On the page

- `omega.jobs` is on a website, in a window of a desktop app and on a page of an extension. The main process of a desktop app and the background of an extension have no Firestore, so a page of theirs follows the job.

| Call | What it does |
|---|---|
| `watch(name, callback, errorCallback)` | Starts a job by its name with `start(data)`, writes it out, and finds it again after a reload |
| `writeOut(id, callback, errorCallback)` | Follows a job by its id, its texts written out letter by letter |
| `follow(id, callback, errorCallback)` | Follows it and tells each change as it comes. For work with no text to read |

- Each callback gets `{ id, status, progress, result, error }`. `status` is `pending`, `processing`, `completed` or `failed`.
- `follow()` and `writeOut()` answer the function that stops them. They end by themselves with the job.
- **`errorCallback` hears that nothing more will come**, with the code `not-found` for a job that is gone. A lost connection is no error: the page goes on when it is back.

### `writeOut()` and `watch()`

- **A text grows without a stop**, though a part comes every 3 seconds only. The texts of an object are written one after the other, in the order in which they stand. A number that changes is told at once.
- `completed` is told once the last word stands. Until then `status` reads `processing`.
- A failure is told at once, with `progress: null`, so nothing half stays on the page.
- When a new text shares nothing with what stands, `progress` is an empty text for a moment. While a job that was cut off starts again, what stands stays. `follow()` tells `progress: null` then.
- **Each part stands at once** for a person who asked for reduced motion, on a page in the background, and for what was there before the page came.
- The class `omega-caret` on the text shows a blinking caret. Give an area that a screen reader reads aloud `aria-busy="true"` until `completed`, so it reads the text once.

### `watch()`

- `start(data)` answers the job's id, and its text is written out from the first word. A refusal rejects with the backend's sentence, which a form of omega's shows as any other. A second start takes the place of the first on the page, and the first job goes on by itself.
- **The id is kept for this tab**, so a page that is loaded again goes on by itself: what stood there first, and the result of a job that ended meanwhile. One that failed meanwhile, or is gone, is forgotten without a word. Another tab does not see it.
- **When another person signs in, it goes quiet and calls nothing**, so the page clears its own text. A visitor's job stays theirs when they sign in.
- `stop()` ends the listening and forgets the job, for a "New essay" button. The job goes on.

## Who reads a job, and how long it stays

- A person's job is read by them alone. A visitor's is read by whoever knows its id, 20 random letters and digits. Nobody can list jobs, and no client writes one. An admin reaches all.
- **A job is removed 7 days after it came in**, by the nightly run. What a brand wants to keep it stores in a record of its own.
- The document is `background-jobs/{id}`, for whoever reads it by hand:

| Field | What it holds |
|---|---|
| `id`, `name`, `owner` | Its id, its file's name, and the person's uid, `null` for a visitor |
| `status`, `error` | How it stands, and the sentence of a failure |
| `data`, `progress`, `result` | JSON text: parse it. `progress` is the newest part |
| `files` | The size of each file by its name, `null` with none |
| `use` | The counted use a failure gives back. `null` once the job has ended, so no visitor's address stays |
| `retryCount` | How often it was cut off |
| `metadata` | `created`, `updated`, `completed` and `tag` |

## The log, and whom the AI hears of

- omega's lines name the job, its id, its owner, how long it took, its parts and its sizes, and never a word of its data, its parts, its result or its files.
- An AI service that asks whom a request is for hears the owner's id, or the job's own id for a visitor ([ai-library.md](ai-library.md#who-a-request-is-for)).
- `npx omega logs:read --fn omega_backgroundJobOnWrite` shows the runs.

## In a test

- `emulator()` answers `jobs`. `await jobs.run(name, data, { uid, files })` runs the file once in the suite's own process and answers what a page would get at its end. It counts no use:

```javascript
const { jobs, accounts } = await emulator();
const { status, result } = await jobs.run('notes-export', {}, { uid: accounts.basic.uid });
```

- Without `uid` it is a visitor's job. A file that throws gives `failed` and the sentence in `error`.
- A job that asks an AI takes the `test` provider in a test run. `[[pace:200]]` before its scripted reply hands that over word by word, 200 milliseconds apart ([the directives](ai-library.md#test-provider--deterministic-scripted-ai-for-test-suites)).

## The source

| What | File |
|---|---|
| `ctx.jobs` | `src/omega/services/jobs.js` |
| A job's run, its parts and its bad end | `src/omega/libraries/background-job.js` |
| Its files | `src/omega/libraries/job-files.js` |
| The trigger `omega_backgroundJobOnWrite` | `src/omega/events/firestore/background-jobs/on-write.js` |
| The start of a job that was cut off, and the clean-up | `src/omega/events/cron/frequent/sweep-jobs.js`, `src/omega/events/cron/daily/prune-jobs.js` |
| `omega.jobs` | `jobs.js` and `write-out.js` of [`@omega.js/client`](../client/modules.md#background-jobs-jobsjs) |
