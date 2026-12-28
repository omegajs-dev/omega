/**
 * Schema rules for `certificates.providers.apple`: what the brand signs with, and the apps it
 * has at Apple. Who may send to an app is said by the push rows of the env schema, so
 * apple-apps.js judges `pushFrom`, and every field of a list item, which no rule here can reach.
 */

// Apple's two push environments. They live HERE, with the rule that enumerates them, so
// apple-apps.js can derive from the schema without a require cycle; it re-exports them.
const APPLE_PUSH_ENVIRONMENTS = ['sandbox', 'production'];

const APPLE_RULES = [
  {
    path:        'certificates.providers.apple.bundleIdPrefix',
    type:        'string',
    required:    false,
    answerLevel: 'company',
    description: "Reverse-DNS prefix the brand's bundle id is composed from ('com.mycompany' + brand.id → com.mycompany.my.brand), unless its desktop target declares one (`targets.<name>.app.appId`). The brand's own answer, else its company's: where neither names one the onboard wizard makes it from the address and setup asks for it. With neither a prefix nor a declared id, the brand's own identifier waits.",
  },
  {
    path:        'certificates.providers.apple.capabilities',
    type:        'array',
    itemType:    'string',
    required:    false,
    description: "App Store Connect capabilities enabled on the bundle id (['APPLE_ID_AUTH']), and on each listed app that names none. Unset uses the framework set.",
  },
  {
    path:        'certificates.providers.apple.profiles',
    type:        'array',
    itemType:    'string',
    required:    false,
    description: 'Certificate types that get a provisioning profile per applicable platform (IOS_DISTRIBUTION, MAC_APP_DISTRIBUTION, DEVELOPER_ID_APPLICATION_G2). Unset uses the framework set.',
  },
  {
    path:        'certificates.providers.apple.certificates',
    type:        'array',
    required:    false,
    description: "Certificate types managed for the Apple Developer account ([{ type, manual }]); `manual: true` marks the ones Apple's API cannot create, which the Account Holder downloads from the portal. Unset uses the framework set.",
  },
  {
    path:        'certificates.providers.apple.apps',
    type:        'array',
    itemType:    'object',
    required:    false,
    description: "The apps the brand has at Apple beside its own identifier, a phone app say ([{ bundleId, name, capabilities, push, pushFrom }]). `omega manage` registers each one with its capabilities, and gets the push key its `push` needs.",
  },
  {
    path:        'certificates.providers.apple.apps.bundleId',
    type:        'string',
    required:    false,
    description: "The app's whole identifier (com.mycompany.my.brand.mobile). Every item needs one, and no two have the same.",
  },
  {
    path:        'certificates.providers.apple.apps.name',
    type:        'string',
    required:    false,
    description: "The app's name at Apple. Unset, it is `brand.name`.",
  },
  {
    path:        'certificates.providers.apple.apps.capabilities',
    type:        'array',
    required:    false,
    description: 'The capabilities of this app alone. Unset, they are `certificates.providers.apple.capabilities`. Push Notifications joins them by itself where `push` names an environment.',
  },
  {
    path:        'certificates.providers.apple.apps.push',
    type:        'array',
    required:    false,
    description: 'Where notifications are sent to this app: `sandbox` (a build Xcode put on a phone), `production` (TestFlight and the App Store), or both. Unset, it is `certificates.providers.apple.push`.',
  },
  {
    path:        'certificates.providers.apple.apps.pushFrom',
    type:        'array',
    required:    false,
    description: 'Who sends to this app: `backend`, `desktop` (the app on the owner\'s own computers, never the one other people install), or both. Unset, it is `certificates.providers.apple.pushFrom`.',
  },
  {
    path:        'certificates.providers.apple.push',
    type:        'array',
    itemType:    'string',
    itemEnum:    APPLE_PUSH_ENVIRONMENTS,
    required:    false,
    description: "Where notifications are sent to the brand's own identifier, when a desktop or mobile target signs with it, and to each listed app that says nothing of its own: `sandbox`, `production`, or both. Unset is none. A phone app that has the brand's own identifier and no such target is listed under `apps`.",
  },
  {
    path:        'certificates.providers.apple.pushFrom',
    type:        'array',
    itemType:    'string',
    required:    false,
    description: "Who sends to the brand's own identifier, and to each listed app that says nothing of its own: `backend`, `desktop`, or both. Unset, it is the brand's backend; with no backend, its desktop app; with neither, nobody, and the key is only kept.",
  },
];

module.exports = { APPLE_PUSH_ENVIRONMENTS, APPLE_RULES };
