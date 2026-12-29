# The publishing service, every ship credential in one ask

- The `publishing` service ([#867](https://github.com/omegajs-dev/omega/issues/867)) owns what a brand needs before it can SHIP:
  - the developer keys a store or a signing job cannot publish without;
  - the per-listing values only a human can get from a store: a listing's id, and Chrome's publisher ID;
  - the Snap Store name, the one thing it provisions, because `snapcraft` can register it. No other store creates a listing for us and no signing vendor mints a credential.
- What it owns otherwise is the ASK, at setup time, instead of a release that dies on a runner months later.

It runs right after [certificates](certificates.md), which keeps the APPLE material: one
Apple identity signs every mac format a company ships, so that belongs to the account, not to
a format.

## The ask list is derived, never typed

Nothing in this service names a key. The brand's own declaration says what it ships:

```json5
targets: {
  extension: { type: 'extension', platforms: { edge: false } },
  desktop:   { type: 'desktop',   platforms: { linux: { formats: { snap: {} } } } },
}
```

@omega.js/config's format table ([platforms.js](../shared/config.md#the-shipping-declaration-platforms-and-the-format-table-867))
says what each of those formats requires, and devkit's `ship-plan` narrows it to this brand:
the Chrome and Firefox store keys (Edge is dropped, so its two keys are never asked for), and
`SNAPCRAFT_STORE_CREDENTIALS`, which every desktop brand owes while it ships the snap: the
format is on by default, so only `platforms.linux.formats.snap: false` drops the ask. The
Windows signing set narrows to the keys the brand's `platforms.windows.signing.strategy` uses,
and a brand that names none signs `self-hosted`, so the walk asks for the two self-hosted keys.
Add a store to the table and the walk asks for its keys the same day, with no edit here.

The human half of each ask (what the key is, the page that mints it, what to make there) is
the env schema's, its one home, reached through `describeServiceInputs()`. The walk opens that
page Enter-gated and takes the paste.

## What it reconciles

| Operation | What it does |
|---|---|
| `keys` | Every developer key the declared formats need, asked through the shared setup contract and saved for every brand of the company (in the brand's own `.env` when that file already holds the key, or when it has no company) ([company.md](company.md#where-an-answer-is-saved)). What is still missing is WARNED, naming the key, the declaration that requires it, and this walk |
| `listings` | The per-listing store values, asked through the config flow: `targets.<name>.listings.<browser>.id` for Chrome and Edge, saved in the brand's config, and `targets.<name>.listings.chrome.publisher`, saved in the company's. One gate per store, then a paste per value. What is still missing is WARNED with the manual step |
| `snap-name` | The Snap Store name `brand.id` (`@omega.js/config`'s `snapName`, the name the build pins and the site links), for a brand that ships the snap. It reads the names the account holds (`snapcraft names --format json`) first and registers (`snapcraft register <name> --yes`) only a name it does not hold. With `snapcraft` missing or logged out it opens the login page behind an Enter prompt, prints the manual step, and WARNS until that is done |

## The Snap Store name

`snapcraft` logs in with `SNAPCRAFT_STORE_CREDENTIALS`, so the name lands on the same account
that publishes. Without that key, which the `keys` step has named, no name is registered. No
target needs `snapcraft` to run, so no target's machine-tool list carries it and `omega dev`,
`omega manage` and `omega status` never name it: this step alone probes it (devkit's
`missingTool` over the `SNAPCRAFT` row) and, when it is missing, prints the install line in
its manual step. `platforms.linux.formats.snap: false` drops the step with the format.
A `brand.id` holding `.` or `+` cannot name a snap, so a brand that ships the snap with one
fails validation, naming the id and the snap. A dry run
reads the held names and prints the registration it would make. The step's runner and prompt
ride the run options (`options.execFn`, `options.prompt`), so a test stands in for `snapcraft`
and for the Enter prompt.

- A listing id is CONFIG, never `.env` ([#893](https://github.com/omegajs-dev/omega/issues/893)): it is the id in the listing URL every user sees, so it is public by design.
- Chrome's publisher ID sits beside it: it names the account that owns the listing and is no secret.

`CHROME_EXTENSION_ID`, `FIREFOX_EXTENSION_ID` and `EDGE_PRODUCT_ID` are retired env keys and a
`.env` that declares one fails the load. Firefox is never asked at all: its id IS the
manifest's gecko id, derived from the brand facts, and the extension's local scaffold pins it
into `config/omega.json5` on its own.

## The three outcomes

- **Interactive**: the uniform Provide / Skip for now / Disable permanently gate, then a paste
  per key. "Skip for now" on a store's listing is the sanctioned "not yet": the listing does
  not exist until somebody makes one, so the walk asks for nothing more of that store.
- **Headless** (CI, a dry run, a piped boot): nothing is ever asked. A missing developer key
  for a shipped format is a WARNING naming the key and `omega manage --service publishing`, and
  the run ends with 0: the brand can be set up and go live without it, and the publish itself
  refuses. A missing listing value is a WARNING carrying the same manual step the publish prints.
- **Idempotent**: a key already in the `.env` cascade and a value already in config are never
  asked for again, and a converged brand's files are byte-identical after a run.

## Config and credentials

- `publishing.enabled: false` (or `publishing: false`) is the tri-state opt-out the gate's Disable lands. It silences
  the whole service.
- Dropping ONE store is the DECLARATION's job, not this switch:
  `platforms.<store>.formats.store: false` stops the ask, the refusal, and the publish
  together.

The keys themselves live in the company's `.env`, or in the brand's own, and are all OPTIONAL in the registry
(`gates: false`): a brand mid-setup is never gated out of a whole manage run by a store it has
not registered yet. What refuses is the publish, at the moment a shipped format has nothing to
ship with.

## The other end of the same story

The publish verbs read the same table and print the same lines:
`omega publish` (desktop) refuses before it builds, and the extension publish attaches the zips
to the brand's releases repo, refuses on any missing store key, and prints the manual step
for a store whose listing values are not all in config yet. The contract is
[deploys.md](../shared/deploys.md#publish-assets-stores-and-the-manual-step).
