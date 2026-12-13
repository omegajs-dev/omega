// Build-layer tests for the release pipeline modules.
// We don't actually run electron-builder or signtool: those are external tools.
// We verify the modules load cleanly, export the right shape, and dispatch correctly.

require('../../../../dist/vendor/devkit/test/temp-home.js');
const path    = require('path');
const fs      = require('fs');
const os      = require('os');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');
const { WINDOWS_SIGNING_STRATEGIES, WINDOWS_CLOUD_PROVIDERS } = require('../../../../dist/vendor/config/index.js');

// Helper: stage a consumer dir with config/omega.json5 containing the given
// platforms.windows.signing.strategy (under targets.desktop in the raw file). Returns the
// abs path to the temp dir; caller is responsible for chdir'ing into it and cleaning up.
function stageStrategyConfig({ strategy, cloudProvider }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-sign-'));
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
// Returns { brandRoot, targetDir }.
function stageBrand(config) {
  const brandRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-brand-'));
  const targetDir = path.join(brandRoot, 'targets', 'desktop');
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify(config));
  return { brandRoot, targetDir };
}

describe('release pipeline: package / release / sign-windows / notarize hook', () => {
  const step = steps();

  test('deploy-precheck: provisions <owner>/<brand.id>-releases PUBLIC through the devkit ensureRepo', step(async () => {
    const { provisionReleaseRepos } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'lib', 'deploy-precheck.js'));
    const calls = [];
    const lines = [];

    await provisionReleaseRepos({
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      config: { brand: { id: 'omega-playground' }, repo: { provider: 'github', owner: 'Omega-JS-Stack' }, releases: {} },
      // The ONE github boundary: `gh` with an argv array, so the
      // create is readable here exactly as it runs.
      execFn: (file, args) => {
        calls.push({ file, args });
        if (args[0] === 'api') throw new Error('gh api failed: 404 Not Found');
        return '';
      },
    });

    const create = calls.find((call) => call.args[0] === 'repo');
    assert.strictEqual(create.file, 'gh');
    assert.deepStrictEqual(create.args.slice(0, 4), ['repo', 'create', 'Omega-JS-Stack/omega-playground-releases', '--public']);
    // A release needs a tag and a tag needs a commit: this is the one repo
    // that is created WITH one.
    assert.ok(create.args.includes('--add-readme'), `expected ${JSON.stringify(create.args)} to include ${JSON.stringify('--add-readme')}`);
    const said = lines.join('\n');
    assert.ok(said.includes('Omega-JS-Stack/omega-playground-releases'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('Omega-JS-Stack/omega-playground-releases')}`);
  }));

  test('deploy-precheck: a config that names no owner warns and creates nothing', step(async () => {
    const { provisionReleaseRepos } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'lib', 'deploy-precheck.js'));
    const lines = [];

    await provisionReleaseRepos({
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      config: { brand: { id: 'acme' }, releases: {} },
      execFn: () => { throw new Error('gh must not run'); },
    });

    const said = lines.join('\n');
    assert.ok(said.includes('repo.owner'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('repo.owner')}`);
    assert.ok(said.includes('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.')}`);
  }));

  test('finalize-release: --publish flips the release in the config\'s releases repo', step(async () => {
    const finalizeRelease = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'finalize-release.js'));
    const { brandRoot, targetDir } = stageBrand({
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
      await withEnv({ GH_TOKEN: 'ghp_test_fake_token_for_unit_test' }, () => finalizeRelease({ publish: true, octokit }));
    } finally {
      process.chdir(cwd);
      fs.rmSync(brandRoot, { recursive: true, force: true });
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
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-runner-home-'));

    try {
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
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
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
      fs.rmSync(tmp, { recursive: true, force: true });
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
      fs.rmSync(tmp, { recursive: true, force: true });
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
      fs.rmSync(tmp, { recursive: true, force: true });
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
      fs.rmSync(tmp, { recursive: true, force: true });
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
    await withEnv(['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'], async () => {
      await assert.rejects(async () => notarize({
        electronPlatformName: 'darwin',
        appOutDir: '/tmp',
        packager: { appInfo: { productFilename: 'test' } },
      }), { message: /APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are required/ });
    });
  }));
});
