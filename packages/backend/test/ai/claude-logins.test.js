/**
 * Test: a call to Claude carries the login of the provider that makes it, alone
 *
 * `claude-code` bills a subscription and `anthropic` an API key. The SDK reads the
 * login a provider leaves out from the real environment by itself, so each case runs
 * the real `ai.request()` in a child process whose environment holds both.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, runOk } = require('@omega.js/backend/test');

const MODEL_SERVER = path.join(__dirname, '..', 'lib', '_model-server.js');

// One request on the provider it is given, whose headers it writes to a file: a log line shares its stdout
const CHILD = `
  const { mock } = require('node:test');
  const { askModel } = require(${JSON.stringify(MODEL_SERVER)});
  const [provider, file] = process.argv.slice(1);
  const { answer, requests } = askModel({ mock }, { provider, turns: ['It has shipped.'] });
  answer.then(() => require('node:fs').writeFileSync(file, JSON.stringify(requests[0].headers)));
`;

/** The headers this provider's request held, in a process with every login set: the helper sets the two of omega's own. */
function headersSentBy(provider) {
  const file = path.join(mkTmp('claude-logins-'), 'headers.json');
  runOk(process.execPath, ['-e', CHILD, provider, file], { env: ownEnv({ ANTHROPIC_AUTH_TOKEN: 'a-token-of-the-machine' }) });

  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

describe('The login a Claude request carries, with both in the environment', () => {
  test('claude-code sends its token and no API key', () => {
    const headers = headersSentBy('claude-code');

    assert.strictEqual(headers.authorization, 'Bearer model-server-token');
    assert.ok(!Object.hasOwn(headers, 'x-api-key'), 'the API key stays out');
  });

  test('anthropic sends its API key and no token', () => {
    const headers = headersSentBy('anthropic');

    assert.strictEqual(headers['x-api-key'], 'model-server-key');
    assert.ok(!Object.hasOwn(headers, 'authorization'), 'the token stays out');
  });
});
