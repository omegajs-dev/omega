/**
 * The one line for a permission a key or a sign-in lacks: what it is, what does not work
 * without it, and the way to add it, which the row of the env schema decides.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { envSchemaEntry, permissionLine, refusedCall } = require('../../src/index.js');

const PROFILE_PAGE = 'https://dash.cloudflare.com/profile/api-tokens';
const ACCOUNT_PAGE = 'https://dash.cloudflare.com/?to=/:account/settings/api-tokens';

/** The line for the permission `name` of a row, on a run with `env`. */
const lineOf = (key, name, { env = {}, said } = {}) => permissionLine(key, envSchemaEntry(key).permissions.find((permission) => permission.name === name), { env, said });

describe('env-permissions', () => {
  for (const [whose, prefix, pages] of [
    ['a token the account owns', 'cfat_', [ACCOUNT_PAGE]],
    ['a person\'s token', 'cfut_', [PROFILE_PAGE]],
    ['an older token, which says neither,', '', [ACCOUNT_PAGE, PROFILE_PAGE]],
  ]) {
    test(`${whose} is sent to ${pages.length > 1 ? 'both pages' : 'its own page'}, and the line holds no part of it`, () => {
      const env = { CLOUDFLARE_TOKEN: `${prefix}made-up-secret` };

      const line = lineOf('CLOUDFLARE_TOKEN', 'Zone > DNS > Edit', { env, said: 'Authentication error' });

      assert.ok(line.startsWith('CLOUDFLARE_TOKEN is missing the permission "Zone > DNS > Edit": without it omega cannot write the zone\'s DNS records. Add it at '), line);
      assert.deepStrictEqual([ACCOUNT_PAGE, PROFILE_PAGE].filter((page) => line.includes(page)), pages, line);
      assert.ok(line.endsWith(' (Cloudflare said: Authentication error)'), line);
      assert.deepStrictEqual([prefix, 'made-up-secret'].filter((part) => part && line.includes(part)), [], line);
    });
  }

  for (const [key, name, service, page] of [
    ['SENTRY_AUTH_TOKEN', 'team:write', 'Sentry', 'https://sentry.io/settings/account/api/auth-tokens/'],
    ['META_ACCESS_TOKEN', 'ads_management', 'Meta', 'https://business.facebook.com/settings/system-users'],
  ]) {
    test(`${service}'s token cannot be changed once made, so the line asks for a new one at its page`, () => {
      const line = lineOf(key, name, { env: { [key]: 'made-up' }, said: 'no access' });

      assert.ok(line.startsWith(`${key} is missing the permission "${name}"`), line);
      assert.ok(line.endsWith(`. Make a new token with it at ${page} (${service} said: no access)`), line);
    });
  }

  // An update's address names a list of rules by its id, so the phase in the body tells which it is
  test('a refused write of the request header rules is told as the permission it needs', () => {
    const call = 'PUT /zones/zone-1/rulesets/rs-1 {"rules":[],"kind":"zone","phase":"http_request_late_transform"}';

    const { message } = refusedCall(new Error('Cloudflare API Error'), { key: 'CLOUDFLARE_TOKEN', call, said: 'Authentication error', env: {} });

    assert.ok(message.startsWith('CLOUDFLARE_TOKEN is missing the permission "Zone > Transform Rules > Edit": '), message);
  });

  // A check asks nothing of the service that could be quoted, so its line ends on what to do
  test('GitHub\'s sign-in is given the command that adds the one permission', () => {
    const line = lineOf('GH_TOKEN', 'workflow');

    assert.ok(line.startsWith('The GitHub sign-in is missing the permission "workflow": without it omega cannot put the deploy\'s workflow files in the repo. '), line);
    assert.ok(line.includes('gh auth refresh -h github.com -s workflow'), line);
    assert.ok(!line.includes('said:'), line);
  });

  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    test(`a ${name} takes the place of GitHub's sign-in, so the line names it and its page, and no command`, () => {
      const { url } = envSchemaEntry('GH_TOKEN');
      assert.match(String(url), /^https:\/\/github\.com\//);

      const line = lineOf('GH_TOKEN', 'admin:org', { env: { [name]: 'made-up' }, said: 'no access' });

      assert.ok(line.startsWith(`${name} is missing the permission "admin:org"`), line);
      assert.ok(line.endsWith(`Add it at ${url} (GitHub said: no access)`), line);
    });
  }

  test('Google\'s sign-in is done again, with every box ticked', () => {
    const line = lineOf('GOOGLE_SIGN_IN', 'View your AdSense data');

    assert.ok(line.startsWith('The Google sign-in is missing the permission "View your AdSense data": without it omega cannot read the site\'s state in AdSense. '), line);
    assert.match(line, /Sign in again and tick every box/);
  });
});
