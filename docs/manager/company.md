# The company

> The COMPANY to BRAND rung: ONE key joins a brand to its company, and the company's shared config, secrets and signing material live in a `company/` folder inside the company brand's own repo. One resolver in `@omega.js/config` answers every question about it ([#677](https://github.com/omegajs-dev/omega/issues/677)).

## The one key

A brand states its company OUTSIDE `brand` (Ian 2026-09-12: "brand key is for things about this brand, and the parent/company/organization key is OUTSIDE of that"), naming the parent by its own `brand.id`:

```json5
company: { id: 'itw-creative-works' },                   // a sub-brand
company: { id: 'self' },                                 // the company brand itself, kept visible on purpose
company: { id: 'itw-creative-works', webhooks: false },  // ...whose provider ACCOUNT is somebody else's
```

The typed keys are the whole surface:

| Key | Type | Default | What it says |
|---|---|---|---|
| `company.id` | string | none | The company this brand belongs to, by the parent's own `brand.id`, or the literal `'self'` on the company brand itself. Absent means the brand IS the whole entity |
| `company.webhooks` | boolean | `true` | Whether the manage walk may repoint this company's provider ACCOUNT webhooks. `false` says the SendGrid Event Webhook and the Beehiiv webhook belong to someone else (a shared account whose one account-level webhook points at their production), so the campaigns and newsletter services leave them alone. It is the successor to the retired top-level `parent: false` ([#677](https://github.com/omegajs-dev/omega/issues/677)) |

The loader FILLS the same key at load, so what a reader sees is:

```js
company: { id, name, url, images: { wordmark }, credit, cloud: { config }, webhooks }
```

One name, one shape, at every level (the same-name doctrine, [../shared/rulings.md](../shared/rulings.md)). The name, url, wordmark and `cloud.config` (the parent's Firebase block, which its project id rides in) come from the PARENT's own config, read by the same loader as the brand's own, so no brand ever restates a fact its parent owns; `webhooks` is the brand's OWN statement and is read from its own file at every branch. A brand with no `company` key resolves to `{ id: null, name: brand.name, url: brand.url, images: {}, credit: false, cloud: { config: <its own> }, webhooks: true }`, so no reader anywhere carries a fallback: the footer credit, the email wordmark, the in-house ads api and the webhook topology all read one shape.

- **`company.credit` answers "is there a parent to name".**
  - It is `true` when the brand's `company.id` names a company other than itself and that company's name resolved.
  - It is `false` for a brand with no company, a `self` brand or one naming its own id, and an id whose name does not resolve.
  - Every `by <parent>` line reads it and compares no names: the web footer, the `parentOrganization` structured data, the terms and privacy pages, the desktop copyright and the desktop About view.
  - Each links `company.url` only when it is set. The legal document's entity line and the backend's `isParent()` are not credit lines.
- **`name`, `url`, `images`, `credit` and `cloud` are RESOLVED, never typed.**
  - One typed in a company file or a brand root's own file fails the load naming the key, from the brand root (with a target or none) and from `targets/<name>` alike.
  - A brand root is a folder holding a `targets/` tree. A target's staged compose output and a deployed upload carry the facts on purpose and hold none, so they load as they are.
  - A parent whose own file types one does not fail its brands: each gets the parent's "does not load" warning and the brands-file name and url.

The onboard and manage walks ask for `company.id` like any other field: joining a company is a single answer.

- Answered during `omega manage`, it ends the workspace step there and starts the run again, now with the company's config, its `.env` and its folder. So no key is made, no `.env` is written and nothing more is asked without the company.

## The company tree

The company's shared files live in `company/`, INSIDE the company brand's repo, shaped like a brand:

```
itw-creative-works-omega/          # the company brand's own repo
  config/omega.json5               # its OWN brand config (company: { id: 'self' })
  company/
    config/omega.json5             # the layer every brand of the company inherits
    .env                           # the shared secrets
    .omega/certificates/apple/     # the shared signing tree
    .omega/auth/google-tokens.json # the one Google sign-in of every brand
    .omega/secrets/slapform.json   # a key file company/.env names by this path
    config/chatsy.md               # what the support chat knows of the company
    config/replyify.md             # what the support mailbox knows, and its filter
    targets/backend/src/           # backend code every brand's backend runs as its own
```

Secrets and signing material inside it stay gitignored exactly as a brand's do.

- **The config layer gives values to the targets a brand declares, and never declares one.**
  - A `targets.<name>` entry in `company/config/omega.json5` (or its environment overlay) reaches only a brand whose own files name that target, and needs no `type`: the brand's own entry says it.
  - So one Chrome Web Store publisher ID, `targets.extension.listings.chrome.publisher`, serves every brand of the company that ships an `extension` target, and a brand without one neither fails its check nor gains the target.
  - The rule: [../shared/config.md § Targets](../shared/config.md#targets-every-key-is-a-name-886).
- **`omega migrate` judges the company config in the company brand** ([#1375](https://github.com/omegajs-dev/omega/issues/1375)).
  - Run at the company brand's root, it reads `company/config/omega.json5` and each overlay beside it exactly as the brand's own files: retired keys named, and converted or deleted under `--execute`, the strict schema's residue as by-hand lines.
  - A company target entry is judged as the brand's own target of that name, else as the framework type its name is; one neither gives is a by-hand line. Nothing writes a `type` into the file.
  - It reads `company/.env` and each `.env.<environment>` overlay beside it too, one block each, naming and renaming a retired `.env` key there like the brand root's.
  - A child brand never reads or writes its company's tree, which lives in another repo: a retired key there fails the child's load, and is fixed by running `omega migrate` in the company brand.
  - `omega status` in the company brand calls it `legacy` while its company config holds a retired key.

## Making one: `omega company init`

One command, run INSIDE the company brand, the brand whose own config says
`company: { id: 'self' }`. Anywhere else it refuses, because a tree in a brand that is not the
company would never be read:

```bash
npx omega company init
# → <brand root>/company/
#   ✓ created config/omega.json5   the layer every brand of the company inherits
#   ✓ created .gitignore           .env* and .omega/: the unshareable half, mirrored from the brand's rules
#   ✓ created .env                 the shared secrets, in the same canonical shape a brand .env has
#   ✓ created README.md
#   ✓ created .omega/certificates/apple/certificates/   the shared Apple signing tree
#   ✓ created .omega/certificates/apple/csr/
#   ✓ created assets/templates/                         the shared PSD templates a brand resolves
```

Fill-missing, like every OMEGA scaffold: a rerun creates what is missing and rewrites not one
byte of what is there. The config layer it writes is brand-AGNOSTIC: commented placeholders
for the sections a company usually owns (identity contact, `account.admins`, the GA account,
the Sentry org, the Apple `bundleIdPrefix`) and nothing about the brand the folder sits inside.

- `--dry-run` names each file and folder it would create, and creates nothing.
- A README that is already there keeps its text, so an older company tree does not gain the lines on the sign-in, the key files, the two text files and the backend code. They are in the table [below](#inheritance-is-one-rule).

Joining is not a command: a brand types `company: { id }` in its own config, and `omega
onboard` and the manage walk's workspace service both ASK for it, in the same words, when a
brand carries none.

### The playground and OddMono, the worked example

```
oddmono-omega/                       # where a company's tree goes, company: { id: 'self' }
  config/omega.json5
  .env                               # the company brand's OWN secrets
  company/
    config/omega.json5               # the layer every brand of the company inherits
    .env                             # the secrets its brands share
    .omega/certificates/apple/       # the Apple signing files and push keys its brands share
    assets/templates/
    assets/logo/brandmark.svg        # the mark of a brand that has none of its own
    themes/<id>/                     # a website theme every brand can name
    targets/backend/src/routes/      # a route every brand answers at /omega/company/<path>

playground-omega/                    # a brand of it, company: { id: 'oddmono' }
  config/omega.json5
```

Where the registry holds OddMono, the playground's run layers `company/config/omega.json5`
under its own config, loads `company/.env` under its own `.env`, and signs from the company's tree
where it holds no file of its own. Nothing is copied into the playground.

## Inheritance is ONE rule

**The company is one level of the ONE cascade: the more specific level wins** ([the ruling](../shared/rulings.md)). Config keys and `.env` keys fold as layers, company under brand. A FILE that two levels can hold at one relative path resolves through one lookup, which answers the strongest level holding it:

```js
const { levelFile, levelDir, heldFile, resolveCompany } = require('@omega.js/config');

levelFile('config/hooks/account/password.js', { brandRoot, env });
// → { path, level: 'brand' }, else the company's, else null

levelFile('workers/proxy.js', { brandRoot, frameworkRoot, env });
// → the brand's, else the company's, else the framework's own

levelDir('themes/acme', { targetRoot, brandRoot, frameworkRoot, env });
// → the same for a folder, won whole: no weaker level fills what it lacks

heldFile('GOOGLE_SIGN_IN', { brandRoot, companyRoot });
// → for a file a row of the env schema names: `path` and `level` are levelFile's own answer,
//   `home` is where it is written, the place it is held, else the company's folder, else the brand's

resolveCompany(brandRoot).file('.env');   // the company level's own read, or null
```

- A caller that already knows the company's folder hands it over as `companyRoot`, so nothing is looked up again; `null` there means the brand has none.
- `omega manage` resolves the company once and gives every service its folder.
- A folder that sits where the file should be counts as no file, so the next level answers.

- So a NEW kind of file the company can hold costs one `levelFile` call and nothing else.
- A key file, a sign-in or a certificate gets [a row in the env schema](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission), and `heldFile` finds it.
- `company.file(relPath)` is the company level alone, for a reader that asks about that one level rather than which level wins.

Today's readers:

| What | Where it resolves from | Who reads it |
|---|---|---|
| The config layer | `company/config/omega.json5` | the merge chain: schema defaults, framework defaults, **company**, brand, `targets.<name>`, local ([../shared/config.md](../shared/config.md)) |
| The shared secrets | `company/.env` | the env chain: shell, target `.env`, brand `.env`, **company `.env`** |
| Owner hooks | `company/config/hooks/<point>.js` | `levelFile`: the brand's own hook, else the company's |
| Worker scripts | `company/workers/<script>` | `levelFile` in the edge service's `workers` operation: the brand's own `workers/`, else the company's, else the framework's ([edge.md](edge.md)) |
| PSD templates | `company/assets/templates/<name>.psd` | `levelFile` in the assets `templates` operation and its reconcile: the brand's own PSD, else the company's, exported in place and never copied into the brand ([assets.md](assets.md)) |
| Brand fonts | `company/assets/fonts/<brand.font>.otf\|.ttf\|.woff` | `levelFile` in the assets service, for the wordmark and [the starter logo](assets.md#the-starter-logo): the brand's own font, else the company's, else omega's one, else the machine's system font folders |
| Logo sources | `company/assets/logo/*.svg` | `levelFile` in the assets service, for the brandmark, wordmark and combomark alike, and in the live favicon check: the brand's own, else the company's. One is generated only when no level holds it, into the brand ([assets.md](assets.md)) |
| The brand image of a build | `company/assets/logo/brandmark.svg` | `resolveBrandImage` in every web, desktop and extension build: the target's own file, then the brand's brandmark, then the company's, then the framework default |
| Website themes | `company/themes/<id>/` | `levelDir` in the web's theme layers: the target's `src/themes/<id>`, else the brand's `themes/<id>`, else the company's, else the packaged one ([../shared/theming.md](../shared/theming.md)) |
| Backend code | `company/targets/<name>/src/` in `routes/`, `schemas/`, `hooks/` and `jobs/` | `levelFile` in the backend's build, file by file: the brand's own `src/`, else the company's ([below](#backend-code)) |
| The Google sign-in | `company/.omega/auth/google-tokens.json` | `heldFile` in the cloud, analytics, search and advertising services and the preflight: the brand's own sign-in, else the company's. A new one is saved in the company's folder, and a refreshed one goes back to the file it was read from ([cloud.md](cloud.md)) |
| Key files a `*_SERVICE_ACCOUNT` names | the path in `company/`, such as `company/.omega/secrets/slapform.json` | `typedFile` in the forms, chat, email, server, directory and assets services ([below](#a-path-typed-in-env)) |
| Apple files a `.env` line names | the path in `company/`, such as `company/.omega/certificates/apple/other.p12` | `typedFile` in the desktop env load and in the send of the secrets ([signing.md](../desktop/signing.md#a-file-with-another-name)) |
| Support facts | `company/config/chatsy.md`, `company/config/replyify.md` | `levelFile` in the chat and email services: the brand's own file, else the company's, never the two mixed ([chat.md](chat.md), [email.md](email.md)) |
| Apple signing files | `company/.omega/certificates/apple/` | `heldFile`, by each file's row ([certificates.md](certificates.md)), for the certificates walk and every desktop reader: each file is the brand's own, else the company's. A new CSR or `.cer` goes to the company tree, and a `.p12` lands beside its `.cer`. Nothing COPIES it out ([#891](https://github.com/omegajs-dev/omega/issues/891)): the desktop env load derives `CSC_LINK` and `APPLE_API_KEY` as absolute paths INTO the tree |
| Apple push keys | `company/.omega/certificates/apple/`, beside the signing files | `heldFile`, for the certificates walk, and for each build and deploy of a backend that sends to a phone app. One key serves every app of the Apple team, so the company makes it once ([certificates.md](certificates.md#push-keys)) |
| The update fingerprint | `company/config/omega.json5`, `company/.env`, `company/themes/`, `company/assets/logo/brandmark.svg`, `company/targets/` | the update service: an edit to any of them, or to the brand's own, builds a converged target again |
| The preflight fix line | `company/.env` | `envHome` in the manage preflight: the line for a missing key names the file a paste of it is saved in, the company `.env` for a key every brand shares ([below](#where-an-answer-is-saved)) |
| The deploy snapshot | `config/company-resolved.json5`, `config/company-resolved/` | the snapshot writes the resolved company layer, and the shared files a build reads, beside the brand config for a runner with no company tree |

**Resolved, never copied** (Ian: "RESOLVED at runtime, right? similar with certs"): the child's `.env` never receives company values, and the loaded environment has them. A build's output, the backend's `dist/` say, is no such copy: it is made anew each time.

### A path typed in `.env`

- A relative path is the brand's own file, else its company's. A signing file can also be the target's own, which wins over both.
- A full path is read as it is. A relative one that climbs out with `../` is refused.
- `~/` and `file://` are not expanded.
- One helper answers it, `typedFile` in `@omega.js/config`, with `levelFile` inside.

## Backend code

- **A company's folder can hold backend code, and the backend of each of its brands runs it as its own**, with that brand's accounts, data and keys. It is made for a service of the company that calls one route on every site.
- **Code any brand could use belongs in omega**, never here.

### Where the files go

- `company/targets/<name>/src/`, where `<name>` is the backend target's name in the brand, mostly `backend`.
- Four folders are shared: `routes/`, `schemas/`, `hooks/` and `jobs/`. Nothing else there is read, so no `index.js`, `mcp.js`, `events/`, rules or indexes.
- A route that needs a database index says so in its own comment, and each brand adds it to its own file.

### Which file wins

- The brand's own file, then the company's, then omega's, picked file by file through `levelFile`.
- A brand's hook, job or nightly job runs in place of the company's of the same name. Nightly jobs under other names all run. Against omega's own, a company's file counts as the brand's does.
- **A brand's route and the company's of one name are one route.** The brand's `articles` also gains the methods only the company has, at the brand's own address too.
  - Where the brand's route has an `index.js`, that one serves every method, and the company's files for single methods stay out.
  - The brand's route keeps the company's schema unless the brand has a schema of its own.
- A route of omega's own is never replaced: it has another address.

### The address

- **`routes/articles/post.js` answers `POST /omega/company/articles` on every brand**, with no step in the brand: `omega_api` serves it, and each brand has that function and its rewrite already.
- An id goes along as `?id=`, as on omega's own routes.
- A name the company has no route for is a 404 there, so a brand's own route gets no second address. A method with no file is a 405.
- A file right under the company's `routes/` answers nowhere. A helper there can be loaded by the routes below it.
- It takes the same steps as every route: the check of the address, the sign-in, the schema, the log. It runs with [the default options](../backend/routes.md#the-pipeline-options), so a route that needs others stays the brand's own.
- **Each site checks the caller with its own keys**: its admin key, or the API key of an account there. The key of one brand is nobody at another.
- A tool in a brand's `mcp.js` may name the address. It gets the inputs of the company's schema.
- On a custom server only the routes run: it has no hooks and no jobs.

### What a file may load

- A file beside it in the four folders, a package under `dependencies` in the `package.json` of the brand's backend, and omega's own packages through `omega.require()`.
- **Any other package stops the build**, and `dist/` stays as it was. The error names the company's file, its line and the package:

```
The company's backend code needs a package this backend does not have.
/work/acme-omega/company/targets/backend/src/routes/articles/post.js:3: "slug". Add it to "dependencies" in targets/backend/package.json and run npm install at the brand root
```

- For a project used alone it names `package.json` and the project root.

### How it reaches a brand

- **Every build, start, test and deploy copies the files into the brand's `dist/`**, which is all a running backend reads ([build-system.md](../backend/build-system.md#staged-dist-output)). One line says so: `Took 6 files of the company from <folder>`.
- A running local start picks up a change by itself. A deployed brand has it after its next deploy.
- A deploy carries the four folders of each target the brand has ([below](#off-laptop-the-machine-that-dispatches-resolves-the-runner-receives)). The brand's deploy branch holds the code then, so whoever reads that repo reads it too.
- **On a computer without the company the build goes on without its code**, after [its one line](#what-a-run-says-of-the-company). A deploy from there takes the company's routes off that site.
- An `.env` or `.env.*` inside a shared folder is left where it is: no build and no deploy takes it. **Any other key file in one of the four folders rides along**, so keep it in `company/.omega/`.
- Use real files, not links: a deploy carries a link without what it leads to, and its build then stops and names the path.

## Where an answer is saved

- An answer or a key that every brand of a company shares is saved once, in `company/config/omega.json5` or `company/.env`, so the next brand is not asked. Every other answer stays in the brand that gave it.
- This is about the writing alone. The reading stays as above: a brand's own line wins over its company's.
- One field says that an answer is the company's, `answerLevel: 'company'` on its row in the config schema or the env schema ([config.md](../shared/config.md#whose-answer-it-is-answerlevel)).

| Saved for the company | Which |
|---|---|
| Config values | `cloud.billingAccount`, `cloud.organizationId`, `analytics.providers.google.accountId`, `analytics.providers.tiktok.appId`, `certificates.providers.apple.bundleIdPrefix`, `domain.providers`, `brand.address`, an extension's `listings.chrome.publisher` |
| Keys of an account | `CLOUDFLARE_TOKEN`, `NAMECHEAP_USERNAME`, `NAMECHEAP_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SENTRY_AUTH_TOKEN` |
| Keys that sign and publish | the three `APPLE_*` ids of the App Store Connect account, the two push key ids (`APPLE_PUSH_KEY_ID_SANDBOX`, `APPLE_PUSH_KEY_ID_PRODUCTION`), `CSC_KEY_PASSWORD`, the eleven Windows signing keys, `SNAPCRAFT_STORE_CREDENTIALS`, the seven browser store keys |
| Paths of the operator keys | `SLAPFORM_SERVICE_ACCOUNT`, `CHATSY_SERVICE_ACCOUNT`, `REPLYIFY_SERVICE_ACCOUNT`, `SERVER_SERVICE_ACCOUNT` |

- **What would turn something on for every brand stays in the brand**: the Meta and TikTok ad accounts and their tokens, the AdSense account, the mail provider and the forwarding list, the SendGrid and Beehiiv keys, the OpenAI and Anthropic keys, and the Sentry organization.
- **So does what is the brand's own account**: the reCAPTCHA, Stripe, PayPal, Chargebee and Coinbase keys, and the GitHub owner and admin accounts of onboarding.
- To share one of these with every brand, write it in the company's file by hand.

### When a shared answer goes to the brand all the same

- It is a no: "Stay on the free plan" and every other `false` turns something off for the brand that said it.
- The brand's own file already holds that path, even as `null`, or its `.env` a value for that key. That line would win, so the answer belongs there.
- No company file can hold it: the brand has no company, its company is not on this machine, or `company/` has no `config/omega.json5`. For a key only the folder is needed, and a missing `company/.env` is made.
- The company's config turned that section off (`tiktok: false`) and the brand turned it back on. Nothing can be written under a `false`, and the answer is this brand's alone.
- It is the id of a push key whose file is in the brand's own folder. Another brand would look for that file in vain.

### What the owner sees

- The line that says an answer was saved names the file: `✓ CLOUDFLARE_TOKEN saved to the company .env (<full path>), for every brand of it`. A line that asks for a missing key or value names the same file.
- **A value picked for something new is saved once that thing is made**: the organization of a new project ([cloud.md](cloud.md#config)), and the Google Analytics account of a new property ([analytics.md](analytics.md#config)).
- **Two brands, two answers**: the first is saved for the company. A brand that needs another one writes it in its own file. To change it for all, edit the company's file.
- **A company file that cannot be written stops that service**, with an error that names the file. The answer is not put in the brand instead.
- The company brand is a brand of its own company: a shared answer given there lands in its `company/` folder.
- The company's repo then has a line to commit, and the next `omega manage` builds each of its brands once more.
- A Chrome publisher is saved under `targets.<name>`, so it reaches only the brands whose extension target has that name.
- An operator key is a path. Keep the file in the company's folder: one kept in the brand alone stops the next brand, whose error names both places it looked.

## Lines that hide a company answer

- A brand's own line wins over its company's. So a line that holds omega's default hides what the company chose, though nobody may have picked it.
- The `defaults` operation of `omega manage` names each one:

```
⚠ omega.json5 holds omega's default over the company's answer: payment.currency is "USD", the company says "EUR". Delete the line to use the company's.
```

- **It changes nothing, and the run does not count as warned.** omega cannot tell such a line from one the owner wrote on purpose with the same value, so the line may stay.
- **A line is named only when it holds omega's default and the company says something else.** An equal answer, another value, and a section that holds anything of the brand's own are never named, and a brand with no company has nothing to name.
  - So `marketing.prune.enabled: false` in a brand is named under a company's `true`. Leave it where the brand's contacts should not be cleaned.
- **A brand's `payment.winback.percent: 50` over its company's flat `unitAmount` is named too.** The two are one answer under two keys, and [the brand's empties the other](../shared/config.md#the-cancel-flow-save-offer-paymentwinback--268).
- **A section the company turned off with `false` is one path**, when the brand's section holds nothing but omega's defaults.
- **A company's `targets.<name>` entry** is read against the brand's own entry of that name and against its shared keys, whichever of them hides it.
- **Only the two `config/omega.json5` files are read.** An environment overlay and `config/seo.json5` are not. A line in the brand's own `targets.<name>` entry over a shared line of the company is not named either.
- **The Apple name prefix is never named.** It is part of each app's id, so an app that has shipped keeps its line.
- The paths land in the run's record under `defaults.overCompany`.

## Where the company IS: the machine registry

Membership is config; LOCATION is a list on this machine, `~/.omega/brands.json`, one line per brand. Every `loadConfig()` writes its own brand's line where there is none, where the brand's name or address changed, or where the folder the line names no longer holds the brand:

```json5
{
  "itw-creative-works": { "root": "/Users/you/.../itw-creative-works-omega", "name": "ITW Creative Works", "url": "https://itwcreativeworks.com", "updatedAt": "2026-09-12T10:00:00.000Z" }
}
```

- Nobody maintains it: run any omega verb inside a brand once and its line is there. A line whose folder is gone is dropped on the next write. A dry run of a manager verb, and a bare `omega bump`, write no line. One of `omega deploy` does: each target's own deploy reads its config like any run.
- **A folder that is made to be thrown away never gets a line**: one in the computer's temp folder ([below](#a-copy-in-the-temp-folder)), and one inside any of omega's own packages, a starter config and a test project alike. The run leaves the list as it is and says nothing of it.
- **A command in any brand takes out the line of such a folder**, even where that brand's own line is right. A line whose folder is gone goes in the same write; any omega command in that brand brings it back.
- `OMEGA_HOME` moves the home, which is how the test lanes keep fixtures out of a developer's real list.

### A brand in two folders

- **A line keeps its folder for as long as that folder still holds the brand**, so a copy, a second clone or a git worktree never takes it. The other brands of a company go on reading the right config, keys and files.
- A run in the other folder says so once, with both paths, and goes on. A copy may build, test and deploy:

```
Brand acme is in two folders on this machine. brands.json keeps /work/acme; this run is in /work/acme-copy. To use this one, delete or rename the other, then run any omega verb here.
```

- omega cannot know which of the two is the copy. Where a copy ran first, the real folder gets this line, and it says how to put it right.
- A copy reads its own files, and its company's from the folder the company's line names. A copy of the company brand itself reads the `company/` folder inside the copy.
- **To move a brand**: move the folder, then run any omega verb in the new place. Where you copied it instead, delete or rename the old folder, or delete the brand's line in `~/.omega/brands.json`, then run any omega verb in the new one.
- A `config/omega.json5` that cannot be read right now counts as holding the brand, so a typing mistake hands the line to nobody.

#### A copy in the temp folder

- **A run in the temp folder writes no line in the real list and prints nothing about it.** So whoever tries something out in a copy leaves no brand behind.
- **A list that lies in the temp folder itself takes every line**, as each test's own does. There two copies of one brand follow the rule above: the first one stays.
- A company and its brands that all lie in the temp folder find each other only through such a list: set `OMEGA_HOME` to a folder in there too.
- A copy anywhere else, in a `.temp` folder of a repo say, is a folder like any other and gets a line until it is gone.
- The temp folder is the one Node names (`os.tmpdir()`). Off Windows it is also `/tmp`, `/var/tmp` and `/var/folders`.
- A folder is judged by its real path, so a link in the temp folder to a folder outside counts as outside.

### What a run says of the company

Every manage run states the answer in its header, always: membership is a fact of the brand, and "none" is an answer:

```
  Company:  itw-creative-works (/Users/you/.../itw-creative-works-omega)
  Company:  itw-creative-works (not on this machine)
  Company:  none
```

A company that is not on this machine also prints ONE line per run and keeps going with no company layer:

```
Company itw-creative-works is not on this machine: inheritance off. Clone it and run any omega verb inside it once.
```

- A company whose line names a folder that is gone, or that holds no `config/omega.json5`, prints one line too. The run goes on with the name and the address the line holds, and reads a `company/` folder that is still there:

```
Company itw-creative-works is no longer at /work/itw: its config and keys can be missing. Run any omega verb inside it once, where it is now.
```

## Off-laptop: the machine that dispatches resolves, the runner receives

- No runner ever reads `company/`. A deploy resolves the company on the developer's machine and writes a generated pair beside the brand config, which the mirror push carries and then removes:

```
config/company-resolved.json5    // { config: <the company layer>, company: { id, name, url, images, credit, cloud: { config }, webhooks } }
config/company-resolved/         // the company's themes/, assets/logo/brandmark.svg and backend code, and nothing else of its tree
```

- On the runner that folder IS the company tree (`resolveCompany().dir`), so a shared theme, mark or backend file resolves there through the same lookup and the live site matches the local build.
- Of the [backend code](#backend-code) it holds the four folders of each target the brand has. A backend used alone gets those kept for `backend`. An `.env` or `.env.*` in any carried folder stays home.
- The company brand's own repo holds `company/`, so its own deploy also carries each file of it that git does not ignore.

The loader reads it when the registry has no line, so a runner gets exactly what the dispatching machine resolved (it is `config/company-resolved.json5`, beside the brand config, because every brand ignores `.omega/` whole and git cannot re-include a path under an excluded directory). The env half needs nothing: the deploy precheck's secrets push sends the COMPOSED target env (company, then brand, then target) as that repo's own secrets, so the company's `.env` values are already there.

## Extending it later

The resolver is the only seam (Ian: "is it easily extendible"). Swapping where `root` and `file()` come from (a fetched parent backend, a secret store, multi-level chains) touches no consumer.
