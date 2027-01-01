# The email service — the brand's Replyify agent

The `email` service keeps the brand's customer-service email agent on
[Replyify](https://replyify.app) in sync — its Gmail filter and its knowledge — and sets the
agent-owner account to the configured plan. Agents live in Replyify's OWN Firestore, so this
is an OPERATOR service, with the same clean-skip contract as forms and chat.

Not to be confused with `domain.email` (the brand's mailboxes, owned by the `edge` and `domain` services) or the
marketing lanes (`campaigns`, `newsletter`).

## What it reconciles

- **`agent`**: the FILTER is the brand's Gmail query (the `---filter---` section of
  `config/replyify.md`, or auto-generated as `to:(@domain)`) ANDed with the packaged
  baseline exclusion filter; the KNOWLEDGE is the packaged baseline plus that file's knowledge
  section. Diff-synced and patched with a leaf mask, so Replyify-owned fields survive.
  - The file is the brand's own, else its company's, never the two mixed ([company.md](company.md)).
- **`user`** — the agent owner's subscription set to
  `inbound.email.providers.replyify.plan` (Replyify's Max top tier by default) through the
  shared owner-plan reconciliation. A cancellation of the plan before it is taken back, so the given one never reads as ending.

## Config

| Key | Meaning |
|---|---|
| `inbound.email.providers.replyify.enabled: false` (or `false` at `replyify`, `providers`, `email` or `inbound`) | Skip. |
| `inbound.email.providers.replyify.agentId` | The agent. Missing → minted or asked for. |
| `inbound.email.providers.replyify.templateAgentId` | The shape donor for create-on-missing. |
| `inbound.email.providers.replyify.plan` | The owner account's plan. |
| `inbound.email.providers.replyify.updateAgentInfo: false` | A shared agent another brand manages. |

## The two auth tiers

1. **Operator SA**: `REPLYIFY_SERVICE_ACCOUNT` in the brand's or its company's `.env`, a path read as in [server.md](server.md#config-and-credentials).
   - Full create + manage, minting the brand's own agent from `templateAgentId` and converging filter/knowledge/plan in the same run.
   - A dry run plans the account and the agent. A refused one saves no id, and the next run makes what is missing, as in [forms.md](forms.md#the-two-auth-tiers).
2. **Dashboard**: an interactive run opens replyify.app and takes the pasted agent id, with a
   Disable option. Other runs skip, naming `REPLYIFY_SERVICE_ACCOUNT`.

## Gotchas

- A wrong `agentId` is a visible error, never a silently created orphan document.
- A brand with no `brand.url` that can be read stops the agent's step with "no brand.url configured", since the mail filter is made from its domain.
