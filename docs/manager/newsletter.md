# The newsletter service — the brand's publication (Beehiiv)

The `newsletter` service reconciles the brand's newsletter publication on Beehiiv: access to
the publication, `@omega.js/backend`'s custom fields, its segments (verify-only), and the
publication webhook pointed at the parent backend's forwarder.

## What it reconciles

- **`permissions`**: whether the Beehiiv key may do what omega needs ([how a missing one is told](index.md#when-a-key-or-a-sign-in-lacks-a-permission)). It asks before the live backend adds a subscriber with it.
  - Beehiiv lists `posts` only on a plan with the post API, so the check does not judge it.
  - A key that may not list its own permissions gets one warning that says so, and the other steps still run.
- **`publication`** — resolved from `marketing.newsletter.providers.beehiiv.publicationId`,
  else auto-matched by brand name/id across the account's publications. Publications CANNOT be
  created via API: when nothing matches, the exact values to copy are printed, an interactive
  run opens the create page and polls until the new publication auto-matches, and the resolved
  id is written back into omega.json5.
- **`custom-fields`**: `@omega.js/backend`'s fields, less the provider row's `nativeFields`
  (Beehiiv needs first/last name as custom fields but tracks country and UTM source natively). Beehiiv
  matches subscriber values by DISPLAY name, so fields are diffed by `display`; a kind
  mismatch is a delete + recreate.
- **`segments`** — Beehiiv has NO segment-create API. The read side lists what exists;
  interactive runs offer to drive the dashboard UI through the OMEGA Companion extension
  (trusted-event browser automation) or to open the dashboard for manual creation. Non-interactive
  and dry runs never mutate: missing segments warn with human-readable conditions.
  - Beehiiv answers a segment's name and not its condition, so a segment is known by its name alone.
  - The test group's name holds the brand's address, `test_admin <brand.contact.email>`. After the address changed, the group with the new name is missing. A brand with no address is asked for none ([test mode](../backend/marketing-campaigns.md#test-mode)).
  - A segment counts as made only when Beehiiv lists it. One the extension could not make fails the step, and the others are still tried.
  - An extension that is not connected, or a segment with a "NOT within last" condition, warns and names what to do by hand.
  - A segment that asks for a field Beehiiv refused waits, and a line names the field.
- **`webhook`**: the publication webhook carrying `subscription.unsubscribed`, `subscription.deleted` and `subscription.paused` to the parent backend's forwarder.
  - It is matched by its managed description first (stable across parent moves), then by its exact URL.
  - Last, it is the first webhook whose URL path ends in the forwarder route (`/omega/marketing/webhook/forward`, `FORWARD_PATH` in `lib/company-webhook.js`) with `provider=beehiiv`, on any host: one made under older wording is still found after the parent moved or the key changed.
  - A webhook on any other path is not omega's and is never touched.
  - Drift in url/event_types/enabled/description is patched with the minimum diff.

Fields and segments `@omega.js/backend` does not own are never touched.

## Config

| Key | Meaning |
|---|---|
| `marketing.newsletter.enabled` | The list is collected until the brand or its company writes `false`. Then the service skips, names that line and asks for no key. "Disable" at the ask for the key writes it. It reads the shared line, never one under `targets.backend`. |
| `marketing.newsletter.recurring.enabled` | Whether omega writes and sends a newsletter by itself, off by default. The service does not read it ([the two switches](../backend/marketing-campaigns.md#what-omega-sends-by-itself)). |
| `marketing.newsletter.providers.beehiiv` | The vendor is a KEY under `providers`. A brand that writes no `providers` has this one, the newsletter role's own. |
| `marketing.newsletter.providers.beehiiv: false` | Skip, with that line as the reason, and no key asked. So does `null` there, and `false` or `null` at `providers`. The rule is config's `emailRoleOn('newsletter')`, the one the backend reads ([config.md](../shared/config.md#one-provider-per-role)). |
| `marketing.newsletter.providers.beehiiv.publicationId` | The publication; written back when resolved. |
| `company.id` | Whose backend the webhook points at: the RESOLVED `company.url`, which is this brand's own url when it names no company ([#677](https://github.com/omegajs-dev/omega/issues/677)). |
| `company.webhooks: false` | The one deliberate opt-out: the provider ACCOUNT is shared and its single account-level webhook belongs to somebody else, so the walk leaves it alone. |

- **Credentials**: `BEEHIIV_API_KEY`, asked of a brand with a backend target. It is saved in the brand's `.env` alone, since one in its company's would turn the list on for every brand of it.
- `OMEGA_WEBHOOK_KEY` is minted by the setup contract, never asked for.

## Gotchas

- **A publication can be shared across sibling brands**, which is exactly why the webhook
  points at the parent and the parent fans each event out per brand.
- **The segment automation targets the LAST matching element** on each dashboard row: Beehiiv
  duplicates element IDs across condition rows, and its React inputs need the native value
  setter plus synthetic input/change events.
