// Tests for the wave-2 security fix-batch (cp259): env-secret writeback
// (MGR-5), webhook-URL redaction (MGR-1), and token-store file modes (MGR-8).

const { describe, test } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { writeEnvValue } = require('../src/lib/env-secret.js');
const { envLine } = require('@omega.js/config');
const dotenv = require('dotenv');
const { redactWebhookUrl, buildWebhookUrl } = require('../src/services/payment/lib/payment-utils.js');
const { GoogleOAuth2Client } = require('../src/lib/google-auth.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'omega-secfix-'));
}

describe('security-fixes', () => {
  test('envLine writes quotes and backslashes raw, a newline as the two characters \\n', () => {
    assert.strictEqual(envLine('K', 'plain'), 'K="plain"');
    assert.strictEqual(envLine('K', 'a"b'), 'K="a"b"');
    assert.strictEqual(envLine('K', 'a\\b'), 'K="a\\b"');
    assert.strictEqual(envLine('K', 'a\nb'), 'K="a\\nb"');
  });

  test('writeEnvValue appends through envLine, and dotenv reads the value back as given', () => {
    const root = tmpDir();
    writeEnvValue(root, 'OMEGA_TEST_SECRET', 'pa"ss\\\nword');

    const content = fs.readFileSync(path.join(root, '.env'), 'utf8');
    assert.ok(content.includes('OMEGA_TEST_SECRET="pa"ss\\\\nword"'), `unexpected: ${content}`);
    assert.strictEqual(dotenv.parse(content).OMEGA_TEST_SECRET, 'pa"ss\\\nword');
  });

  test('writeEnvValue refuses a value that would run into the next line, naming the key only', () => {
    const root = tmpDir();
    // A trailing backslash escapes the closing quote, so dotenv reads on to the
    // next quote in the file when only a comment follows it.
    fs.writeFileSync(path.join(root, '.env'), 'OMEGA_TEST_SECRET="old"\n# a note ending in a quote"\n');

    assert.throws(() => writeEnvValue(root, 'OMEGA_TEST_SECRET', 'ends-secret\\'), (error) => {
      assert.match(error.message, /OMEGA_TEST_SECRET/);
      assert.ok(!error.message.includes('ends-secret'), 'the value never reaches the message');
      return true;
    });
    assert.strictEqual(fs.readFileSync(path.join(root, '.env'), 'utf8').includes('ends-secret'), false, 'nothing is written');
  });

  test('writeEnvValue replace path does not expand $-patterns in the secret', () => {
    const root = tmpDir();
    writeEnvValue(root, 'OMEGA_TEST_SECRET', 'first-value');
    // $& and $1 are String.replace expansion patterns — a replacer function
    // must deliver them verbatim
    writeEnvValue(root, 'OMEGA_TEST_SECRET', 'weird$&pass$1word');

    const content = fs.readFileSync(path.join(root, '.env'), 'utf8');
    assert.ok(content.includes('OMEGA_TEST_SECRET="weird$&pass$1word"'), `unexpected: ${content}`);
    assert.ok(!content.includes('first-value'), 'old value should be replaced');
  });

  test('writeEnvValue replaces every assignment of the key, the export and indented forms included', () => {
    for (const later of ['export MY_SECRET="b"', '  MY_SECRET="b"']) {
      const root = tmpDir();
      fs.writeFileSync(path.join(root, '.env'), `MY_SECRET="a"\n${later}\n`);
      writeEnvValue(root, 'MY_SECRET', 'new');

      const content = fs.readFileSync(path.join(root, '.env'), 'utf8');
      assert.strictEqual(content.match(/^\s*(?:export\s+)?MY_SECRET\s*=/gm).length, 1, later);
      assert.strictEqual(dotenv.parse(content).MY_SECRET, 'new');
    }
  });

  test('writeEnvValue replaces a multi-line quoted value whole', () => {
    const root = tmpDir();
    // A marked file: its Custom section is kept verbatim, so nothing but the
    // writer can drop a continuation line
    writeEnvValue(root, 'OTHER', 'x');
    fs.appendFileSync(path.join(root, '.env'), 'MY_SECRET="first\nsecond"\n');
    writeEnvValue(root, 'MY_SECRET', 'new');

    const content = fs.readFileSync(path.join(root, '.env'), 'utf8');
    assert.strictEqual(content.includes('second'), false, `a continuation line survived: ${content}`);
    assert.deepStrictEqual(dotenv.parse(content), { MY_SECRET: 'new', OTHER: 'x' });
  });

  test('redactWebhookUrl masks the key param and keeps the rest', () => {
    const brandConfig = { brand: { url: 'https://example.com' } };
    process.env.OMEGA_WEBHOOK_KEY = 'super-secret-key';
    const url = buildWebhookUrl(brandConfig, 'stripe');
    const redacted = redactWebhookUrl(url);

    assert.ok(url.includes('key=super-secret-key'));
    assert.ok(!redacted.includes('super-secret-key'), redacted);
    assert.ok(redacted.includes('key=***'), redacted);
    assert.ok(redacted.includes('provider=stripe'), redacted);
  });

  test('saveTokens writes the token store 0600 in a 0700 dir', { skip: process.platform === 'win32' }, () => {
    const root = tmpDir();
    const storePath = path.join(root, 'auth', 'google-tokens.json');
    const client = new GoogleOAuth2Client({ tokenStorePath: storePath, scopes: ['a'] });

    client.saveTokens({ refresh_token: 'fake', access_token: 'fake' });

    const fileMode = fs.statSync(storePath).mode & 0o777;
    const dirMode = fs.statSync(path.dirname(storePath)).mode & 0o777;
    assert.strictEqual(fileMode, 0o600);
    assert.strictEqual(dirMode, 0o700);

    // Pre-existing loose file AND directory both get tightened on the next save
    fs.chmodSync(storePath, 0o644);
    fs.chmodSync(path.dirname(storePath), 0o755);
    client.saveTokens({ access_token: 'fake2' });
    assert.strictEqual(fs.statSync(storePath).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(path.dirname(storePath)).mode & 0o777, 0o700);
  });
});
