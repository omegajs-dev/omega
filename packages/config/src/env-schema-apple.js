/**
 * Env schema rows for the Apple signing files a desktop build reads, and the password of the
 * installer's. No service asks for one: a path is typed for a file with a name of its own, and
 * CSC_LINK and APPLE_API_KEY come from the signing tree when nobody types them.
 */
const { holds } = require('./env-when.js');

// A brand that declares Apple signing owes the whole mac set.
const APPLE_SIGNING = holds('certificates.providers.apple');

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
    description: 'Path to the App Store Connect API key (.p8) notarization uses: a full path, or a relative one looked for in the target, then the brand root, then the company\'s folder. Unset, the build derives it from the signing tree (<brand root>/.omega/certificates/apple/AuthKey_<APPLE_API_KEY_ID>.p8, else the one in the company tree). Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.',
  },
];

module.exports = { APPLE_SIGNING, APPLE_FILE_KEYS };
