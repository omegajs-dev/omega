# Blog Auto-Publisher (Ghostii Provider)

The blog system generates and publishes blog posts via the daily `omega_cronDaily` cron job. Two independent paths:

1. **Standalone publisher** — `config.blog` with `enabled: true`: daily cron picks sources, calls the configured platform provider (default: Ghostii AI API), publishes via `POST /admin/posts`.
2. **Newsletter-linked articles**, `marketing.newsletter.content.article.enabled`: the newsletter generator expands its lead section into a full blog post via Ghostii. It needs `marketing.newsletter.recurring.enabled: true` too, since no newsletter is generated without it.

This doc covers the standalone publisher. For newsletter integration, see [marketing-campaigns.md](marketing-campaigns.md).

## Architecture

```
config.blog.content[] entry
  |
blog-auto-publisher cron (daily)
  | (per entry, per article)
resolveSources({ count: 1 }) -- unified resolver: random pick + type fallback + Firestore dedup
  |
provider.writeArticle() -- call provider API (e.g. Ghostii's write/article)
  |
provider.publishArticle() -- POST /admin/posts -> GitHub commit (passes source URL); nothing on a testing run
  |
trackContentSource() -- Firestore, ONLY for an article that was published
```

- **No testing run publishes an article, `--extended` included.** `publishArticle()` then sends nothing and answers `{ post: null, url: null, slug: '', path: null }`.
  - The article is still written for real under `--extended`, and its source stays unused.
  - The emulator is a testing run too, so the job run by hand there (`POST /admin/hooks/run`) publishes nothing either.

### Key files

| File | Purpose |
|---|---|
| `src/omega/libraries/content/source-resolver.js` | **Shared SSOT**: prompt templates, anti-traceability rules, feed/parent resolution, Firestore tracking, fallback chain. Used by both blog + newsletter. |
| `src/omega/libraries/content/ghostii.js` | `writeArticle()`, `publishArticle()`, `blocksToPost()` -- Ghostii API client + post transform |
| `src/omega/libraries/content/feed-parser.js` | `parseFeed()`, `extractArticleContent()` -- RSS/Atom/JSON parser + article extractor |
| `src/omega/events/cron/daily/blog-auto-publisher.js` | Daily cron: imports from source-resolver, manages harvest loop + provider dispatch |
| `src/omega/routes/admin/posts/post.js` | Publishing endpoint: the checks, the pictures and the commit ([admin-post-route.md](admin-post-route.md)) |

## Source Types

Each `blog.content[]` entry has a `sources` array. The cron picks one at random per article.

| Source | Format | Behavior |
|---|---|---|
| Generic topic | `'$brand'` | Prompts the provider to write about any topic relevant to the brand |
| RSS/Atom feed | `'$feed:https://example.com/feed/'` | Parses feed, picks one unprocessed article, extracts content, passes as `sourceContent` to the provider |
| Parent server | `'$parent'` | Fetches sources from parent server's source pool (without claiming), filters out already-used sources locally |
| URL | `'https://example.com/page'` | Fetches page HTML, extracts body text, uses as prompt seed |
| Text | `'Write about blockchain'` | Uses directly as prompt seed |

### Feed source flow

1. Fetch and parse the RSS/Atom/JSON feed via `feed-parser.parseFeed()`
2. Query `content-sources` in Firestore for already-processed items
3. Filter to unprocessed items; also filter items whose title is too similar to recently published articles (cross-feed dedup via `isTitleTooSimilar`)
4. Pick the first remaining item
5. Extract full article content from the item URL via `feed-parser.extractArticleContent()`
6. Pass extracted text as `sourceContent` to the provider API (separate from the `description` prompt)
7. After publish, write a tracking doc to `content-sources/{hash}`
8. On failure (feed unreachable, unparseable, exhausted): return null so `harvest()` tries the next source. Only falls back to `$brand` if `$brand` is explicitly in the entry's `sources` array.

### Parent source flow

1. Fetch available sources from parent server via `GET {parentUrl}/newsletter-sources` (no `claimFor` -- read-only)
2. Query `content-sources` in Firestore for already-used sources with `origin: '$parent'`
3. Filter out already-used sources, pick the first available
4. On failure (no parent URL, no sources, all exhausted): return null so `harvest()` tries the next source. Only falls back to `$brand` if `$brand` is explicitly in the entry's `sources` array.

### Content source tracking

Collection: `content-sources` (consumer project Firestore)

Unified tracker for all source types -- shared between blog-auto-publisher and newsletter generator.

```js
content-sources/{sha256(origin + '::' + url).slice(0,20)}: {
  url: 'https://...',            // unique identifier (article URL or source ID)
  origin: '$feed:https://...',   // or '$parent', '$brand'
  feedUrl: 'https://...',        // for feed sources
  itemId: 'guid-or-url',
  itemTitle: '...',              // source article title
  postTitle: '...',              // generated article title (for topic dedup)
  usedBy: 'blog',               // or 'newsletter'
  brandId: '...',
  postUrl: '...',
  postSlug: '...',
  metadata: {
    created: { timestamp: '...ISO...', timestampUNIX: 1234567890 },
    updated: { timestamp: '...ISO...', timestampUNIX: 1234567890 },
  },
}
```

### Topic deduplication

The blog auto-publisher prevents near-duplicate articles at two levels:

1. **Per-item dedup** (structural): the resolver queries `content-sources` before picking: feed items by `feedUrl`, parent sources by `origin == '$parent'`. Used items are never re-picked.
   - Within one run, a used set does the same before anything is stored. The blog job keeps one set for its whole run and hands it to every `resolveSources()` call (`sessionUsed`), so no two of its articles share a story, published or not.
   - The set lives for the run alone. A run that publishes nothing marks nothing for the next day.
   - `$brand`, a URL and a plain text are prompts, not stories, so one in `sources` may be picked again in the same run.

2. **Topic dedup** (prompt-based): Before generating each article, `harvest()` appends all recent titles (Firestore history + same-run) to the Ghostii prompt as a strict avoidance list. The prompt forbids writing about the same topic, theme, or keyword combination — not just the same story.

Within a single cron run, both generated post titles AND source item titles are tracked in `runTitles` and fed into the prompt for subsequent articles.

Sources are marked used in `content-sources` ONLY after the article actually publishes ($brand posts get a synthetic tracking entry so recent-title dedup still sees them).

- An article whose title gives an address that a post has already is not published, a 409 of [the posts route](admin-post-route.md#one-address-one-post). The run keeps its title away from the next article and goes on.

### Source picking + fallback hierarchy

- A random order is an even one: each feed, and each of an entry's `links`, comes first as often as the others.

Both blog and newsletter resolve through the same `resolveSources()` (source-resolver.js). Each needed source starts as a RANDOM pick from the entry's `sources` array — nothing outside the array is ever used. On failure, a strict type hierarchy applies:

| Picked type | Fallback chain |
|---|---|
| `$feed:` | other items in the same feed → other `$feed` sources (random order) → `$parent` (only if listed) → give up |
| `$parent` | other unused parent-pool items → give up (never falls to feeds) |
| `$brand` | none — resolves directly; **nothing ever falls back TO `$brand`** |
| URL / text | none — pick-only |

If a pick's chain is exhausted, that slot is unfilled: the blog skips that article, the newsletter proceeds with fewer sources (or skips entirely at zero).

## Configuration

```js
// config/omega.json5 → targets.backend
blog: {
  enabled: false,
  providers: { ghostii: {} },    // the key picks the writer: only 'ghostii' for now
  content: [
    {
      quantity: 1,                // articles per cron run (0 = disabled)
      sources: ['$brand'],        // source pool (mixed types OK)
      links: [],                  // URLs to inject into article body
      instructions: '',           // custom instructions for the AI
      tone: 'professional',       // 'professional', 'casual', 'actionable', etc.
      categories: [],             // topic constraints + output tags
      keywords: [],               // SEO keywords to weave in
      chance: 1.0,                // probability of running (0-1)
      author: null,               // author slug (null = the default of /admin/posts)
      postPath: 'blog',           // sub-folder under _posts/{year}/, no slash at either end
      overrides: {                // per-entry Ghostii API param overrides
        // keywords: ['AI'],
        // length: 'long',        // short | medium | long | comprehensive
        // research: true,        // web search for real links
        // insertImages: true,
        // insertLinks: true,
        // headerImageUrl: 'unsplash', // disabled | unsplash | generate
        // maxLinks: 6,
        // sectionQuantity: 5,
        // feedUrl: '',           // brand blog feed (title dedup)
      },
      // brand: 'other-brand-id',     // cross-brand publishing
      // brandUrl: 'https://api.other.com',
    }
  ],
}
```

- **The writer is a key under `providers`**, `ghostii` when none is named ([config.md](../shared/config.md#one-provider-per-role)).
- `providers: { ghostii: false }` means no writer: the job asks for no article and logs `Blog auto-publisher skipped: no writer is named in blog.providers`.
- With `blog.enabled: true` and no `blog.content` the job writes nothing and logs `Blog auto-publisher skipped: no blog.content in config`, as the newsletter logs `no marketing.newsletter.content config block`.

### Per-entry overrides

All Ghostii API params were previously hardcoded in `writeArticle()`. They now accept per-entry overrides via the `overrides` object. Unspecified values fall back to framework defaults (length: 'long', research: true, etc.).

### Keywords resolution

Keywords are resolved in this order:
1. `overrides.keywords` -- per-entry Ghostii API override (highest priority)
2. `entry.keywords` -- top-level entry keywords (used if overrides.keywords is not set)
3. Empty array -- framework default

### `sourceContent` -- Ghostii API field

When a `$feed:` or `$parent` source provides extracted article text, it's passed to the Ghostii API as `sourceContent` (max 16KB). This is separate from `description` (the editorial brief, max 2KB). Ghostii's title generation, outline, and section writing prompts reference the source content as context for writing original articles -- not rewrites.

## Feed Parser

`src/omega/libraries/content/feed-parser.js` exports:

- **`parseFeed(text)`** -- Parse RSS 2.0, Atom 1.0, or JSON Feed into `{ items: [{ id, title, url, summary, content, publishedAt }] }`. Handles CDATA, namespaced elements (`content:encoded`), BOM, attribute-based links. Returns `{ items: [] }` on invalid input.

- **`extractArticleContent(url)`** -- Fetch URL, extract readable text from `<article>` -> `<main>` -> `<body>`, strip scripts/styles/nav/footer/header/aside, normalize whitespace, truncate to 14KB.

## Prompt Templates (source-resolver.js)

Both blog and newsletter use shared prompt constants from `source-resolver.js`:

- **`PROMPT_SOURCE`** — used when a `$feed:` or `$parent` source is resolved. Directs the AI to cover the SAME topic with a different angle, title, and structure. Includes anti-traceability rules.
- **`PROMPT`** — used for `$brand`, URL, and text sources. Open-ended topic generation.
- **`ANTI_TRACEABILITY`** — shared rules: never name the source publication, paraphrase all data. Embedded in `PROMPT_SOURCE`, also used by the newsletter's system prompt.

The brand's `instructions` field is injected into both templates and can override the default behavior (e.g. a brand that WANTS genericized output can say so in instructions).

## Tests

### Unit tests (fast, free)

```bash
# In packages/backend
npm test -- test/content/feed-parser.test.js          # RSS/Atom/JSON parsing, edge cases
npm test -- test/content/ghostii-write-article.test.js # override pass-through, sourceContent
npm test -- test/content/blog-auto-publisher.test.js   # source detection, feed processing, tracking
npm test -- test/content/ghostii-blocks.test.js        # blocksToPost()
```

### Blog generation (full AI pipeline)

```bash
# In packages/backend. Config check only (fast, free)
npm test -- test/content/blog-generate.test.js

# Full AI pipeline: writes the article, publishes nothing
TEST_EXTENDED_MODE=1 npm test -- test/content/blog-generate.test.js

# Override source type
BLOG_SOURCE='$feed:https://feeds.arstechnica.com/arstechnica/index' \
  TEST_EXTENDED_MODE=1 npm test -- test/content/blog-generate.test.js
```

| Env var | Description |
|---|---|
| `TEST_EXTENDED_MODE=1` | Enable full AI pipeline (costs ~$0.10-0.50 per run) |
| `BLOG_SOURCE=<type>` | Override source: `$brand`, `$parent`, `$feed:<url>`, URL, or text |
| `BLOG_OPEN=1` | Open the run's output folder (macOS only) |

### Newsletter generation (full AI pipeline)

```bash
# Fixture render only (fast, free)
npm test -- test/email/newsletter/generate.test.js

# Full AI pipeline with feed source: writes the newsletter, uploads no file, publishes no article
NEWSLETTER_SOURCE='$feed:https://feeds.arstechnica.com/arstechnica/index' \
  NEWSLETTER_NO_IMAGES=1 TEST_EXTENDED_MODE=1 npm test -- test/email/newsletter/generate.test.js
```

| Env var | Description |
|---|---|
| `TEST_EXTENDED_MODE=1` | Enable full AI pipeline |
| `NEWSLETTER_SOURCE=<type>` | Override source: `$feed:<url>`, `$parent`. Without it the issue is written from the parent sources the test picked, which the generator asks for through its own resolver |
| `NEWSLETTER_NO_IMAGES=1` | Pay for no image: each section gets a blank one (fast iteration on copy) |
| `NEWSLETTER_FIXTURE=<name>` | Load specific fixture for render test |
| `NEWSLETTER_TEMPLATE=<name>` | Override layout template |
| `NEWSLETTER_OPEN=1` | Auto-open preview (macOS only) |
| `NEWSLETTER_PEEK=1` | List ready parent sources, don't generate |
| `NEWSLETTER_SOURCE_ID=<id>` | Test specific parent source |
