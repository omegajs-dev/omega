# Page frontmatter — every key, by family

What a page (or a layout, or a collection document) may put between its `---`
fences, and what each key drives — with the page-only guards called out where
they are page-only. Ratified by Ian on 2026-08-26
([#607](https://github.com/omegajs-dev/omega/issues/607)).

The whole contract in one line: **frontmatter is page machinery and page
overrides — never page content.** Content lives in the body, as `{% section %}`
calls ([sections.md](sections.md)). A key outside the families below is content
in frontmatter, a lane that does not exist: the build strips it from the
cascade with a warning and sections never see it.

The engine's allow-list is `PAGE_FRONTMATTER_ALLOW` in
[engine.js](../../packages/web/src/engine.js); `test/scaffold/example-page.test.js`
pins the scaffolded walkthrough against it, so this page and that file can
never drift from the code.

## The three namespaces a template reads

| Namespace | What it is |
|---|---|
| `resolved.config.*` | the WHOLE brand config for this target, with this page's `config:` block merged over it |
| `resolved.meta.*` | the page's meta walk: page `meta:` → layout `meta:` → `brand.name` / `brand.description` |
| `site.*` | BUILD FACTS only (collections, the build stamp, the curated targets view) — never config |

Root `config:` / `meta:` in frontmatter are the page's own INPUT; `resolved.*`
is the OUTPUT after global, layout and page. Details:
[index.md](index.md).

## `config:` — omega.json5, overridden for this page

Everything from the brand's `config/omega.json5` that this page wants
different, merged over the resolved config for this page alone
([docs/shared/config.md](../shared/config.md)):

```yaml
---
layout: frontend/core/base
permalink: /quiet
config:
  inbound:
    chat:
      providers:
        chatsy:
          enabled: false
---
```

- A page turns off a whole section or one provider with `false`: `config: { monitoring: false }`, or `config: { payment: { providers: { stripe: false } } }`.
- The page is then given that section without it, and an empty one when nothing is left. The site's own never stands in.

The rule runs BOTH ways, and both directions fail the build naming the file and
the key:

- **In the config file means under `config:`.** A config section restated BARE
  (`theme:` at the top level of frontmatter) is a build ERROR — it would look
  like an override and reach nothing. `omega migrate`'s `config-parent` rule
  moves a legacy page's bare sections.
- **Not in the config file means not allowed under `config:`.** A key under
  `config:` that no omega.json5 section answers to (`config: { headline: … }`)
  is a build ERROR — it merges into `resolved.config` and nothing reads it.

- **Who may see a page is written under `config.client.auth`**, as below, and nothing reads it anywhere else.
  - A page that says it bare as `auth:`, or as `config: { auth: … }`, would be open to everybody, so both are a build ERROR. `omega migrate` leaves them as they are: move them by hand.
  - `config: { auth: { providers: … } }` is something else, the ways to sign in on this page ([config.md](../shared/config.md#sign-in-providers-authproviders)).
- **`omega migrate` leaves a document's head as it is, and data of a page's own** under a section's name, `features` in `<page>.11tydata.json` say ([whose a name is](index.md#what-omega-migrate-leaves-alone)).

```yaml
config:
  client:
    auth:
      config:
        policy: authenticated
```

The two directions do not cover the same files: the bare-restate direction runs
on real PAGES only (files under `pages/`), so a collection document — whose
frontmatter IS the document, and which may legitimately name a field after a
config section — gets the stray-key direction alone, over its `config:` block.

A `config:` block that is not a MAP of sections at all (the empty key `config:`,
a list, a scalar) is a build ERROR on every template that carries frontmatter:
any other shape REPLACES the merged config for that page instead of merging over
it, and every `resolved.config.*` read on it would render empty.

A brand section with no schema rule YET is still config: the check is "the
schema declares it, or this brand's own omega.json5 carries it".

Two `theme` keys are page switches the app shell honours per page
(`backend/core/base.html`): `config: { theme: { sidebar: { enabled: false } } }`
drops the rail and its topbar toggles, and `theme.topbar.enabled: false` drops
the topbar. The shell-chrome contract behind them:
[docs/shared/theming.md](../shared/theming.md) § classy v2 (the app chrome
paragraph, [#740](https://github.com/omegajs-dev/omega/issues/740)).

### A page that asks nothing about notifications

- A page with something waiting for the person says so with the lines below, and no question about notifications comes by itself there. The next page without them does, and after a sign-in it asks at once, but for one that led to `/token` ([when a person is asked](../client/modules.md#when-a-person-is-asked)).

```yaml
config:
  client:
    pushNotifications:
      config:
        autoRequest: 0
```

- omega's own carry them: `/signin`, `/signup`, `/reset`, `/token`, `/agree`, `/app`, `/connections/callback`, the checkout, the receipt and every redirect. Write them on a sign-in page, a checkout or a launcher of your own.
- Such a page can still ask by its own call of `omega.notifications.ask()`. The receipt does it as omega's own, `ask({ automatic: true })`, once the purchase is confirmed.
- Never `enabled: false` for this: it also stops the page from showing a push that arrives while it is open.
- Where the brand turned notifications off, these lines do not turn them on ([config.md](../shared/config.md#resolution)).

## `meta:` — the page's `<head>`

Page frontmatter is the ONLY home of meta (Ian 2026-08-26: meta never exists in
two places). omega.json5 declares no `meta` section, so a config still
carrying one fails the strict load, and `omega migrate` names the move. The site-wide default is
`brand.name` / `brand.description`, which `core/_includes/core/head.html` falls
back to when nothing sets a value.

| Key | Drives |
|---|---|
| `title` | `<title>` + `og:title`. Unset → `brand.name` |
| `description` | the description meta + `og:description`. Unset → `brand.description` |
| `image` | `og:image` / `twitter:image`. Unset → `brand.images.social`, then `brand.images.brandmark` |
| `keywords` | the keywords meta (comma-separated). Unset emits none |
| `index` | `false` marks the page `noindex` AND drops it from `sitemap.xml`, `pages.json` and the Pages and Posts sections of `llms.txt`: ONE decision, every signal ([#564](https://github.com/omegajs-dev/omega/issues/564)). The site-wide default is the SAME key one level up, `targets.web.meta.index` in omega.json5 (Ian's same-name ruling 2026-09-09): its literal `false` seeds every page, and this key still wins BOTH directions, so `true` here indexes one page of an otherwise dark site. A dark site's `llms.txt` keeps its brand summary and links nothing, its Social and Downloads sections included. There is no separate sitemap opt-out: the sitemap follows this flag |
| `viewport` | overrides the framework viewport meta |
| `referrer` | overrides the framework referrer policy meta |
| `twitter_card` | the card type (`summary_large_image` by default) |
| `og_image_width` / `og_image_height` | the og image dimensions (1200 × 630 by default) |
| `breadcrumb` | the breadcrumb label the legal/blueprint layouts render |

Values may carry Liquid (`title: "About - {{ resolved.config.brand.name }}"`).
One exception: a `meta:` value may not read the walk it feeds
(`{{ resolved.meta.title }}` inside `meta:`) — the page ships the literal
`{{ … }}`; `omega migrate` DROPS such a read, key and all, because absence
already falls through to the brand default
([#671](https://github.com/omegajs-dev/omega/issues/671)).

## Page mechanics

The plumbing Eleventy itself reads. Filtered before the meta-only guard runs,
so these are legal on any page.

| Key | Drives |
|---|---|
| `layout` | which layout renders the page chrome (a plain layered name — `frontend/core/base`) |
| `permalink` | the URL, when it is not the file path |
| `tags` | Eleventy collection membership (a document under `_<collection>/` is tagged by directory automatically) |
| `pagination` | Eleventy pagination (`data`, `size`, `alias`) — the alias binds per page in `resolved` |
| `templateEngineOverride` | the template engine, when it should not be inferred from the extension |
| `eleventyExcludeFromCollections` | keeps the page out of `collections.*` (paginated defaults carry it literally) |

## Layout machinery

Shipped contracts a page configures the same way a layout does.

| Key | Drives |
|---|---|
| `schema` | JSON-LD blocks in `core/foot.html`: `schema.software_application.{enabled, name, description, application_category, operating_system, price, price_currency, features, hash_seed}`, `schema.faq_page.{enabled, items}`, and `schema.product.{enabled, name, description, price}`, the Product with its Offer that the pricing layout switches on: `name` falls back to `brand.name`, `description` to `meta.description`, `price` to `pricing.lowestUnitAmount` written as a decimal, the lowest MONTHLY price a PAID plan sells at: each plan's cheapest monthly equivalent across the cadences it prices (`pricePerMonth`), rounded up to the cent, so a weekly plan and a monthly one compare in one unit (a free tier is no offer; 0 when every plan is free). It is composed once in `src/pricing.js`, beside each card's own `unitAmount.atRest` (the amount `plan.shown` gives the toggle side checked at load, in that card's `plan.per` unit), which the offer does not read. The currency of both blocks is `payment.currency`, unless `price_currency` names another for the app. A `price` a page writes itself is a decimal, as search engines read it |
| `redirect` | the `modules/utilities/redirect` layout's target: `redirect.url` (default: the site url) and `redirect.querystring` |
| `catalog` | this page's entry in `pages.json`, the CATALOG the site's own search box reads: `catalog.include: false` keeps the page out of it, `catalog.category` names the section the entry is filed under (a post falls back to `post.category`). Page-only, with no site-wide default: omega.json5 has no catalog section, and its `search` section is Search Console, a different thing that happens to sit near the same word ([#858](https://github.com/omegajs-dev/omega/issues/858), Ian 2026-09-13). It is a SEARCH-BOX opt-out and nothing else: the page stays indexable and stays in the sitemap. The old spelling `search.include` / `search.category` is gone, and a page still writing `search:` fails the build like any bare config section |
| `translation` | `translation.include`, this page's own answer to the site's `translation.include` ([#858](https://github.com/omegajs-dev/omega/issues/858), Ian's same-name ruling): the same key, the same shape, one level down, so `true`, `false` or a list of route globs ([#1405](https://github.com/omegajs-dev/omega/issues/1405)). `true` translates a page the site value left out (one post under an untranslated `/blog`), `false` takes one out that it covers, and a list is matched against each built page's own URL (a paginated listing writes `['blog', '!blog/page/**']`). The build stamps the answer on `<html data-omega-translate>` for the post-build pass ([docs/shared/translation.md](../shared/translation.md)). `include` is the ONLY key this bare block may carry: it is a config SECTION name, and anything else under it, or an `include` in another shape, fails the build. `omega migrate` leaves the bare block and its `resolved.translation.include` read where they are |

`sitemap` is GONE ([#564](https://github.com/omegajs-dev/omega/issues/564)):
"indexable but out of the sitemap" no longer exists as a concept, so
`sitemap.include` is off the allow-list and a page that carries it is stripped
with the meta-only warning. Use `meta.index: false`, which every machine file
reads. A collection entry (`_posts/`, `_team/`) may still carry `sitemap.lastmod`,
`sitemap.changefreq` and `sitemap.priority`; sitemap.html reads those three tuning
keys and nothing else from the block. The framework's own automatic exclusions (drafts, the `/test` dev
surfaces, `/admin/`, redirect-layout pages, a listing's pages 2..N) are the
ENGINE's: it resolves one `meta.index` per page and the robots tag, the
sitemap, `pages.json` and the page lists of `llms.txt` all print that same value.

## Your plans in your own text

- **A price, a limit or a trial in a page's own text comes from the plans in the config, never typed.** Every page reads them as `resolved.pricing`, so a text and the pricing page always say the same.

- Each price is [a whole number in the smallest unit](../shared/config.md#amounts-of-money) of `payment.currency`: 750 is $7.50.

| Key of `resolved.pricing` | What it holds |
|---|---|
| `lowestUnitAmount` | the lowest price per month a paid plan comes to, `0` when every plan is free |
| `trialDays` | the trial every paid plan has, `0` when they differ or none has one |
| `savingsPercent` | the most a yearly price saves over twelve monthly ones, `0` for nothing |
| `plans` | the subscription plans, in the config's order |
| `oneTime` | the one-time products, each with its `unitAmount` and `currency` |

| Key of one plan | What it holds |
|---|---|
| `id`, `name`, `tagline` | as in the config |
| `unitAmount.<cadence>` | the price as written: `monthly`, `annually`, `weekly`, `daily` |
| `per` | the unit of its card's amount: `month`, or `week` or `day` for a plan sold that way alone |
| `shown.monthly`, `shown.annually` | what its card shows on each side: the `unitAmount` per that unit, `billedUnitAmount` and `billedLine` ("Billed $90 annually"). A free plan has none |
| `currency` | `payment.currency` |
| `trialDays` | its own trial, `0` for none |
| `features` | each with its `id`, `name` and `value`, the limit of a counted one |

- One plan is picked by its id. In the body of a page:

```liquid
{% assign pro = resolved.pricing.plans | where: "id", "pro" | first %}
{% assign requests = pro.features | where: "id", "requests" | first %}

Plans start at {{ resolved.pricing.lowestUnitAmount | omega_money: resolved.config.payment.currency }} a month.
Pro is {{ pro.shown.annually.unitAmount | omega_money: pro.currency }} a month, billed yearly.
It takes {{ requests.value | omega_commaify }} requests a month.
Try it free for {{ pro.trialDays }} days.
```

- A price is printed through [`omega_money` or `omega_price`](template-kit.md#prices), or $7.50 reads "750". A page's code has [`omega.payment`](../client/modules.md#payment-paymentjs) for it.
- A limit of `-1` means unlimited, so a text that names a limit asks for that first.

## What is NOT frontmatter

- **Page CONTENT.** Section args live in the `{% section %}` call, in the body.
  A content key in a page's frontmatter is stripped with a warning.
- **`append`.** The legacy UJM add-below flag is DELETED (#607): a page body
  REPLACES the layout's default `{% composition %}`, and a page that wants the
  default bands writes them — `omega customize <url>` materializes exactly
  that. `omega migrate` drops the key with a finding.
- **Band data for a SHELL layout.** That is the page's sidecar data file,
  `<page>.11tydata.*` ([#269](https://github.com/omegajs-dev/omega/issues/269)) —
  same cascade position, arrays REPLACE.
