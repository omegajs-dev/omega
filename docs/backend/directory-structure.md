# Directory Structure

## @omega.js/backend Library (this repo)

```
src/
  omega/
    index.js                          # The Omega class and its one instance (initialize, function wiring)
    context.js                        # Context: the ctx every route, event and cron job receives
    context/                          # Its concerns: logging, respond/redirect/report, authenticate, parse, client-info
    pipeline.js                       # The request pipeline: one ordered list of named steps
    router.js                         # omega_api dispatch: MCP, a route of the brand's company, else the framework's route
    framework-dirs.js                 # The framework's own routes/, schemas/ and jobs/ paths, and which routes are the company's (pipeline, router, server, MCP tools, background jobs, the build)
    events.js                         # The event dispatcher (every trigger, omega.events.run())
    cron.js                           # The cron runner (framework jobs, then the consumer's hooks/cron/)
    server.js                         # Custom-server mode (projectType 'custom')
    services/                         # One class per service
      utilities.js                    # omega.utilities: batch operations, a list's page, one record or a 404, randomId, slugify, sanitize, trim
      storage.js                      # omega.storage({ name }): local JSON storage (lowdb)
      user.js                         # The User id generators
      usage.js                        # ctx.usage: the counted-feature gate
      analytics.js                    # ctx.analytics: GA4 integration
      jobs.js                         # ctx.jobs: starts a background job
      metadata.js                     # ctx.metadata(): timestamps and tags
      settings.js                     # Schema loading and validation into ctx.data
    helpers/
      schema.js                       # The one schema adapter (declaration to zod)
      account.js                      # @omega.js/account (User) for the backend
      address.js                      # IP addresses: whether a text is one, and the network it counts by
      log-redaction.js                # Hides credentials and people in a log line
      resolved-config.js              # config.resolved.*
      guards.js                       # requireAdmin(): the 401 and the 403 of an admin's route
      web-target.js                   # Which website a request means, and the two calls that open it
      site-files/                     # A website's files: the repo on GitHub, or the folder on this computer
      post-files.js                   # What a post's file says: date, slug, front matter, body, and which pictures it shows
      post-address.js                 # Who has an address of a website's blog, and what a writer may do with it
      firestore-json.js               # A document as JSON and back: a time, a place, a link, bytes and a vector keep their kind
    libraries/
      env.js                          # The one env reader
      look-up.js                      # lookUp(): who calls, a 503 when it fails. accountByEmail(): the account behind an address, which rejects
      auth-user.js                    # The auth user behind a uid, and the claims of a sign-in token
      user-doc.js                     # The one writer of an account's base record
      create-account.js               # omega.createAccount()
      confirm-address.js              # The link that confirms an address, by mail
      take-job.js                     # The claim on a job a trigger runs, so two events run it once
      background-job.js               # A background job from its start to its end: runJob(), failJob(), its parts
      job-files.js                    # The files of a background job, in the project's storage
      bucket.js                       # The project's storage bucket, and what is said when there is none
      existing-doc.js                 # updateExisting(), mergeExisting(): a write that brings no deleted document back
      sessions.js                     # A person's open sessions, in the rooms a brand's own app writes into
      person/                         # A person's data (personal-data.md)
        records.js                    # The one search: whose `owner` they are, and what else names them
        may-end.js                    # Whether an account may end: its plans and its checkouts
        deletion-request.js           # A deletion that waits: asking, holding and keeping
        deletion-mails.js             # The three mails of a deletion
        send-email.js                 # How a mail about a deletion or a data request goes out
        data-request.js               # cancelRequests(): how an open data request ends
        end-account.js                # endAccount(): the sessions, the job, the sign-in, the mail
        erase.js                      # erasePerson(): what goes and what stays without them
        deletion-job.js               # The job of a deleted account, users-deletions/{uid}
        goodbye.js                    # The mailing lists, the referrer's list, the conversion, the on-delete hook
        copy.js                       # writeCopy(): their data as one JSON object, page by page
        files.js                      # Their folder in the storage, the file of a copy, the link to it
      in-time.js                      # inTime(): a piece of work whose answer is waited for, up to a limit
      signup/                         # The slow work of a sign-up, one file per part
      email/                          # Transactional and marketing email
      ai/                             # OpenAI and Anthropic, and the reader of a reply in parts (ai-library.md)
      analytics/                      # Server-side conversion delivery
        conversions.js                # The one send path (GA4 MP, Meta CAPI, TikTok Events API)
        match-data.js                 # Attribution + identity: one match table per platform
        signup.js                     # The server half of sign_up (a part of the sign-up's job)
      payment/                        # Shared payment utilities
        order-id.js                   # Order ID generation (XXXX-XXXX-XXXX)
        order-summary.js              # What a buyer and an admin may see of an order
        money.js                      # The brand's currency, and a stored sum as a text or a decimal
        products.js                   # The product a payment names, and what was charged for it
        discount-codes.js             # The codes, and what one leaves of a first charge
        winback.js                    # The save offer, as a discount
        live-subscription.js          # One plan as its payment service has it now
        fetch-service.js              # The one fetch of PayPal, Chargebee and Coinbase, with its time limit
        providers/                   # Payment provider libraries
          stripe.js                   # Stripe SDK init, fetchResource, toUnified*, resolvePriceId
          paypal.js                   # PayPal fetchResource, toUnified* (custom_id parsing)
          test.js                     # Test provider (delegates to Stripe shapes)
    events/                             # All event-driven code
      auth/                             # Auth event handlers (hookable)
        before-create.js                # Disposable email blocking + IP rate limiting
        before-signin.js                # Runs the brand's hook, nothing else
        on-create.js                    # The account's base record
        on-delete.js                    # Says the goodbye, then starts the deletion's job
        utils.js                        # Shared utilities (runAuthHook, resolveSignupLimit)
      cron/                             # Cron schedules and their jobs
        daily.js                        # Daily cron entry point
        daily/{job}.js                  # Individual daily cron jobs (incl. trial-lapse-sweep.js, expire-paypal-cancellations.js, prune-jobs.js, data-requests.js, waiting-deletions.js)
        frequent.js                     # Frequent cron entry point
        frequent/{job}.js               # Individual frequent cron jobs (incl. sweep-jobs.js)
        helpers/                        # The jobs' helpers: every file in a schedule's folder runs as a job
      firestore/                        # Firestore triggers
        users-signups/on-write.js       # Runs the parts of a sign-up's job
        users-deletions/on-write.js     # Deletes all that a gone account left, and looks a second time
        background-jobs/on-write.js     # Runs a background job
        payments-webhooks/              # Webhook processing pipeline
          on-write.js                   # Orchestrator: fetch→transform→transition→write
          analytics.js                  # Payment analytics tracking (GA4, Meta, TikTok)
          customer-name.js              # The buyer's name, out of what the payment service sent
          report-turned-off.js          # A payment that came in for an account that is turned off
          transitions/                  # State transition detection + handlers
            index.js                    # Transition detection logic
            send-email.js               # Shared email helper for handlers
            subscription/               # Subscription transition handlers
            one-time/                   # One-time payment transition handlers
    jobs/                             # omega's own background jobs
      data-copy.js                    # The copy of a person's data, for a data request that has waited
    routes/                           # Built-in routes
      background-jobs/post.js         # POST /background-jobs - start a background job from a page
      user/
        activity/post.js              # POST /user/activity - the browser's part of a sign-up
        confirm-address/post.js       # POST /user/confirm-address - mail the confirm link
      admin/
        users/get.js                  # GET /admin/users - list the accounts, or read one
        users/post.js                 # POST /admin/users - make an account for somebody
        users/put.js                  # PUT /admin/users - change its sign-in, plan, end date or roles
        firestore/                    # The raw database routes: get, post, delete, query/post
        repo/content/                 # /admin/repo/content - read, write or delete one file of a website
        posts/                        # /admin/posts - Blog posts via GitHub
          get.js                      # GET /admin/posts - List the posts, or read one by its path
          post.js                     # POST /admin/posts - Make a post, its pictures stored beside it
          put.js                      # PUT /admin/posts - Change what is sent of a post, its pictures included
          delete.js                   # DELETE /admin/posts - Delete a post and its pictures
          store-pictures.js           # storePictures(): downloads, shrinks and names the pictures of a create and an edit
          others-pictures.js          # unneededPictures(): which pictures no other post needs
          remove-post.js              # removePost(): what the delete takes away on each branch
          render-post.js              # renderPost() fills templates/post.html, editFrontMatter() changes one value in it
          templates/
            post.html                 # Post frontmatter template
      marketing/
        contacts/                     # /marketing/contacts - look an address up, add, sync or remove it
      payments/
        orders/get.js                 # GET /payments/orders - list every order, or read one, for an admin
        intent/                       # POST /payments/intent
          post.js                     # Intent creation orchestrator
          providers/                 # Per-provider intent creators
            stripe.js                 # Stripe Checkout Session creation
            paypal.js                 # PayPal subscription + one-time order creation
            test.js                   # Test provider (auto-fires webhooks)
        webhook/                      # POST /payments/webhook
          post.js                     # Webhook ingestion + Firestore write
          providers/                 # Per-provider webhook parsers
            stripe.js                 # Stripe event parsing + categorization
            paypal.js                 # PayPal event parsing + categorization
            test.js                   # Test provider (delegates to Stripe)
        cancel/                       # POST /payments/cancel
          _ends-now.js                # Which plans end at once, by the service's own word: a trial, and one whose payment failed
          providers/
            stripe.js                 # Stripe cancel_at_period_end, or the end at once
            paypal.js                 # PayPal subscription cancel
            test.js                   # Test cancel (writes webhook doc)
        refund/                       # POST /payments/refund (subscription or one-time by orderId)
          providers/
            stripe.js                 # Stripe refund + immediate cancel
            paypal.js                 # PayPal refund + cancel
            test.js                   # Test refund (writes webhook doc)
        uncancel/                     # POST /payments/uncancel (capability-gated; no PayPal)
          providers/                 # Per-provider cancellation withdrawal
        plan/                         # POST /payments/plan (plan/frequency switch)
          providers/                 # Per-provider plan switchers
        winback/                      # POST /payments/winback (cancel-flow save offer; capability-gated: Stripe + test)
          providers/                 # Per-provider next-cycle discounts
        portal/                       # POST /payments/portal
          providers/
            stripe.js                 # Stripe billing portal URL
            paypal.js                 # PayPal management URL
    schemas/                          # Built-in schemas
  cli/
    index.js                          # CLI entry point
    commands/                         # CLI commands
  test/
    test-accounts.js                  # The test-account door: re-exports the modules below
    account-table.js                  # The seed table: every persona group joined in seed order
    <group>-accounts.js               # The persona groups (static + one module per journey group)
    persona-*.js                      # Each persona's derived profile, subscription, usage, referrals
    account-create.js                 # Creating the personas on the emulator, each through a real sign-up
    cron-helper.js                    # emulator()'s cron.run(): runs a scheduled function
    jobs-helper.js                    # emulator()'s jobs.run(): runs a background job in the suite's own process
    account-wipe.js                   # The pre-test wipe (Firestore flush, auth clear)
    record-check.js                   # The check of the documents the suites left, by omega's field names
    order-fixtures.js                 # A persona's payments-orders record
    session-fixtures.js               # A persona's active sessions (Realtime Database)
templates/
  config/omega.json5                  # Config template
```

## Consumer Project Structure

Consumers are src-first: authored code lives in `src/`, `dist/` is staged output (gitignored, generated by `omega build`; `firebase.json` points `functions.source` + `hosting.public` at it). See [build-system.md](build-system.md).

```
package.json                          # THE target manifest: scripts + runtime deps
.env                                  # Secrets (gitignored; D15 cascade)
.nvmrc                                # Toolchain Node (standalone only, written by omega;
                                      # a brand has one, at its root)
config/omega.json5                    # Local config (standalone only — brand targets carry none)
service-account.json                  # Firebase SA (standalone only — brand targets
                                      # keep it in the brand's .omega/secrets/)
src/
  index.js                            # initialize() + custom functions; exports omega.functions
  routes/
    {endpoint}/
      index.js                        # All methods handler
      get.js                          # GET handler
      post.js                         # POST handler
  schemas/
    {endpoint}/
      index.js                        # Schema definition
    jobs/{name}/post.js               # What a page may send to the background job {name}
  jobs/
    {name}.js                         # A background job: work that takes longer than a
                                      # request may (background-jobs.md)
  events/
    {name}.js                         # OPTIONAL: handlers a custom trigger runs
                                      # through omega.events.run('{name}', payload)
  hooks/
    auth/
      before-create.js                # Custom pre-signup checks (can block)
      before-signin.js                # Custom pre-signin checks (can block)
      on-create.js                    # Once the account exists (non-blocking)
      on-signup.js                    # Once the person agreed and the sign-up is done
      on-delete.js                    # Once the account is gone, before its documents go (non-blocking)
    cron/
      daily/
        {job}.js                      # Custom daily jobs (async fn taking
                                      # { ctx, omega, context }; see routes.md)
  payment-providers/
    {productId}.js                    # OPTIONAL: per-product handler that
                                      # POST /omega/admin/payment loads off
                                      # omega.cwd (the STAGED copy). An ES
                                      # module whose default export is a CLASS
                                      # (export default class); the route
                                      # constructs it, sets .omega, and awaits
                                      # .process(data). {productId} is [a-z0-9-]
  public/                             # OPTIONAL: hosting boilerplate overrides
test/                                 # Project tests
firebase.json  .firebaserc           # Firebase project config
firestore.rules  database.rules.json  # Security rules (firestore.rules is YOUR
                                      # source — compiled into dist/, see
                                      # build-system.md)
dist/                                 # GENERATED — never edit (staged by omega build)
```
