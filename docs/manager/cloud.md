# The cloud service — the brand's Firebase/GCP project

The `cloud` service (Firebase provider) reconciles the brand's cloud project to `cloud: {}` in
`config/omega.json5`: billing, the required Google Cloud APIs, project identity, the OAuth
consent screen, the Admin SDK service account and its key, the Hosting `api.{domain}` custom
domains, Firestore, the Realtime Database, Authentication, Storage, Cloud Functions readiness,
Cloud Messaging, and the web SDK config. It runs fifth — after the zone exists, before
everything that depends on a backend.

## What it reconciles

| Operation | What it does |
|---|---|
| `billing` | The Blaze plan. `cloud.billingAccount` set → linked; `false` → the user chose Spark, silently; missing → an interactive run picks from the accounts the authed user can see (or creates one) and saves the answer for every brand of the company ([company.md](company.md#where-an-answer-is-saved)). |
| `services` | The required Google Cloud APIs (`REQUIRED_SERVICES` in `ensure/services.js`; serviceusage first, for the Firebase CLI), the rights of Google's compute, Pub/Sub and Eventarc accounts ([below](#the-rights-a-functions-deploy-needs)), and [the store of the functions' images](#the-store-of-the-functions-images). It reads first, so a converged project is written nothing. |
| `project-settings` | The GCP display name matches `brand.name`, and a web app named "Web App" exists. Diffed before writing. |
| `organization` | Where the project sits, compared with the organization `cloud.organizationId` names, on every run. A project in none moves only on a person's yes ([below](#the-organization-a-project-sits-in)). |
| `oauth-consent` | The OAuth consent screen (IAP brand): application title, support email, and the AUDIENCE (below). |
| `service-account` | The project's Firebase Admin account, which deploys the functions and which they run as: made where it is missing, its rights granted ([below](#the-rights-a-functions-deploy-needs)), its key downloaded. Every IAM grant diffs the policy first. |
| `hosting` | The default hosting site gets `api.{domain}`: ONE api domain, shared by every web target the brand runs ([#588](https://github.com/omegajs-dev/omega/issues/588)); DNS is written through Cloudflare. The main domain is NOT added: the website hosts on GitHub Pages. |
| `edge-key` | Runs the edge service's step for [the edge key](edge.md#the-edge-key) once more, unless it ended well in this walk, since `hosting` has just put the API behind Cloudflare. It does nothing with no Cloudflare token, or for a brand that can have no key. |
| `firestore` | The Firestore database (nam5 US multi-region) with Point-in-Time Recovery. |
| `database` | The default Realtime Database instance (`{projectId}-default-rtdb`, us-central1). |
| `authentication` | Identity Platform, email/password sign-in, email-enumeration privacy, [Google's own account deletion off](#an-account-is-deleted-by-the-backend-alone), anonymous auto-delete, the password policy and the authorized domains, all diffed via Identity Toolkit, plus [the sign-in providers](#the-sign-in-providers). |
| `storage` | The default storage bucket, created and linked. |
| `functions` | A read-only check that every API of the `services` step's one list is on. |
| `cloud-messaging` | The FCM API plus a VAPID key pair — the PUBLIC half to `cloud.messaging.vapidKey`, the private half to `VAPID_PRIVATE_KEY` in the brand `.env`. |
| `sdk-config` | The live web SDK config, diffed against `cloud.config` in omega.json5, written back key by key. |

## Config

- `cloud.enabled: false` (or `cloud: false`): skip.
- `brand.url`: none skips the service, and so does one on a default Pages host (`*.github.io`,
  the address an unset `brand.url` resolves to, [config.md](../shared/config.md)), with
  `brand.url is the hosting provider's default address (<host>): no domain to manage`: authDomain and `api.<domain>` need a domain
  the brand owns.
- `cloud.config.projectId` — the ONE home of the project id
  ([#23](https://github.com/omegajs-dev/omega/issues/23)). Missing → an interactive run
  offers the selection/creation flow and lands it in omega.json5; otherwise the service skips.
  - A new project is made in two steps, the Google project and then Firebase on it. The id, and the organization picked for it, are saved only once Firebase is on the project.
  - If Google refuses Firebase, the next run asks again, and for the same id it adds Firebase to the project Google already made.
- `cloud.config.*` — the SDK keys (`apiKey`, `authDomain`, `databaseURL`, `projectId`,
  `storageBucket`, `messagingSenderId`, `appId`, `measurementId`), owned by `sdk-config`.
- `cloud.billingAccount`, `cloud.organizationId`: both tri-state
  ([#33](https://github.com/omegajs-dev/omega/issues/33)): a value, `false` for a deliberate
  opt-out, or missing to be asked once.
  - A value answered at the question is saved in the company's config, and a `false` in the brand's ([company.md](company.md#where-an-answer-is-saved)).
  - `cloud.organizationId` is asked for while a project is made. From then on every run compares it with where the project sits ([below](#the-organization-a-project-sits-in)).
- `cloud.supportEmail` — the consent screen's support address.
- `cloud.oauthRedirectsConfigured` — the one-time confirm that the OAuth client's redirect
  URIs are set (there is no API for them).
- `cloud.consentAudience: false` — the tri-state opt-out
  ([#33](https://github.com/omegajs-dev/omega/issues/33)) for the audience stopper below: the brand
  accepts an org-only sign-in, so only that step goes quiet — every other cloud operation still runs.
- `cloud.messaging.vapidKey` — the public web-push key.
- `cloud.shared: true` — the project is shared by several brands, so only the per-brand
  operations run (`service-account`, `sdk-config`): one brand never rewrites a shared
  project's settings. The DEPLOY lane honors the same key
  ([#882](https://github.com/omegajs-dev/omega/issues/882)): the backend deploy quits with
  one line and exit 0 on every lane, so a shared project is never deployed into
  ([deploys.md](../shared/deploys.md)). The schema's `false` default is no answer, so while neither
  the brand's `config/omega.json5` nor its company's holds the key the walk asks once (default No) and
  lands the answer in the brand either way; a headless or dry run prints the one line naming
  `cloud.shared` instead.

**Credentials**: `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` in the brand's or its company's `.env`; pasted at the question, both are saved in the company's. The first run prints an auth URL.

- **One Google sign-in serves every brand of a company.** It is `.omega/auth/google-tokens.json`: the brand's own file when it has one, else its company's ([company.md](company.md)). Its row in the env schema, `GOOGLE_SIGN_IN`, says where it is kept and which permissions it needs ([config.md](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission)).
  - A new sign-in is saved in the company's folder, or in the brand's when it has no company on this machine. A refreshed one goes back to the file it was read from.
  - The file is written whole or not at all, `0600` in a `0700` folder. A folder of that name counts as no sign-in.
  - It holds the permissions Google gave, not the ones omega asked for, so a box left empty is noticed. A box found empty while the sign-in is renewed is in that run's summary when nobody signs in again.
  - A service asks for a new sign-in only when one of its own permissions is missing, and once in a run. After that its calls go out with what Google gave, and a refused one names the permission.
  - A brand's own copy wins even when it lacks a permission omega needs, so that brand is asked again. Delete the copy to use the company's.
  - When Google refuses to refresh a sign-in, the run gives Google's own reason and the file: `Token refresh failed, need to re-authenticate: Google answered invalid_client, "The OAuth client was not found." (sign-in file: <file>)`. It says that deleting the brand's own copy uses the company's when the company holds one.
- **With either key missing the sign-in stops and Google is not called**, even while a saved sign-in is still good: `Google sign-in stopped, Google was not called: no GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET in the .env of <brand folder> or <company folder>.` It holds for every service that signs in to Google.
- **A sign-in works only with the Google app that made it.** A brand with a `GOOGLE_CLIENT_ID` of its own keeps a sign-in of its own: put an empty file at `.omega/auth/google-tokens.json` in that brand before its first one, or it is saved over the company's.

## The rights a functions deploy needs

- A deploy from GitHub signs in as the project's Firebase Admin account. Your own login is the project's owner, which hides each of these gaps on a laptop:

| Whose right | On what | Roles | For |
|---|---|---|---|
| The Firebase Admin account | the project | `firebase.admin`, `firebaseauth.admin`, `datastore.owner` | The backend's own work |
| the same | the project | `serviceusage.serviceUsageAdmin` | Every functions deploy asks Google for two of its service accounts |
| the same | the project | `cloudscheduler.admin` | A scheduled function's job |
| the same | the project | `pubsub.editor` | The topic of a brand's own Pub/Sub function, which its first deploy makes |
| the same | the project | `cloudtasks.queueAdmin` | The queue of a brand's own task function: each deploy reads it, makes or updates it, and sets who may add to it |
| the same | itself, the compute account, and App Engine's where there is one | `iam.serviceAccountUser` | To deploy functions that run as it. It counts on each account's own policy alone |
| the same | itself | `iam.serviceAccountTokenCreator` | To sign the sign-in tokens of `POST /user/token` and [the link to a person's copy](../backend/personal-data.md#handing-it-out) |
| Google's compute account | the project | `storage.objectAdmin`, `cloudbuild.builds.builder`, `artifactregistry.writer`, `run.invoker`, `eventarc.eventReceiver` | To build the functions and carry their events |
| Pub/Sub's own account | the project | `iam.serviceAccountTokenCreator` | The Firebase CLI asks for it before the first function |
| the same | the project | `pubsub.serviceAgent` | Its own work. An account made on request gets no role by itself |
| Eventarc's own account | the project | `eventarc.serviceAgent` | To carry the events of sign-ups, payments and the like to the functions |

- The accounts a deploy acts as are one list, `deployActsAs()` in `@omega.js/config/runtime-accounts`. This step grants the right on each, and the backend deploy's precheck looks for it on the same ones.
- **Google's own three accounts are not there from the start.** The step asks Google for Pub/Sub's and Eventarc's, and the compute one comes with the Compute Engine API, which the step turns on.
  - All three get their roles in one write. Google refuses a role for an account that is not there, so the write is tried again for up to 10 minutes, with a terminal and without one.
  - One that is still not there warns with its name and the command that finishes it, and no later step waits for it again.
- **A new role takes some minutes to spread.** A first deploy of functions that meets it goes on by itself ([backend/index.md](../backend/index.md#a-first-deploy-that-google-is-not-ready-for)).
- **The functions run as the Firebase Admin account.** Code of a brand's own that calls another Google API runs as it too, and may need a right granted there by hand.
- **A function of your own that reacts to a file in Storage needs one more**, by hand: `pubsub.publisher` on the project, for Storage's own account. omega has no such function, and the deploy account may not give the role.

## The store of the functions' images

- Google keeps the images of the functions in a store of Artifact Registry, `gcf-artifacts` in `us-central1`. `omega manage` makes it, with a rule that deletes images older than one day.
- **A backend deploy stops before it builds when no rule clears old images there**, and names `npx omega manage --service=cloud`. The Firebase CLI would end such a deploy in failure, with the functions live already.
- A store that has a rule is left alone, one of the brand's own too, and so is one whose owner told the Firebase CLI to keep every image. A store with no rule gets the rule alone.
- **Functions of your own in another region have a store of their own there**, which omega does not look at. Give it a rule by hand: `firebase functions:artifacts:setpolicy --location <region>`.
- The name and the rule stand once, in `@omega.js/config/image-store`.

## The sign-in providers

- Which ones a brand has on is `auth.providers` in its config ([config.md](../shared/config.md#sign-in-providers-authproviders)). One Firebase project serves every website of the brand, so a provider counts as on when any of them has it on.
- **Google** is on by default. omega checks that it is enabled with an OAuth client of this very project. That client's secret stays at Google, and omega saves no copy.
  - Where it is not enabled a person turns it on, since Google has no API for it. A run in a terminal opens the console page and waits until it is on or somebody skips, then asks for the redirect addresses in the same run. Any other run warns and names the page.
  - A project number that cannot be read stops the step.
- **With Google off**, one line says so, `⊘ Google sign-in is off (auth.providers.google)`, and nothing is asked, checked or switched off in the project, which another brand may share.
- **Facebook, X and GitHub** are set up by hand in the Firebase console, since each needs an app at the provider. One line names each that is on, with the page. Until it is set up, a press on its button ends in an error.

## An account is deleted by the backend alone

- Google lets a signed-in person delete their own sign-in with the page's public key, past every check of omega's. The `authentication` step turns that off, `client.permissions.disabledUserDeletion`, and turns it off again when somebody switched it on.
- So an account ends through `DELETE /omega/user`, which asks first whether a payment service still charges the person ([when an account may end](../backend/personal-data.md#when-an-account-may-end)).
- A page that still calls Firebase's `deleteUser()` gets `auth/admin-restricted-operation`.
- The step writes that one field and leaves Google's own sign-up as it is.
- **On a live site deploy the backend and the website first**, since an older page still asks Google ([the order](../shared/breaking-changes.md#2026-12-29-an-account-ends-once-nobody-charges-for-it-1725)).
- With `cloud.shared: true` the step does not run, so the brand that owns the project sets it.

## The organization a project sits in

- The `organization` step runs right before the consent screen, since Google makes a consent screen only in a project of an organization.
- It asks Google where the project sits. A project in a folder counts as in that folder's organization.

| The project sits in | What the step does |
|---|---|
| the organization the config names | One line: `✓ Organization: Acme (123456789)`. |
| none | A run in a terminal asks: "Not now" (the default), "Move it", or "Leave it outside, don't ask again", which writes `cloud.organizationId: false` in the brand. After a move the same run goes on to the consent screen. |
| another one | A warning with both names. omega never moves a project from one organization to another. |

- **What a move means**: the organization's rules and access apply to the project from then on, and only Google's support can undo it. The question says so.
- **Only a person's yes moves a project.** `--yes` never answers this question. With no terminal the move is listed among the steps that need a person, and a dry run says what it would ask.
- **`false` in a brand whose company names an organization** prints one line that names the brand's file: delete the line there to follow the company. Google is not asked.
- **Nothing set, or `false` with nothing at the company**: nothing is read and nothing is said. A `cloud.shared: true` project skips the step.
- **A read Google refuses or does not answer costs one warning, and asks nothing.**
- **A move Google refuses fails the step, and the run goes on.** The line gives Google's reason and what the account needs: Project IAM Admin on the project and Project Creator on the organization.
- A move Google has not finished ends as a warning that names `npx omega manage --service=cloud`: that run reads where the project sits. A connection lost while Google moves it reads the same way, never as a refusal.

## The consent screen's audience — a manage-time STOPPER

An Internal consent screen admits only the owning org's Workspace users — `Error 403: org_internal` for
every Gmail account — and **Google gives no API write for the audience**
([#667](https://github.com/omegajs-dev/omega/issues/667), proven live): the PATCH is a 404 (the method
does not exist), `orgInternalOnly` is output-only on create, an API-made brand is born Internal always, and
brand creation itself is org-only. So `oauth-consent` READS the audience and stops on it instead of
attempting a write that cannot exist:

- **External** — a `✓` line, no prompt, no poll.
- **Internal, interactive** — the uniform three-outcome gate: **Yes** opens
  [the audience page](https://console.cloud.google.com/auth/audience) behind the ENTER gate and polls the
  brand read until `orgInternalOnly` flips (the [#662](https://github.com/omegajs-dev/omega/issues/662)
  one-walk-finishes-the-job wait, so the flip lands in THIS run); **Skip for now** — and `s` at the poll —
  warns with the console URL and asks again next run; **Disable** lands `cloud.consentAudience: false` and
  nothing ever asks again (later runs print a dim `⊘` line).
- **Internal, where the brand sends nobody to Google**: Google sign-in is off, and no website and no backend has `connections.google` on. One line says so, and the audience is left as it is.
- **Internal, non-interactive** (CI, a piped `omega dev` boot) — the warn plus the console URL, `status:
  warned`. A dry run plans the stopper and touches nothing.

Creating the screen is org-only too: on a project that belongs to no organization the create answers
400 "Project must belong to an organization". The screen then waits: the step ends as a warning that
names that cause and the console consent URL.

- The [`organization` step](#the-organization-a-project-sits-in) offers to move such a project.

## The branding page — a NAMED manual step

The consent screen's **branding** extras (logo, home/privacy/terms links, authorized domains) have no API
at all, so nothing here can reconcile them. Per the automation ruling
([#693](https://github.com/omegajs-dev/omega/issues/693)) what cannot be automated gets NAMED, so
`oauth-consent` prints
[the branding page](https://console.cloud.google.com/auth/branding) with its one-line checklist
([#696](https://github.com/omegajs-dev/omega/issues/696)): links and authorized domains are safe to
change anytime, while uploading a LOGO starts Google's verification review for External apps. It is a
named step, not a warning — the run's status never changes for it.

## Gotchas

- **A `demo-*` project is emulator-only** by Firebase's own convention, so there is no real
  cloud to reconcile and the service skips. Found live: an offline brand's `demo-` id sent the
  ensure at real Google APIs, 403'd, and killed the whole boot.
- **The service-account key is shown ONCE.** Google never re-serves it, so its ONE home is the
  brand's gitignored `.omega/secrets/service-account.json`; the backend's stage step carries it
  into the staged `dist/` tree.
- **On the free plan some parts wait.** Google refuses them for want of billing: an API, the Firestore database and its recovery, the Realtime Database, sign-in, the storage bucket.
  - Each one warns and names the Blaze plan (`cloud.billingAccount`), so a brand that chose Spark keeps a run that exits 0.
  - The deploy roles of the compute service account wait too: Google makes that account with the APIs of the paid plan. Eventarc's account and the image store are passed over, since their APIs are off.
  - Nobody waits for what the paid plan alone brings.
- **Google says no in two ways, and its reason tells which.**
  - `ACCESS_TOKEN_SCOPE_INSUFFICIENT`: the sign-in was never given that permission. The run names it ([how](index.md#when-a-key-or-a-sign-in-lacks-a-permission)) and gives no role, since a role does not help there.
  - `IAM_PERMISSION_DENIED`, or no reason: this person has no role on the project. The run names the account and how to give it one.
  - Any other reason keeps Google's own words. With an API that is off, omega gives no role either.
- **Access self-heals before any operation runs.** A manage identity with no role on the project gets one through a local `gcloud` account that can give it, then the probe re-runs through a short IAM-propagation window.
  - Owner is tried first, then editor + firebase.admin, since a project outside an organization takes a new owner only by a console invitation.
  - It is one change, under `setup`: `✓ Done: give <account> a role on the project <id>`. A dry run only names it.
  - When no account can give the role, the service fails with Google's refusal, and the run goes on.
- **A new Firebase Admin account does not show at once.** Its rights and its key are asked for again for up to 10 minutes. When it does not show in time the step warns with its command, and asks for no other right and no key.
- **A read of an account's rights that fails ends the step.** That Google does not show the account is no failure.
- **An organization can forbid service-account keys.** The key then waits: the step warns and names the page to download one by hand.
- **The wait for the API domain** goes on until Firebase has seen its DNS records, up to 30 minutes, with a terminal and without one, in an active zone alone. In any other zone the step warns with its command.
  - Where omega has no zone to write the records in, a run in a terminal waits for the person who types them.
  - A refused DNS record ends the wait, since the domain cannot verify without it.
- **One failed look does not end a wait.** While the run waits for DNS or for the consent screen, the next look asks again.
- **`supportEmail` must be an address the AUTHORIZING USER owns** (their own, or a Google Group
  they manage) — anything else is "Request contains an invalid argument". The default is the
  authenticated user's own email.
- **Google sign-in's OAuth client cannot be created programmatically**, and its redirect URIs
  have no API either: instructions plus an interactive confirm, stamped in config.
- **`authDomain` is the BRAND host** (Ian's ruling 2026-07-23): a first-party authDomain keeps
  `signInWithRedirect` working under storage partitioning, and the site self-hosts Firebase's
  `/__/auth/*` helper files at build time.
- **An API that was just turned on can refuse the next call for a while.** A call refused for an API
  this very run turned on is asked again, for up to 10 minutes. An API that nobody turned on is refused at once.
  - After those 10 minutes, or in a run that does not wait, the step ends as a warning that names its command. A later step that needs the same API does not wait for it again.
  - The `functions` check reads the list of APIs once. One that is still missing there warns, with the command.
- **The API-domain TLS gate**: why a subdomain project's `api.` host stays DNS-only, and what the paid Cloudflare add-on changes, is in [edge.md](edge.md#gotcha-a-subdomain-projects-api-host-stays-dns-only-so-it-gets-no-cloudflare-geo-headers).
  - With a token that may not read certificates, a proxied record of such a host stays as it is. The step warns and names the permission, `Zone > SSL and Certificates > Edit`.
