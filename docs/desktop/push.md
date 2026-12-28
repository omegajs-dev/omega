# Push: notifications to a phone app

- `omega.push.send()` sends a notification to one of the brand's own phone apps, straight at Apple. The call is the same in a desktop app's main process and [on a backend](../backend/architecture.md#notifications-to-a-phone-app).
- It reaches apps through Apple. A browser is reached by the backend's `notification.send()`, through Google.
- Its code is one module, `@omega.js/devkit/apns`: the signature, the connection and the answers. `src/lib/push.js` adds the app's own keys.

## Who can send from a desktop app

- **The owner's own computers alone.** An app holds no push key, since anyone can unpack an app. It reads the copy `npx omega manage` wrote on this computer, `~/.omega/push-keys/<company id>.json`.
- On any other computer nothing is sent, and each answer says why: `no sandbox push key on this computer (<file>)`.
- **An app that other people install asks its backend to send.** Call a route of yours, and let the route call `omega.push.send()`.

## Setting it up

1. List the phone app in the brand's `config/omega.json5`, with `push` and, for a desktop sender, `pushFrom: ['desktop']` ([certificates.md](../manager/certificates.md#the-apps-a-brand-lists)).
2. Run `npx omega manage --service certificates`. It registers the app, gets the push key once for the whole company, and writes this computer's copy ([certificates.md](../manager/certificates.md#push-keys)).
3. Build the app again: it is packed with the list of the apps it sends to.

- The packed config holds each app's `bundleId`, `push` and `pushFrom` alone, and only of the apps the desktop sends to. An app with none has no `certificates` section.

## Sending

```js
const [answer] = await omega.push.send({
  device: '<the device token your phone app got from Apple>',
  payload: { aps: { alert: { title: 'Build finished', body: 'It is ready to test.' } } },
});

if (answer.refused === 'device') {
  // This phone is gone: forget its token
}
```

- It takes one message or a list, and answers a list either way: one answer for each message, in their order.

| Field of a message | Meaning |
|---|---|
| `device` | The phone's address, the device token Apple gave the phone app. Keeping it is the brand's own work. |
| `payload` | Apple's own JSON, sent as it is |
| `app`, `environment` | Which app, by its `bundleId`, and `sandbox` or `production`. Needed only where there is more than one. |
| `headers` | Apple's headers, over the two omega sets: `apns-push-type: alert` and `apns-priority: 10` |

| Option of the call | Meaning |
|---|---|
| `timeoutMs` | How long a message waits for its answer, 10 seconds by default |
| `origins` | Another address for each environment, for a test with a server of its own |

## The answers

| Answer | Meaning |
|---|---|
| `{ ok: true, refused: null, reason: null }` | Apple took it |
| `refused: 'device'` | The phone's address is no good any more: delete it |
| `refused: 'key'` | Apple refuses the push key: run `npx omega manage --service certificates` |
| `refused: null`, with a `reason` | Apple refused the message for another cause, or no answer came |
| `captured: true` | A testing run: nothing was sent, and `ok` is `false` |

- `reason` is Apple's own word (`BadDeviceToken`), or what went wrong on the way (`no answer in 10 seconds`).
- **What Apple or the network does never throws.** A message that leaves a choice open throws, before anything is sent: more than one app or environment fits, or it names one that is not listed. The error lists what there is.
- When a connection answered nothing at all in the time limit, every message left on it is answered at once with that reason. None waits its own turn.
- A name lookup and a connection end with the call, so an app that quits waits for neither.

## What a run holds back

- A testing run (`omega.isTesting()`) sends nothing and answers `captured: true`. `TEST_EXTENDED_MODE` lets it send.
- A call with its own `origins` sends there on a testing run too. `@omega.js/devkit/test/apns-server` is a server for it ([devkit](../devkit/index.md#test-modules-srctest)).

## The signature

- One signature serves every send for 45 minutes, since Apple refuses new ones that come too often. A desktop app keeps it beside the keys, in `<company id>.signed.json`, so a restart signs nothing new.
- The module starts right after `analytics` and reads nothing until the first send ([boot-sequence.md](boot-sequence.md)).
- A key that `omega manage` changes on this computer is used at the next send, with no restart.
