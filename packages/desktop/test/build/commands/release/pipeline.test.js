// Build-layer tests for the release pipeline modules.
// We don't actually run electron-builder or signtool: those are external tools.
// We verify the modules load cleanly, export the right shape, and dispatch correctly.

const path    = require('path');
const fs      = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../../dist/vendor/devkit/test/recorded-tools.js');
const { inProject } = require('../../../lib/_in-project.js');
const { WINDOWS_SIGNING_STRATEGIES, WINDOWS_CLOUD_PROVIDERS } = require('../../../../dist/vendor/config/index.js');

// Helper: stage a consumer dir with config/omega.json5 containing the given
// platforms.windows.signing.strategy (under targets.desktop in the raw file). Returns the
// abs path to the temp dir; caller is responsible for chdir'ing into it.
function stageStrategyConfig({ strategy, cloudProvider }) {
  const tmp = mkTmp('desktop-sign-');
  fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
  const signing = { strategy };
  if (cloudProvider) signing.cloud = { provider: cloudProvider };
  fs.writeFileSync(
    path.join(tmp, 'config', 'omega.json5'),
    JSON.stringify({ targets: { desktop: { type: 'desktop', platforms: { windows: { signing } } } } }),
  );
  return tmp;
}

// Helper: stage a brand monorepo with one desktop target, so the seed-mode walk
// (config/omega.json5 at the root, the target under targets/) sees a real brand.
// Returns the target's folder.
function stageBrand(config) {
  const brandRoot = mkTmp('desktop-brand-');
  const targetDir = path.join(brandRoot, 'targets', 'desktop');
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify(config));
  return targetDir;
}

/**
 * Provision the releases repo from a staged brand's desktop target, on an env whose `gh` is a stand-in.
 * @param {object} config - The brand's config, written to disk
 * @param {object} [answers] - What that `gh` answers, as `recordTools` takes it
 * @param {{dryRun?: boolean}} [options] - The precheck's own options for this run
 * @returns {Promise<{ran: string[], said: string}>} Each `gh` call, and every line logged
 */
async function provision(config, answers = {}, options = {}) {
  const { env, ran } = recordTools({ gh: answers });
  const lines = [];
  const note = (line) => lines.push(line);
  await inProject(stageBrand(config), ({ provisionReleaseRepos }) => provisionReleaseRepos({ log: note, warn: note, env, ...options }), 'commands/lib/deploy-precheck.js', { env });
  return { ran: ran(), said: lines.join('\n') };
}

// The releases repo of the brand below, and the read of it that finds none.
const RELEASES = 'Acme-Org/acme-releases';
const MISSING = { status: 1, stderr: 'gh: Not Found (HTTP 404)' };

/** The read of a releases repo that holds this description. */
const holding = (description) => ({ stdout: JSON.stringify({ full_name: RELEASES, private: false, description }) });

/** Provision that brand's releases repo over a `gh` that answers `read` for it, and takes each write. */
function provisionOver(read, options) {
  return provision({
    brand: { id: 'acme' },
    repo: { provider: 'github', owner: 'Acme-Org' },
    targets: { desktop: { type: 'desktop' } },
  }, { [`api repos/${RELEASES} -X`]: { stdout: '{}' }, [`api repos/${RELEASES}`]: read }, options);
}

describe('release pipeline: package / release / sign-windows / notarize hook', () => {
  const step = steps();

  test('deploy-precheck: provisions <owner>/<brand.id>-releases PUBLIC through the devkit ensureRepo', { skip: NO_RECORDED_TOOLS }, step(async () => {
    const { ran, said } = await provision({
      brand: { id: 'acme' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop' } },
    }, { 'api repos/Acme-Org/acme-releases': { status: 1, stderr: 'gh: Not Found (HTTP 404)' } });

    const create = ran.find((call) => call.startsWith('gh repo '));
    assert.ok(create.startsWith('gh repo create Acme-Org/acme-releases --public '), create);
    // A release needs a tag and a tag needs a commit: this is the one repo
    // that is created WITH one.
    assert.ok(create.endsWith(' --add-readme'), create);
    assert.ok(said.includes('created Acme-Org/acme-releases'), said);
  }));

  // An existing repo is held to the description a fresh one is created with, so the case reads it off that create
  test('deploy-precheck: an existing releases repo says it was updated when its description had changed, and only then', { skip: NO_RECORDED_TOOLS }, step(async () => {
    const fresh = await provisionOver(MISSING);
    const [, declared] = fresh.ran.find((call) => call.startsWith('gh repo create ')).match(/ --description (.+) --add-readme$/);

    const changed = await provisionOver(holding('Typed by hand on GitHub'));
    const equal = await provisionOver(holding(declared));

    assert.match(changed.said, /updated.*Acme-Org\/acme-releases|Acme-Org\/acme-releases.*updated/);
    assert.doesNotMatch(equal.said, /updated/);
    assert.deepStrictEqual(equal.ran, [`gh api repos/${RELEASES}`], 'the read alone: nothing to write');
  }));

  for (const [state, read, planned] of [
    ['is missing', MISSING, /DRY RUN, planned: create Acme-Org\/acme-releases/],
    ['has another description', holding('Typed by hand on GitHub'), /DRY RUN, planned: Acme-Org\/acme-releases: description -> /],
  ]) {
    test(`deploy-precheck: a dry run over a releases repo that ${state} prints the plan and writes nothing`, { skip: NO_RECORDED_TOOLS }, step(async () => {
      const { ran, said } = await provisionOver(read, { dryRun: true });

      assert.match(said, planned);
      assert.doesNotMatch(said, /created|updated/);
      assert.deepStrictEqual(ran, [`gh api repos/${RELEASES}`], 'the read alone');
    }));
  }

  test('deploy-precheck: a config that names no owner warns and creates nothing', step(async () => {
    const { ran, said } = await provision({ brand: { id: 'acme' }, targets: { desktop: { type: 'desktop' } } });

    assert.deepStrictEqual(ran, []);
    assert.ok(said.includes('repo.owner'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('repo.owner')}`);
    assert.ok(said.includes('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.')}`);
  }));

  test('deploy-precheck: `releases: false` never asks GitHub for a releases repo', { skip: NO_RECORDED_TOOLS }, step(async () => {
    const { ran } = await provision({
      brand: { id: 'acme' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases: false } },
    });

    assert.deepStrictEqual(ran, []);
  }));

  test('finalize-release: --publish flips the release in the config\'s releases repo', step(async () => {
    const finalizeRelease = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'finalize-release.js'));
    const targetDir = stageBrand({
      brand: { id: 'acme' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases: {} } },
    });
    fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-desktop', version: '1.2.3' }));

    const asked = [];
    const flipped = [];
    const octokit = {
      // The release is found by LISTING, drafts included.
      paginate: async (route, args) => {
        asked.push(`${args.owner}/${args.repo}`);
        return [{ id: 7, tag_name: 'v1.2.3', draft: true, prerelease: false, created_at: '2026-09-08T01:31:00Z' }];
      },
      rest: {
        repos: {
          listReleases: () => {},
          updateRelease: async (args) => { flipped.push(args.release_id); return { data: {} }; },
          listReleaseAssets: async () => ({ data: [{ name: 'latest.yml' }, { name: 'latest-mac.yml' }, { name: 'latest-linux.yml' }] }),
        },
      },
    };

    // finalize-release reads the cwd, with no seam to hand it a target.
    const cwd = process.cwd();
    process.chdir(targetDir);
    try {
      await finalizeRelease({ publish: true, octokit, env: ownEnv({ GH_TOKEN: 'ghp_test_fake_token_for_unit_test' }) });
    } finally {
      process.chdir(cwd);
    }

    // v<version> in the brand's ONE releases repo: the same address the build
    // baked into the update feed, and the draft carrying that tag is the one
    // flipped to published.
    assert.deepStrictEqual(asked, ['Acme-Org/acme-releases']);
    assert.deepStrictEqual(flipped, [7]);
  }));

  test('gulp/package.js exports a function', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'package.js'));
    assert.strictEqual(typeof mod, 'function');
  }));

  test('gulp/release.js exports a function', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'release.js'));
    assert.strictEqual(typeof mod, 'function');
  }));

  test('gulp/build-config.js exports a function (already-tested separately, smoke check here)', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    assert.strictEqual(typeof mod, 'function');
  }));

  test('commands/sign-windows.js exports an async function', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
    assert.strictEqual(typeof mod, 'function');
  }));

  test('sign-windows: --smoke off Windows refuses as Windows-only before it reads any signing setting', step(async (t) => {
    if (process.platform === 'win32') return t.skip('the refusal is off Windows only');
    const { execFile } = require('child_process');
    const signWindowsPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js');
    const signing = { WIN_EV_TOKEN_PATH: 'C:\\token\\eTPKCS11.dll', WIN_CSC_KEY_PASSWORD: 'not-a-real-password', SIGNTOOL_PATH: 'C:\\sdk\\signtool.exe' };
    const worlds = { all: signing, some: { WIN_EV_TOKEN_PATH: signing.WIN_EV_TOKEN_PATH, WIN_CSC_KEY_PASSWORD: signing.WIN_CSC_KEY_PASSWORD }, none: {} };
    // The runner home is fixed when the command is first required, so each
    // world runs it in a fresh node whose environment is that world alone.
    const script = `require(${JSON.stringify(signWindowsPath)})({ smoke: true }).then(() => null, (error) => error.message)
          .then((threw) => process.stdout.write('\\nSMOKE_RESULT' + JSON.stringify({ threw })));`;
    const home = mkTmp('desktop-runner-home-');

    for (const [world, values] of Object.entries(worlds)) {
      const env = { ...process.env, ...values, OMEGA_RUNNER_HOME: home };
      for (const key of Object.keys(signing)) if (!(key in values)) delete env[key];
      const stdout = await new Promise((resolve, reject) => {
        execFile(process.execPath, ['-e', script], { env }, (error, out) => (error ? reject(error) : resolve(out)));
      });
      const { threw } = JSON.parse(stdout.split('\nSMOKE_RESULT').pop());
      assert.ok(threw.includes('Windows-only'), `${world} set`);
      assert.doesNotMatch(threw, /WIN_EV_TOKEN_PATH|WIN_CSC_KEY_PASSWORD|SIGNTOOL_PATH/, `${world} set`);
      assert.strictEqual(fs.existsSync(path.join(home, ENV_FILE)), false, `${world} set: a runner settings file`);
    }
  }));

  test('sign-windows: --target with non-existent file throws', step(async () => {
    const signWindows = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
    let threw;
    try {
      await signWindows({ target: '/nonexistent/binary.exe' });
    } catch (e) { threw = e; }
    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /--target file does not exist/);
  }));

  test('sign-windows: errors clearly when no input directory exists', step(async () => {
    const signWindows = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
    let threw;
    try {
      await signWindows({ in: '/nonexistent/path/that/does/not/exist' });
    } catch (e) {
      threw = e;
    }
    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /does not exist/);
  }));

  test('sign-windows: cloud strategy with unknown provider throws a clear error', step(async () => {
    const signWindows = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
    // Stage a consumer dir with strategy='cloud' + a bogus provider in config.
    const tmp = stageStrategyConfig({ strategy: 'cloud', cloudProvider: 'imaginary-provider-xyz' });
    fs.writeFileSync(path.join(tmp, 'fake.exe'), 'fake');

    // sign-windows reads the config from the process' one cwd, with no seam to hand it a root.
    const origCwd = process.cwd();
    process.chdir(tmp);

    try {
      let threw;
      try {
        await signWindows({ in: tmp, out: path.join(tmp, 'signed') });
      } catch (e) {
        threw = e;
      }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('imaginary-provider-xyz'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('imaginary-provider-xyz')}`);
      const supported = `Supported: ${WINDOWS_CLOUD_PROVIDERS.join(', ')}.`;
      assert.ok(threw.message.includes(supported), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(supported)}`);
    } finally {
      process.chdir(origCwd);
    }
  }));

  // No cloud provider signer ships, so a declared provider is refused by name
  // rather than looked up in a module directory that does not exist.
  test('sign-windows: cloud strategy with a declared provider refuses, naming it', step(async () => {
    const signWindows = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
    const tmp = stageStrategyConfig({ strategy: 'cloud', cloudProvider: 'azure' });
    fs.writeFileSync(path.join(tmp, 'fake.exe'), 'fake');

    // sign-windows reads the config from the process' one cwd, with no seam to hand it a root.
    const origCwd = process.cwd();
    process.chdir(tmp);

    try {
      let threw;
      try {
        await signWindows({ in: tmp, out: path.join(tmp, 'signed') });
      } catch (e) {
        threw = e;
      }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('azure'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('azure')}`);
      assert.ok(!threw.message.includes('sign-providers'), `expected ${JSON.stringify(threw.message)} not to include ${JSON.stringify('sign-providers')}`);
    } finally {
      process.chdir(origCwd);
    }
  }));

  test('sign-windows: cloud strategy without provider throws', step(async () => {
    const signWindows = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
    const tmp = stageStrategyConfig({ strategy: 'cloud' });
    fs.writeFileSync(path.join(tmp, 'fake.exe'), 'fake');

    // sign-windows reads the config from the process' one cwd, with no seam to hand it a root.
    const origCwd = process.cwd();
    process.chdir(tmp);

    try {
      let threw;
      try {
        await signWindows({ in: tmp });
      } catch (e) {
        threw = e;
      }
      assert.notStrictEqual(threw, undefined);
      assert.match(threw.message, /no provider set/);
    } finally {
      process.chdir(origCwd);
    }
  }));

  test('sign-windows: unknown strategy throws', step(async () => {
    const signWindows = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
    const tmp = stageStrategyConfig({ strategy: 'banana' });
    fs.writeFileSync(path.join(tmp, 'fake.exe'), 'fake');

    // sign-windows reads the config from the process' one cwd, with no seam to hand it a root.
    const origCwd = process.cwd();
    process.chdir(tmp);

    try {
      let threw;
      try {
        await signWindows({ in: tmp });
      } catch (e) {
        threw = e;
      }
      assert.notStrictEqual(threw, undefined);
      assert.match(threw.message, /Unknown Windows signing strategy/);
      const supported = `Supported: ${WINDOWS_SIGNING_STRATEGIES.join(', ')}.`;
      assert.ok(threw.message.includes(supported), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(supported)}`);
    } finally {
      process.chdir(origCwd);
    }
  }));

  test('notarize hook: skipped on non-darwin platforms', step(async () => {
    const notarize = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'hooks', 'notarize.js'));
    // Just confirms it returns cleanly without env vars when platform isn't darwin.
    const result = await notarize({
      electronPlatformName: 'win32',
      appOutDir: '/tmp',
      packager: { appInfo: { productFilename: 'test' } },
    });
    assert.strictEqual(result, undefined);
  }));

  test('notarize hook: invokes consumer hook at hooks/notarize/post (not hooks/notarize.js)', step(() => {
    // A source-text guard: the live call needs a fake API key and an .app bundle,
    // so this asserts the path at the call site.
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'hooks', 'notarize.js'), 'utf8');
    assert.ok(src.includes("runConsumerHook('notarize/post'"), `expected ${JSON.stringify(src)} to include ${JSON.stringify("runConsumerHook('notarize/post'")}`);
    assert.doesNotMatch(src, /runConsumerHook\(['"]notarize['"]/);
  }));

  test('default scaffold ships hooks/notarize/post.js (not hooks/notarize.js)', step(() => {
    const defaultsHooks = path.join(__dirname, '..', '..', '..', '..', 'dist', 'defaults', 'hooks');
    assert.strictEqual(fs.existsSync(path.join(defaultsHooks, 'notarize', 'post.js')), true);
    assert.strictEqual(fs.existsSync(path.join(defaultsHooks, 'notarize.js')), false);
  }));

  // A mac build that reaches this hook is one this
  // framework ships, so credentials it cannot find stop the build.
  test('notarize hook: THROWS when the API key env vars are missing', step(async () => {
    const notarize = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'hooks', 'notarize.js'));
    await assert.rejects(async () => notarize({
      electronPlatformName: 'darwin',
      appOutDir: '/tmp',
      packager: { appInfo: { productFilename: 'test' } },
    }, { env: ownEnv(['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) }), { message: /APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are required/ });
  }));
});
