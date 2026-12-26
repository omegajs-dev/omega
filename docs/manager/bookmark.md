# The bookmark service — brand links into Chrome

The `bookmark` service pushes the brand's console and dashboard links to the OMEGA Companion
extension over the WebSocket protocol; the extension files them under `Ω / {Brand} /
{Category}`. It runs at the very end of the walk and is interactive-only.

The extension is not this package's to ship ([#927](https://github.com/omegajs-dev/omega/issues/927)):
it is the OMEGA brand's own extension target, `omega-omega/targets/extension`. Install the OMEGA
Companion from the Chrome Web Store, or load `omega-omega/targets/extension/packaged/chrome/raw/`
unpacked at `chrome://extensions` (`npx omega build --target=extension` at the `omega-omega` brand root writes it). It dials
`ws://localhost:9876`; `OMEGA_EXTENSION_PORT` moves the manager's side of that socket.

## What it reconciles

One operation, `sync`: start the WebSocket server the extension auto-connects to (it retries
every 5s), send one `OMEGA_BOOKMARK_SYNC` message, and wait for the extension's ack.

- **An extension that is not connected, or a port in use, warns** and names what to do.
- **A sync the extension refuses fails the step**, and so does an extension that connects and then closes or never answers.
- **A function's log link** asks Google's logs for the name they use, in small letters with dashes: `omega-api` for `omega_api`.

Link sources are the brand's own config, so groups with unmet inputs are simply
absent — a brand with no analytics ids gets no Analytics folder. Deployed Cloud Function names
(for per-function log links) come from a `gcloud` shell-out whose every failure — no gcloud, no
auth, no project — just means "no function links".

## Config and credentials

None of its own: everything is derived from the brand's existing config.

## Gotchas

- **A headless run skips cleanly** rather than burning the ten-second connect wait: there is no
  Chrome to talk to.
- **A dry run names the link groups** it would sync without opening the server and without the
  gcloud lookup: no live reads.
