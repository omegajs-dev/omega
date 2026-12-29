# The domain service: the registrar points at Cloudflare

- The `domain` service makes the registrar's nameservers point at the brand's Cloudflare zone, waits until Cloudflare serves the domain, and turns on the mail Cloudflare routes for it.
- It runs right after the `edge` service, which makes the zone: the nameservers it writes are the ones Cloudflare gave that zone.
- **It is the one place a run waits for the domain.** Every later step that needs the domain goes by what this one saw ([how a run waits](index.md)).

## What it reconciles

| Operation | What it does |
|---|---|
| `nameservers` | Sets the zone's nameservers at the registrar, and waits until the zone is active |
| `email-routing` | Turns on Cloudflare Email Routing and keeps its forwarding rules, when `domain.email.providers` names `cloudflare` |

### Nameservers

1. It reads the zone. A zone made a moment ago may have no nameservers yet, so the step waits for them, up to 30 minutes.
2. **A registrar with an API** (`namecheap`): it reads the nameservers there, and sets them when they differ.
3. **A registrar set by hand** (`squarespace`): an active zone proves that they are set. A pending one prints the values to type and warns, and nobody waits.
4. With the nameservers in place at an API's registrar it waits until Cloudflare calls the zone active, up to 30 minutes, with a terminal and without one.
   - It asks Cloudflare once to look right away. A free zone may ask that once an hour, so a refusal is no failure: Cloudflare looks by itself too.
   - In a terminal ENTER looks now, and `s` skips the wait.
   - A zone that is not active by then is a warning, and the run goes on. No later step waits for it again: each one that needs the domain names the command that finishes it.

### Email routing

- **It is turned on whenever Cloudflare says it is off**, in an active zone. In any other the step warns and names its command.
  - Cloudflare can take a while to finish, so the step waits, up to 30 minutes. Still off after that is a warning.
- **It is never turned on beside a mail server that is not Cloudflare's**, one in `dns.records` included: Cloudflare refuses that. The step then warns and names the server.
  - To keep that server, set `domain.email.providers` to `false`. Else delete it, in the zone and in `dns.records`.
- **The rules are `domain.email.forwarding`**: `[{ from: 'support' | '*', to: 'inbox@...' }]`, where `*` is every address with no rule of its own.
- **A rule to an inbox that has not confirmed waits for a person.** Cloudflare sends that inbox an email, which is a change of its own. A run in a terminal opens the page at Cloudflare and writes the rule again until Cloudflare takes it or somebody skips. Any other run warns.
- **It runs without the nameservers too**: with `domain.enabled: false`, or with no registrar picked. A subdomain project never runs it, since its mail is its parent brand's, and neither does a brand whose `edge` service is off.

#### What it deletes

- **Config is the zone's whole list.** A rule stays only when it forwards an address config lists (`<from>@<domain>`) to the inbox config gives, and is on.
  - Every other rule is deleted, whatever its name or action, on or off. A configured address with no such rule gets one, named `Forward <address>`.
  - An old rule stays until the new rule of its address is made. One for an address config names no more stays while config's catch-all is not made.
  - An address is kept once: the first such rule the zone lists stays, and a later one is deleted, named on the removed line as `<address> → <inbox> (<tag>)`.
  - A catch-all that is on and that config does not ask for is turned off, once each new rule is made.
- A list naming one `from` twice, `*` included, fails the step before anything is written, in a dry run too: `config names the forwarding rule "<from>" twice: ...`.
- `domain.email.forwarding: false` is none: every rule goes and the catch-all is turned off.
- An empty list is a question not yet answered. A run in a terminal asks it, and one that cannot ask removes nothing.
- One dim `− Removing: <names>` line names everything that goes, before it goes and in a dry run too.

## Config

- `domain` carries two roles, each with its own providers block:
  - `domain.providers.<registrar>`: the registrar, `namecheap` (set through its API) or `squarespace` (by hand). Presence picks one, and with none the nameservers are left alone.
  - `domain.email.providers.<provider>`: who holds the mailboxes, `cloudflare`, `squarespace` or `privateemail`. The [`edge`](edge.md) service asks for it and writes its MX records.
  - `domain.email.forwarding`: the rules above.
- A brand's own pick wins over its company's, the last one named wins inside one file, and `false` turns one off ([config.md](../shared/config.md#one-provider-per-role)).
- **Each accepted name is a row of one registry**, `packages/manager/src/services/domain/lib/providers.js`, and of the config schema (`packages/config/src/schema-domain.js`). `test/services/domain/providers.test.js` holds the two equal, so a new provider is one row in each.
  - A registrar's row holds its API client (`api`, null for one set by hand) and its nameserver page (`nameserverUrl`). Its keys are not there: the env schema says which registrar asks for which.
  - A mailbox's row holds its MX records (`mx`, `mxDomain`), its SPF include (`spf`), the comment on them (`label`) and whether Cloudflare routes its mail (`routing`).
- **When the whole service is skipped**, before it asks anything:
  - with no `brand.url`;
  - with a `brand.url` on a default Pages host (`*.github.io`, the address an unset one resolves to): `brand.url is the hosting provider's default address (<host>): no domain to manage`.
- **When Namecheap is the registrar and its keys are missing, email routing is skipped with the nameservers**, since the service asks for its keys before any step.
- **With no registrar picked, a run in a terminal asks for one.** The answer lands as `domain.providers: { namecheap: {} }`, and the same run goes on with it. "Disable" writes `domain.enabled: false`. Any other run prints the one line naming `domain.providers` and the file its answer goes in.
  - The pick is saved for every brand of the company, and a "Disable" in the brand alone ([company.md](company.md#where-an-answer-is-saved)).
- **With email routing on and an empty `domain.email.forwarding`, a run in a terminal asks for the first rule**: the address to forward (`support`, or `*` for all) and the inbox it goes to. "Disable" writes `false`.

## Credentials

- `CLOUDFLARE_TOKEN`: always, also for a registrar set by hand, since the nameservers come from the zone.
- `NAMECHEAP_USERNAME` and `NAMECHEAP_API_KEY`: only when the registrar is Namecheap.
- Pasted at the question, each is saved for every brand of the company ([company.md](company.md#where-an-answer-is-saved)).

## Gotchas

- **Namecheap's API takes only computers it knows.** The client finds its own public address through `api.ipify.org`, and that address must stand in the "Whitelisted IPs" of the Namecheap dashboard.
  - A run in a terminal names the address, opens the [API access page](https://ap.www.namecheap.com/settings/tools/apiaccess/) after ENTER, and asks again until the call passes. ENTER looks now, `s` steps aside. Any other run warns.
  - The API answers in XML alone.
- **An answer from Namecheap that says nothing was updated is a refusal**, even when its status says OK, so the step fails.
- **A domain that is not in the Namecheap account warns**, with the hint that it may not be bought yet, and the run goes on.
- **Nameservers live at the domain that was bought.** For a subdomain project (`playground.omegajs.dev`) that is the parent (`omegajs.dev`): the zone the edge service manages, and the domain the registrar holds. The split goes by the public suffix list, so `mybrand.co.uk` is read right.
