/**
 * `@omega.js/manager/github`: the door a brand's own publisher takes its repo and
 * its push from. A script in a folder of its own requires it as an installed
 * brand does. git is real, over a bare repo in place of github.com, and `gh` is a
 * stand-in, so nothing leaves this machine.
 */
const { describe, test, mkTmp, runOk, verbEnv, writeLinkedTree } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');

const MANAGER = path.resolve(__dirname, '..', '..');

const PUBLISHER = `const { ensureRepo, pushFolder } = require('@omega.js/manager/github');
const repo = { owner: 'acme', name: 'acme-theme' };
ensureRepo({ ...repo, private: false, description: 'The Acme theme' });
pushFolder({ ...repo, dir: 'theme', branch: 'main', message: 'release', keepHistory: true })
  .then(({ sha }) => console.log(sha));
`;

describe('github-export', () => {
  test('a brand\'s own script publishes a folder twice, and the branch keeps both commits', { skip: NO_RECORDED_TOOLS }, () => {
    const brand = writeLinkedTree({ 'publish.js': PUBLISHER, 'theme/theme.css': 'body { color: red; }\n' }, 'omega-publisher-', { '@omega.js/manager': MANAGER });
    const remote = mkTmp('omega-publisher-remote-');
    runOk('git', ['init', '-q', '--bare', remote]);
    jetpack.write(path.join(brand, 'gitconfig'), `[user]\n\tname = Fixture\n\temail = fixture@example.com\n[url "${remote}"]\n\tinsteadOf = https://github.com/acme/acme-theme.git\n`);
    const { env: { PATH } } = recordTools({
      gh: { 'api repos/acme/acme-theme': { stdout: JSON.stringify({ full_name: 'acme/acme-theme', private: false, homepage: '', description: 'The Acme theme' }) } },
    });
    const env = verbEnv(
      { PATH, GIT_CONFIG_GLOBAL: path.join(brand, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' },
      (key) => key.startsWith('GIT_') || ['GH_TOKEN', 'GITHUB_TOKEN'].includes(key),
    );
    const publish = () => runOk(process.execPath, ['publish.js'], { cwd: brand, env }).trim();

    const first = publish();
    jetpack.write(path.join(brand, 'theme', 'theme.css'), 'body { color: blue; }\n');
    const second = publish();

    assert.deepStrictEqual(runOk('git', ['rev-list', 'main'], { cwd: remote }).trim().split('\n'), [second, first]);
  });
});
