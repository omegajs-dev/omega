/**
 * Env schema rows for the Apple files: the signing ones a desktop build reads, those the
 * certificates service keeps beside them, the passwords that open them, and the push keys. No
 * service asks for one: a path is typed for a file with a name of its own, and CSC_LINK,
 * APPLE_API_KEY and the push keys come from the kept files when nobody types them.
 */
const { holds, sendsPush } = require('./env-when.js');

// A brand that declares Apple signing owes the whole mac set.
const APPLE_SIGNING = holds('certificates.providers.apple');

// One place at the brand and the company alike, each file looked up on its own
const inAppleFolder = (file) => ({ brand: `.omega/certificates/apple/${file}`, company: `.omega/certificates/apple/${file}` });

const APPLE_FILE_KEYS = [
  {
    name:        'CSC_LINK',
    owner:       'certificates',
    targets:     ['desktop'],
    group:       'apple',
    secret:      false,
    required:    false,
    requiredWhen: APPLE_SIGNING,
    delivery:    { desktop: 'ci' },
    heldAt:      { typed: true, ...inAppleFolder('certificates/{type}.p12') },
    // The key of the password without which the file opens nowhere
    openedWith:  'CSC_KEY_PASSWORD',
    description: 'Path to the macOS Developer ID signing certificate (.p12) electron-builder signs with: a full path, or a relative one looked for in the target, then the brand root, then the company\'s folder. Unset, the build derives it from the signing tree (<brand root>/.omega/certificates/apple/certificates/DEVELOPER_ID_APPLICATION_G2.p12, else the one in the company tree), then falls back to the Keychain. Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.',
  },
  {
    name:        'CSC_INSTALLER_LINK',
    owner:       'certificates',
    targets:     ['desktop'],
    group:       'apple',
    secret:      false,
    required:    false,
    delivery:    { desktop: 'ci' },
    heldAt:      { typed: true },
    openedWith:  'CSC_INSTALLER_KEY_PASSWORD',
    description: 'Path to the macOS Developer ID Installer certificate (.p12) electron-builder signs a .pkg installer with: a full path, or a relative one looked for in the target, then the brand root, then the company\'s folder. Only for a brand that adds a .pkg in `electronBuilder`: nothing requires it, and nothing derives it.',
  },
  {
    name:        'CSC_INSTALLER_KEY_PASSWORD',
    owner:       'certificates',
    targets:     ['desktop'],
    group:       'apple',
    secret:      true,
    required:    false,
    delivery:    { desktop: 'ci' },
    description: 'Password of the .p12 CSC_INSTALLER_LINK names; electron-builder reads it at package time. Only for a brand that adds a .pkg in `electronBuilder`: nothing requires it, and nothing generates it.',
  },
  {
    name:        'APPLE_API_KEY',
    owner:       'certificates',
    targets:     ['desktop'],
    group:       'apple',
    secret:      false,
    required:    false,
    requiredWhen: APPLE_SIGNING,
    delivery:    { desktop: 'ci' },
    heldAt:      { typed: true, ...inAppleFolder('AuthKey_{keyId}.p8') },
    description: 'Path to the App Store Connect API key (.p8) notarization uses: a full path, or a relative one looked for in the target, then the brand root, then the company\'s folder. Unset, the build derives it from the signing tree (<brand root>/.omega/certificates/apple/AuthKey_<APPLE_API_KEY_ID>.p8, else the one in the company tree). Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.',
  },
  {
    name:        'APPLE_KEYCHAIN_PASSWORD',
    owner:       'certificates',
    targets:     [],
    group:       'apple',
    secret:      true,
    required:    false,
    label:       'Mac keychain password',
    url:         null,
    hint:        'The password of the login keychain on this Mac: optional, it stops macOS from asking for it at each import',
    description: 'Password of the login keychain `omega manage` imports the signing certificates into. It opens the owner\'s Mac, so it is sent nowhere.',
  },
  {
    name:        'APPLE_CERTIFICATE',
    owner:       'certificates',
    targets:     [],
    group:       'kept',
    secret:      false,
    required:    false,
    heldAt:      inAppleFolder('certificates/{type}.cer'),
    description: 'A signing certificate Apple issued, one per type: downloaded or made by the certificates service.',
  },
  {
    name:        'APPLE_CERTIFICATE_REQUEST',
    owner:       'certificates',
    targets:     [],
    group:       'kept',
    secret:      false,
    required:    false,
    heldAt:      inAppleFolder('csr/{type}/request.csr'),
    description: 'The request a certificate is issued from, one per type, used again for the next one.',
  },
  {
    name:        'APPLE_PRIVATE_KEY',
    owner:       'certificates',
    targets:     [],
    group:       'kept',
    secret:      true,
    required:    false,
    heldAt:      inAppleFolder('csr/{type}/private.key'),
    description: 'The private key of a request, one per type: a certificate signs only with the key it was asked for with, so losing it loses the certificate.',
  },
  {
    name:        'APPLE_PROFILE',
    owner:       'certificates',
    targets:     [],
    group:       'kept',
    secret:      false,
    required:    false,
    heldAt:      inAppleFolder('profiles/{brandId}/{type}/{platform}.mobileprovision'),
    description: 'A provisioning profile, one per brand, certificate type and platform: it binds one bundle ID, so no two brands share one.',
  },
];

/** The row of a push key's id: the name its file goes by. */
const pushKeyId = (name, environment) => ({
  name,
  owner:       'certificates',
  answerLevel: 'company',
  targets:     [],
  group:       'apple',
  secret:      false,
  required:    false,
  description: `The id of the ${environment} push key, which names its file AuthKey_<id>.p8. \`omega manage\` reads it off the file a person downloads and saves it for every brand of the company, since one key serves every app of the Apple team.`,
});

/** The row of a push key: the file omega keeps, and the one value a backend gets of it. */
const pushKey = (name, environment) => ({
  name,
  owner:       'certificates',
  targets:     ['backend'],
  group:       'apple',
  secret:      true,
  required:    false,
  requiredWhen: sendsPush('backend', environment),
  delivery:    { backend: 'env' },
  heldAt:      inAppleFolder('AuthKey_{keyId}.p8'),
  description: `The ${environment} push key a backend sends with: the key, its id and the team's id as one line of base64. Leave it empty: each build and each deploy works it out from the kept .p8, for a brand with an app that is sent to from its backend. A value typed here wins over that.`,
});

// The push keys of the Apple team, and the copy an installed app reads on the owner's computer.
// Their `targets` are the one list of who may get a key (apple-apps.js, applePushSenders)
const APPLE_PUSH_ROWS = [
  pushKeyId('APPLE_PUSH_KEY_ID_SANDBOX', 'sandbox'),
  pushKeyId('APPLE_PUSH_KEY_ID_PRODUCTION', 'production'),
  pushKey('APPLE_PUSH_KEY_SANDBOX', 'sandbox'),
  pushKey('APPLE_PUSH_KEY_PRODUCTION', 'production'),
  {
    name:        'APPLE_PUSH_KEY_COPY',
    owner:       'certificates',
    targets:     ['desktop'],
    group:       'kept',
    secret:      true,
    required:    false,
    heldAt:      { machine: 'push-keys/{companyId}.json' },
    description: 'This computer\'s own copy of the push keys, one file for each company: an installed desktop app has no brand folder beside it and holds no key itself. `omega manage` writes it, and no build and no deploy carries it.',
  },
];

module.exports = { APPLE_SIGNING, APPLE_FILE_KEYS, APPLE_PUSH_ROWS };
