/**
 * `omega deploy --direct` checks the site it just built right before it publishes: a
 * link or a picture that leads nowhere is named, and the site is published all the same.
 * So it is when the site's own list of excuses is at fault.
 * What the check finds is test/commands/test/link-resolver.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, escapeRegex, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const { directDeploy } = require('../../lib/direct-deploy.js');

const page = (markup) => `<html><body>${markup}</body></html>\n`;

/**
 * Deploy a site of two pages to its end.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string} markup - What the front page holds beside its link to the other page
 * @param {string} [excuses] - The target's config/link-exceptions.json5; none leaves it without one
 * @returns {Promise<{status: number|null, output: string, pushed: string, recorded: string[]}>} How the verb ended, the
 *   branches the website repo has, and the targets with a deploy record
 */
async function deployed(t, markup, excuses) {
  const { begin, pushed, records } = directDeploy({
    'index.html': page(`<a href="/about">About</a>${markup}`),
    'about.html': page('<a href="/">Home</a>'),
  }, { files: excuses ? { 'config/link-exceptions.json5': excuses } : {} });
  const run = begin();
  t.after(() => run.end('SIGKILL'));
  const { status } = await run.done;
  return { status, output: run.output(), pushed: pushed(), recorded: Object.keys(records()) };
}

describe('omega deploy --direct over a site with a dead end', { skip: NO_RECORDED_TOOLS }, () => {
  for (const [what, markup, address, excuses] of [
    ['a link to a page that is not there', '<a href="/pricing">Pricing</a>', '/pricing'],
    ['a late picture that is not there, beside a dead link the site excuses,', '<a href="/careers">Careers</a><img data-lazy="@src /assets/images/team.jpg" src="data:image/gif;base64,R0lGOD" alt="Our team">', '/assets/images/team.jpg', "{ 'index.html': ['/careers'] }\n"],
  ]) {
    test(`${what} is named with its page, and the site is published`, { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
      const { status, output, pushed, recorded } = await deployed(t, markup, excuses);

      assert.strictEqual(status, 0, output);
      assert.match(output, new RegExp(`published all the same[\\s\\S]*${escapeRegex(address)} \\(linked from index\\.html\\)[\\s\\S]*config/link-exceptions\\.json5`));
      assert.doesNotMatch(output, /\/careers \(linked from|links are not checked/);
      assert.strictEqual(pushed, 'gh-pages', output);
      assert.deepStrictEqual(recorded, ['web']);
    });
  }

  test('a dead link the site excuses, beside an excuse for a link that works, is not named: the site is published', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { status, output, pushed, recorded } = await deployed(t, '<a href="/pricing">Pricing</a>', "{ 'index.html': ['/pricing', '/about'] }\n");

    assert.strictEqual(status, 0, output);
    assert.doesNotMatch(output, /published all the same/);
    assert.strictEqual(pushed, 'gh-pages', output);
    assert.deepStrictEqual(recorded, ['web']);
  });

  for (const [what, excuses, reason] of [
    ['a typo', "{ 'index.html': ['/pricing' }\n", /config\/link-exceptions\.json5 cannot be read: JSON5: invalid character '}' at 1:29/],
    ['a check nobody runs', "{ 'index.html': { images: ['/pricing'] } }\n", /config\/link-exceptions\.json5.*"images"/],
  ]) {
    test(`a list of excuses with ${what} is named once, with the reason: no link is checked, and the site is published`, { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
      const { status, output, pushed, recorded } = await deployed(t, '<a href="/pricing">Pricing</a>', excuses);
      const warned = output.split('\n').filter((line) => line.includes('The links are not checked, and the site is published all the same: '));

      assert.strictEqual(status, 0, output);
      assert.strictEqual(warned.length, 1, output);
      assert.match(warned[0], reason);
      assert.doesNotMatch(output, /linked from index\.html/);
      assert.strictEqual(pushed, 'gh-pages', output);
      assert.deepStrictEqual(recorded, ['web']);
    });
  }
});
