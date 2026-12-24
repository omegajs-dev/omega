/**
 * PASTED_SECRETS and shownPieces(text, value): the made-up secrets a person pastes
 * where a key of `.env` wants a file's path, and what of one a printed text shows.
 */

// The label is apart from its dashes, so no scanner takes this file for a real key
const LABEL = 'PRIVATE KEY';

// A .p8's own text, a certificate as base64 whose line breaks became spaces (longer than any
// file's name), and a password. Base64 with its line breaks is a file omega takes, so not here.
const PASTED_SECRETS = [
  [
    `-----BEGIN ${LABEL}-----`,
    'MIGTAgEAMBMGByqGSM49/gEGCCqGSM49AwEHBHkwdwIBAQQgFixtureFixtureFi',
    'xtureFixtureFixtureFixtureFixturefixtureFixture/fixtureFIXTURE00',
    `-----END ${LABEL}-----`,
  ].join('\n'),
  Array(60).fill('MIIKvwIBAzCC/n8GCSqGSIb3DQEHAaCCCnAEggpsMIIKaDCCBR8GCSqGSIb3DQEH').join(' '),
  'correct-horse-battery-staple',
];

/**
 * The pieces of `value`, 8 characters each, that `text` holds: a text that shows only the
 * start of a secret is caught too.
 * @param {string} text - What was printed or thrown
 * @param {string} value - The secret, 8 characters or longer
 * @returns {string[]} Empty when the text shows none of it
 */
function shownPieces(text, value) {
  return value.match(/.{8}/g).filter((piece) => text.includes(piece));
}

module.exports = { PASTED_SECRETS, shownPieces };
