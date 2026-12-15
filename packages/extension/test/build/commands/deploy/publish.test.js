// Build-layer test for gulp/tasks/publish.js. A `file:` @omega.js spec is a
// SANCTIONED shape (the CI snapshot lane rewrites every framework to
// `file:../../omega_modules/<pkg>.tgz`), never refused. The store LISTING IDS are
// config (targets.<name>.listings.<browser>.id), and the publish writes NO config:
// the id is pinned on the laptop, by the local scaffold. The task reads its project
// from cwd at REQUIRE time, so each test stages a temp project and requires it fresh.

require('../../../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const gulp = require('gulp');
const { describe, test, steps, ownEnv, captureConsole } = require('@omega.js/extension/test');
const { writeJson } = require('../../../../dist/vendor/devkit/write-json.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../../dist/vendor/devkit/test/recorded-tools.js');
const { SRC, stageProject, inProject } = require('../../../../dist/test/utils/package-project.js');

const TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'publish.js');

// A staged project's package.json at `version`.
const PKG = (version) => `{ "name": "staged-ext", "version": "${version}" }`;

// Each store's credentials, handed to a publish on an env of the case's own.
const FIREFOX_KEYS = { FIREFOX_API_KEY: 'user:firefox-fixture', FIREFOX_API_SECRET: 'firefox-fixture-2' };
const CHROME_KEYS = { CHROME_CLIENT_ID: 'chrome-fixture-1', CHROME_CLIENT_SECRET: 'chrome-fixture-2', CHROME_REFRESH_TOKEN: 'chrome-fixture-3' };

// A Chrome listing a publish can address: the item, under the account that owns it.
const CHROME_LISTING = { id: 'chrome-item-id', publisher: 'chrome-publisher-id' };

// Stage the firefox artifact the publish signs: `web-ext sign` reads
// packaged/firefox/raw, and that manifest's gecko id is the guid AMO gives the
// listing.
function stageGeckoManifest(dir, geckoId) {
  writeJson(path.join(dir, 'packaged', 'firefox', 'raw', 'manifest.json'), {
    manifest_version: 3,
    name: 'Staged',
    version: '2.0.0',
    ...(geckoId ? { browser_specific_settings: { gecko: { id: geckoId } } } : {}),
  });
}

// chrome-webstore-upload-cli's shape for a rejected item (its errorHandler): the
// store's words behind a cross, then four lines of advice, all on stderr, under
// the warning npx prints before it installs the CLI.
const CHROME_ITEM_DETAIL = 'The manifest could not be parsed.';
const CHROME_ADVICE = [
  'Does the dev console require changes?',
  'https://chrome.google.com/webstore/devconsole',
  '',
  'Did you follow the guide to generate the keys?',
  'https://github.com/fregante/chrome-webstore-upload-keys',
];
const CHROME_ITEM_ERROR = [
  'npm warn exec The following package was not found and will be installed: chrome-webstore-upload-cli@4.0.2',
  `❌ ${CHROME_ITEM_DETAIL}`,
  ...CHROME_ADVICE,
].join('\n');

// Run the task's store runner over `stores` in a staged 3.1.4 project, with
// ONE injected shell exec rejecting each lane's command with `stderr(command)`,
// or the task's own exec on `PATH` when `stderr` is omitted. Returns the thrown
// error and every line logged, captured on the case's `t`.
async function publishRejected(t, stores, { stderr, PATH = process.env.PATH }) {
  const tmp = stageProject({ pkg: PKG('3.1.4') });
  stageGeckoManifest(tmp, 'extension@acme.com');

  const lines = captureConsole(t, ['log', 'error']);

  let thrown = null;
  await inProject(tmp, async (task) => {
    await task.publishStores(stores, {
      config: { listings: { chrome: CHROME_LISTING, firefox: { id: 'extension@acme.com' } } },
      executeFn: stderr && (async (command) => { throw new Error(stderr(command)); }),
      env: ownEnv({ ...CHROME_KEYS, ...FIREFOX_KEYS, PATH }),
    }).catch((e) => { thrown = e; });
  }, TASK_PATH);

  return { thrown, lines };
}

describe('publish task: the snapshot lane, the AMO listing metadata, and the release on the brand releases repo', () => {
  const step = steps();

  test('publish mode with a file: @omega.js dependency reaches the zip check, never a local-packages refusal', step(async () => {
    // The exact manifest the snapshot lane pushes: the framework as a
    // packed tarball under omega_modules/. No zips are staged, so the task
    // stops at its own "run build first" line, before any store call.
    const tmp = stageProject({
      pkg: `{ "name": "staged-ext", "version": "3.1.4", "dependencies": { "@omega.js/extension": "file:../../omega_modules/omega.js-extension-0.50.0.tgz" } }`,
    });

    await inProject(tmp, async (task) => {
      const failure = await new Promise((resolve) => task(resolve));
      assert.strictEqual(failure, undefined);
    }, TASK_PATH, { env: ownEnv({ OMEGA_IS_PUBLISH: 'true' }) });
  }));

  // The GitHub release lives in the task: the repo is DERIVED (`<brand.id>-releases` under
  // repo.owner), so no YAML types a repo name, and the tag is namespaced by
  // target so a second extension target publishes beside the first.
  test('the release targets the brand releases repo, tagged per target', step(async () => {
    const tmp = stageProject({
      pkg: PKG('3.1.4'),
      files: { 'packaged/chrome/extension.zip': 'chrome', 'packaged/firefox/extension.zip': 'firefox' },
    });

    const calls = [];
    await inProject(tmp, async (task) => {
      await task.publishToGitHubRelease({
        config: { brand: { id: 'acme' }, repo: { provider: 'github', owner: 'Acme-Org' } },
        execFn: (file, args) => {
          calls.push({ file, args });
          // `release view` answers "no release yet", which is what makes
          // the create run: the create/upload argv is what this pins.
          if (args[1] === 'view') throw new Error('release not found (HTTP 404)');
          return '';
        },
      });
    }, TASK_PATH);

    assert.strictEqual(calls.every((call) => call.file === 'gh'), true);

    const create = calls.find((call) => call.args[1] === 'create');
    assert.deepStrictEqual(create.args.slice(0, 3), ['release', 'create', 'extension-v3.1.4']);
    assert.ok(create.args.includes('--repo'), `expected ${JSON.stringify(create.args)} to include ${JSON.stringify('--repo')}`);
    assert.strictEqual(create.args[create.args.indexOf('--repo') + 1], 'Acme-Org/acme-releases');

    const uploads = calls.filter((call) => call.args[1] === 'upload');
    assert.strictEqual(uploads.length, 2);
    assert.deepStrictEqual(uploads.map((call) => path.basename(call.args[3])), [
      'extension-chrome.zip',
      'extension-firefox.zip',
    ]);
    assert.strictEqual(uploads.every((call) => call.args.includes('--clobber')), true);
    assert.strictEqual(uploads.every((call) => call.args[call.args.indexOf('--repo') + 1] === 'Acme-Org/acme-releases'), true);
  }));

  // AMO reuses the FIRST version's listing forever, so the summary,
  // the categories and the license are needed exactly once, on the publish
  // that CREATES the add-on. Without them a first `web-ext sign` comes back
  // "Bad Request" after a green build, and the listing has to be made by hand.
  test('a FIRST publish signs with --amo-metadata carrying summary, categories and license', step(async () => {
    const tmp = stageProject({
      pkg: `{ "name": "staged-ext", "version": "2.0.0", "license": "UNLICENSED" }`,
      config: `{ brand: { id: 'staged' }, targets: { extension: { type: 'extension' } } }`,
    });
    // The artifact being signed carries the gecko id, which is the guid AMO
    // gives the listing it creates
    stageGeckoManifest(tmp, 'extension@acme.example.com');

    let command = '';
    await inProject(tmp, async (task) => {
      await task.publishToFirefox({
        config: { brand: { description: 'A demo extension for the OMEGA stack.' }, categories: ['privacy-security'] },
        executeFn: async (line) => { command = line; },
        env: ownEnv(FIREFOX_KEYS),
      });
    }, TASK_PATH);

    assert.match(command, /^npx web-ext@\S+ sign /);
    assert.ok(command.includes('--amo-metadata'), `expected ${JSON.stringify(command)} to include ${JSON.stringify('--amo-metadata')}`);
    // The listing is created UNDER the packaged manifest's gecko id: `web-ext
    // sign` reads it from --source-dir and has no --id option
    const sourceDir = `${path.join('packaged', 'firefox', 'raw')}"`;
    assert.ok(command.includes(sourceDir), `expected ${JSON.stringify(command)} to include ${JSON.stringify(sourceDir)}`);
    assert.ok(!command.includes('--id'), `expected ${JSON.stringify(command)} not to include ${JSON.stringify('--id')}`);

    const metadataPath = path.join(tmp, '.temp', 'amo-metadata.json');
    assert.ok(command.includes(metadataPath), `expected ${JSON.stringify(command)} to include ${JSON.stringify(metadataPath)}`);

    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    assert.deepStrictEqual(metadata, {
      summary: { 'en-US': 'A demo extension for the OMEGA stack.' },
      categories: ['privacy-security'],
      version: { license: 'all-rights-reserved' },
    });
  }));

  test('an UPDATE signs with no metadata and no --id: the packaged gecko id addresses the listing', step(async () => {
    const tmp = stageProject({ pkg: PKG('2.0.1') });

    let command = '';
    await inProject(tmp, async (task) => {
      await task.publishToFirefox({
        // A brand with no description at all: an update never composes
        // the metadata, so it can never fail on one either. The declared
        // listing id is what makes it an update.
        config: { listings: { firefox: { id: 'extension@acme.com' } } },
        executeFn: async (line) => { command = line; },
        env: ownEnv(FIREFOX_KEYS),
      });
    }, TASK_PATH);

    assert.ok(!command.includes('--id'), `expected ${JSON.stringify(command)} not to include ${JSON.stringify('--id')}`);
    assert.ok(!command.includes('--amo-metadata'), `expected ${JSON.stringify(command)} not to include ${JSON.stringify('--amo-metadata')}`);
    assert.strictEqual(fs.existsSync(path.join(tmp, '.temp', 'amo-metadata.json')), false);
  }));

  // A publish writes NO config, first or not: it runs on the runner's throwaway
  // checkout, where a write never reaches the brand tree. The id is pinned on the
  // laptop by the local scaffold, before the snapshot this publish rides.
  test('a first firefox publish never writes the brand config: the scaffold pinned the id on the laptop', step(async (t) => {
    const source = `{\n  brand: { id: 'staged', name: 'Staged', description: 'A demo extension.', url: 'https://staged.example.com' },\n  targets: { extension: { type: 'extension' } },\n}\n`;
    const tmp = stageProject({ pkg: PKG('2.0.0'), config: source });
    stageGeckoManifest(tmp, 'extension@staged.example.com');

    const lines = captureConsole(t, ['log']);

    await inProject(tmp, async (task) => {
      await task.publishToFirefox({
        config: { brand: { description: 'A demo extension.' } },
        executeFn: async () => {},
        env: ownEnv(FIREFOX_KEYS),
      });
    }, TASK_PATH);

    assert.strictEqual(fs.readFileSync(path.join(tmp, 'config', 'omega.json5'), 'utf8'), source);
    assert.strictEqual(lines.some((line) => line.includes('= extension@')), false);
  }));

  test('an UPDATE writes nothing back: the id is already the config\'s', step(async () => {
    const source = `{\n  brand: { id: 'staged', name: 'Staged' },\n  targets: { extension: { type: 'extension', listings: { firefox: { id: 'extension@staged.example.com' } } } },\n}\n`;
    const tmp = stageProject({ pkg: PKG('2.0.1'), config: source });
    stageGeckoManifest(tmp, 'extension@staged.example.com');

    await inProject(tmp, async (task) => {
      await task.publishToFirefox({
        config: { listings: { firefox: { id: 'extension@staged.example.com' } } },
        executeFn: async () => {},
        env: ownEnv(FIREFOX_KEYS),
      });
    }, TASK_PATH);

    assert.strictEqual(fs.readFileSync(path.join(tmp, 'config', 'omega.json5'), 'utf8'), source);
  }));

  // A command line is readable by every program on the machine, and an unversioned
  // tool changes a publish by itself. What the stand-in `npx` was started with is
  // what the real tool would be.
  test('each store tool runs at one named version, its keys in its environment and never on its command line', { skip: NO_RECORDED_TOOLS }, step(async (t) => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });
    captureConsole(t, ['log']);

    const started = async (lane, keys, listings, keeps) => {
      const { env: { PATH }, calls } = recordTools({ npx: {} }, { keeps });
      await inProject(tmp, (task) => task[lane]({ config: { listings }, env: ownEnv({ ...keys, PATH }) }), TASK_PATH);
      const [{ args, env }] = calls();
      const command = args.join(' ');
      for (const [name, key] of Object.entries(keys)) assert.ok(!command.includes(key), `${name} is on the command line: ${command}`);
      return { command, env };
    };

    const chrome = await started('publishToChrome', CHROME_KEYS, { chrome: CHROME_LISTING }, ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN']);
    assert.match(chrome.command, /^chrome-webstore-upload-cli@4\.0\.2 .*--extension-id chrome-item-id --publisher-id chrome-publisher-id$/);
    assert.deepStrictEqual(chrome.env, { CLIENT_ID: 'chrome-fixture-1', CLIENT_SECRET: 'chrome-fixture-2', REFRESH_TOKEN: 'chrome-fixture-3' });

    const firefox = await started('publishToFirefox', FIREFOX_KEYS, { firefox: { id: 'extension@acme.com' } }, ['WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET']);
    assert.match(firefox.command, /^web-ext@10\.\d+\.\d+ sign .*--channel listed/);
    assert.deepStrictEqual(firefox.env, { WEB_EXT_API_KEY: 'user:firefox-fixture', WEB_EXT_API_SECRET: 'firefox-fixture-2' });
  }));

  // The chrome and edge ids have no publish that can mint them: the store
  // assigns each when a human creates the listing, so the publish names the
  // config path to paste it into (the manage walk asks for it).
  test('chrome refuses with the CONFIG path when no listing id is declared', step(async () => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });

    let message = '';
    await inProject(tmp, async (task) => {
      await task.publishToChrome({ config: {}, executeFn: async () => {}, env: ownEnv(CHROME_KEYS) })
        .catch((error) => { message = error.message; });
    }, TASK_PATH);

    assert.ok(message.includes('targets.extension.listings.chrome.id'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('targets.extension.listings.chrome.id')}`);
    assert.ok(message.includes('config/omega.json5'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('config/omega.json5')}`);
    assert.ok(!message.includes('CHROME_EXTENSION_ID'), `expected ${JSON.stringify(message)} not to include ${JSON.stringify('CHROME_EXTENSION_ID')}`);
  }));

  test('edge refuses with the CONFIG path when no listing id is declared', step(async () => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });

    let message = '';
    await inProject(tmp, async (task) => {
      await task.publishToEdge({ config: {}, env: ownEnv({ EDGE_CLIENT_ID: 'client', EDGE_API_KEY: 'key' }) })
        .catch((error) => { message = error.message; });
    }, TASK_PATH);

    assert.ok(message.includes('targets.extension.listings.edge.id'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('targets.extension.listings.edge.id')}`);
    assert.ok(message.includes('config/omega.json5'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('config/omega.json5')}`);
    assert.ok(!message.includes('EDGE_PRODUCT_ID'), `expected ${JSON.stringify(message)} not to include ${JSON.stringify('EDGE_PRODUCT_ID')}`);
  }));

  // The DECLARATION is the switch: a kept store is published to, a dropped one
  // never touched, one with no listing id yet gets the manual step, and a declared
  // one with no developer key refuses before any upload, naming key and walk.
  test('the stores are the DECLARED ones, and a dropped one is never asked for credentials', step(async () => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });

    await inProject(tmp, async (task) => {
      const lanes = task.storeLanes({
        // Edge is dropped, so its two keys are never owed
        config: { platforms: { edge: false }, listings: { chrome: CHROME_LISTING } },
        env: {
          CHROME_CLIENT_ID: 'id', CHROME_CLIENT_SECRET: 'secret', CHROME_REFRESH_TOKEN: 'token',
          FIREFOX_API_KEY: 'key', FIREFOX_API_SECRET: 'secret',
        },
        target: 'extension',
      });

      assert.deepStrictEqual(lanes.publish, ['chrome', 'firefox']);
      assert.deepStrictEqual(lanes.manual, []);
    }, TASK_PATH);
  }));

  test('a store with no listing id yet gets the manual step instead of a publish', step(async () => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });

    await inProject(tmp, async (task) => {
      const lanes = task.storeLanes({
        // No listings at all: chrome and edge need an id a human creates,
        // firefox derives its own from the manifest gecko id
        config: {},
        env: {
          CHROME_CLIENT_ID: 'id', CHROME_CLIENT_SECRET: 'secret', CHROME_REFRESH_TOKEN: 'token',
          FIREFOX_API_KEY: 'key', FIREFOX_API_SECRET: 'secret',
          EDGE_CLIENT_ID: 'id', EDGE_API_KEY: 'key',
        },
        target: 'extension',
      });

      assert.deepStrictEqual(lanes.publish, ['firefox']);
      assert.strictEqual(lanes.manual.length, 2);
      assert.ok(lanes.manual[0].includes('Chrome Web Store has no listing id'), `expected ${JSON.stringify(lanes.manual[0])} to include ${JSON.stringify('Chrome Web Store has no listing id')}`);
      assert.ok(lanes.manual[0].includes('https://chrome.google.com/webstore/devconsole'), `expected ${JSON.stringify(lanes.manual[0])} to include ${JSON.stringify('https://chrome.google.com/webstore/devconsole')}`);
      // The zip is already on the release, so the manual step names it
      assert.ok(lanes.manual[0].includes('extension-chrome.zip'), `expected ${JSON.stringify(lanes.manual[0])} to include ${JSON.stringify('extension-chrome.zip')}`);
      assert.ok(lanes.manual[0].includes('targets.extension.listings.chrome.id'), `expected ${JSON.stringify(lanes.manual[0])} to include ${JSON.stringify('targets.extension.listings.chrome.id')}`);
      // Edge ships the CHROME build, so its manual step names that zip too
      assert.ok(lanes.manual[1].includes('Microsoft Edge Add-ons has no listing id yet'), `expected ${JSON.stringify(lanes.manual[1])} to include ${JSON.stringify('Microsoft Edge Add-ons has no listing id yet')}`);
      assert.ok(lanes.manual[1].includes('extension-chrome.zip'), `expected ${JSON.stringify(lanes.manual[1])} to include ${JSON.stringify('extension-chrome.zip')}`);
      assert.ok(lanes.manual[1].includes('targets.extension.listings.edge.id'), `expected ${JSON.stringify(lanes.manual[1])} to include ${JSON.stringify('targets.extension.listings.edge.id')}`);
    }, TASK_PATH);
  }));

  test('a Chrome store with no publisher ID uploads nothing, its manual step names the config path, and the others publish', step(async () => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });
    const PUBLISHER = 'targets.extension.listings.chrome.publisher';
    const config = { listings: { chrome: { id: 'chrome-item-id' }, edge: { id: 'edge-product-id' } } };
    const env = ownEnv({ ...CHROME_KEYS, ...FIREFOX_KEYS, EDGE_CLIENT_ID: 'id', EDGE_API_KEY: 'key' });

    await inProject(tmp, async (task) => {
      const lanes = task.storeLanes({ config, env, target: 'extension' });

      assert.deepStrictEqual(lanes.publish, ['firefox', 'edge']);
      assert.strictEqual(lanes.manual.length, 1);
      assert.ok(lanes.manual[0].includes('Chrome Web Store has no publisher ID yet') && lanes.manual[0].includes(PUBLISHER), lanes.manual[0]);

      // The lane itself refuses too, before its tool starts
      const commands = [];
      await assert.rejects(task.publishToChrome({ config, env, executeFn: async (line) => { commands.push(line); } }), (error) => error.message.includes(PUBLISHER));
      assert.deepStrictEqual(commands, []);
    }, TASK_PATH);
  }));

  // The whole task over one `--browser`: a store waiting on its listing is a run
  // with nothing left to do, and only a name no declared store answers to fails.
  test('--browser naming a store that waits on its listing ends green, and one naming no store fails', { skip: NO_RECORDED_TOOLS }, step(async (t) => {
    const tmp = stageProject({
      pkg: PKG('1.0.0'),
      config: "{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.example.com' }, repo: { provider: 'github', owner: 'Acme-Org' }, targets: { extension: { type: 'extension', listings: { chrome: { id: 'chrome-item-id' } } } } }",
      files: { 'packaged/chrome/extension.zip': 'chrome', 'packaged/firefox/extension.zip': 'firefox' },
    });
    const { env: { PATH } } = recordTools({ gh: {} });
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    // A failed task is also an `error` event on gulp, which ends a process that hears none
    const heard = () => {};
    gulp.on('error', heard);
    t.after(() => gulp.off('error', heard));
    const published = (browser) => inProject(tmp, (task) => new Promise((resolve) => task(resolve)), TASK_PATH, {
      env: ownEnv({ ...CHROME_KEYS, PATH, OMEGA_IS_PUBLISH: 'true', OMEGA_BROWSER: browser }),
    });

    assert.strictEqual(await published('chrome'), undefined);
    assert.ok(lines.some((line) => line.includes('targets.extension.listings.chrome.publisher')), lines.join('\n'));
    assert.ok(lines.some((line) => line.includes('waiting on a listing')), lines.join('\n'));

    assert.match((await published('opera')).message, /No matching stores for --browser=opera/);
  }));

  test('a declared store with no developer key REFUSES, naming the key and the walk', step(async () => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });

    await inProject(tmp, async (task) => {
      let message = '';
      try {
        task.storeLanes({ config: { platforms: { chrome: false, firefox: false } }, env: {}, target: 'extension' });
      } catch (error) {
        message = error.message;
      }

      assert.ok(message.includes('EDGE_CLIENT_ID (required by platforms.edge.formats.store)'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('EDGE_CLIENT_ID (required by platforms.edge.formats.store)')}`);
      assert.ok(message.includes('EDGE_API_KEY'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('EDGE_API_KEY')}`);
      assert.ok(message.includes('omega manage --service publishing'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('omega manage --service publishing')}`);
    }, TASK_PATH);
  }));

  // The releases repo is the DURABLE channel the brand owns, so it fills first:
  // no store credentials or a failed store upload still leaves the zips there.
  // Read off the task source (a gulp `series` crashes its process rather than
  // rejecting), the way the web deploy pins its push-then-Pages order.
  test('the release upload runs after the zip check and BEFORE the store gate', step(() => {
    const source = fs.readFileSync(TASK_PATH, 'utf8');

    const zipCheck = source.indexOf('Extension zips not found for:');
    const release = source.indexOf('await publishToGitHubRelease();');
    // The store gate is storeLanes: it refuses on a missing
    // developer key and leaves a listing-less store to the manual step,
    // and both outcomes need the zips already on the release
    const storeGate = source.indexOf('const lanes = storeLanes(');

    assert.strictEqual(zipCheck > 0 && release > 0 && storeGate > 0, true);
    assert.strictEqual(zipCheck < release, true);
    assert.strictEqual(release < storeGate, true);

    // And exactly one call, so a run can never upload the same zips twice.
    assert.strictEqual(source.split('await publishToGitHubRelease();').length - 1, 1);
  }));

  // Half an address uploads nowhere: the same repo a download button on the
  // site already points at is named in config, never guessed here.
  test('a config that names no owner refuses instead of publishing somewhere', step(async () => {
    const tmp = stageProject({ pkg: PKG('1.0.0') });

    let message = '';
    await inProject(tmp, async (task) => {
      try {
        await task.publishToGitHubRelease({
          config: { brand: { id: 'acme' } },
          execFn: () => { throw new Error('gh must not run'); },
        });
      } catch (error) {
        message = error.message;
      }
    }, TASK_PATH);

    assert.ok(message.includes('repo.owner'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('repo.owner')}`);
    assert.ok(message.includes('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.')}`);
  }));

  // A store that already holds the version FAILS the publish, and the report
  // says why and that a bump fixes it. The stderr below is web-ext's real shape
  // (npm warnings first), thrown by the real firefox lane through the store runner.
  test('a duplicate version FAILS, and the table line and the throw name the version and the bump', step(async (t) => {
    const conflict = [
      'npm warn exec The following package was not found and will be installed: web-ext@10.7.0',
      'npm warn deprecated whatwg-encoding@3.1.1: Use @exodus/bytes instead for a more spec-conformant and faster implementation',
      'npm warn deprecated eslint@9.39.4: This version is no longer supported. Please see https://eslint.org/version-support for other options.',
      '',
      'WebExtError: Submission failed (2): Conflict',
      '{',
      '  "version": [',
      '    "Version 3.1.4 already exists."',
      '  ]',
      '}',
      '    at file:///home/runner/.npm/_npx/43d181ce0e38748d/node_modules/web-ext/lib/cmd/sign.js:101:13',
    ].join('\n');

    const { thrown, lines } = await publishRejected(t, ['firefox'], { stderr: () => conflict });
    const reason = 'version 3.1.4 already exists on Firefox Add-ons. Bump version in package.json and deploy again.';

    // No pass path: the store kept its old version, so the publish failed
    assert.strictEqual(thrown instanceof Error, true);
    assert.strictEqual(thrown.message, `Publish failed for firefox: ${reason}`);
    assert.ok(thrown.message.includes('already exists'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('already exists')}`);
    assert.ok(thrown.message.includes('Bump version in package.json'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('Bump version in package.json')}`);

    const row = lines.find((line) => line.includes('Firefox Add-ons: ✗ Failed'));
    assert.ok(row.includes(`Firefox Add-ons: ✗ Failed: ${reason}`), `expected ${JSON.stringify(row)} to include "Firefox Add-ons: ✗ Failed: ${reason}"`);
  }));

  // Every OTHER rejection keeps the store's own words, trimmed to the line that
  // states the error: web-ext's `WebExtError:` line on firefox, the one behind
  // the cross on chrome. The npm warnings and the tool's advice are never it.
  test('any other rejection FAILS with the store\'s own error line as the reason, never the npm noise', step(async (t) => {
    // web-ext 10.7.0's own output, signing against a local store that refused it
    const firefoxRejection = [
      'npm warn exec The following package was not found and will be installed: web-ext@10.7.0',
      'Building web extension from /home/runner/packaged/firefox/raw',
      'Waiting for validation...',
      '',
      'WebExtError: Submission failed (2): Bad Request',
      '{',
      '  "version": {',
      '    "license": [',
      '      "This field is required."',
      '    ]',
      '  }',
      '}',
      '    at file:///home/runner/.npm/_npx/2017130e829ab668/node_modules/web-ext/lib/cmd/sign.js:101:13',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)',
      '    at async Program.execute (file:///home/runner/.npm/_npx/2017130e829ab668/node_modules/web-ext/lib/program.js:270:7)',
      '    at async file:///home/runner/.npm/_npx/2017130e829ab668/node_modules/web-ext/bin/web-ext.js:13:1',
    ].join('\n');

    const { thrown, lines } = await publishRejected(t, ['chrome', 'firefox'], {
      stderr: (command) => (command.includes('web-ext') ? firefoxRejection : CHROME_ITEM_ERROR),
    });

    assert.strictEqual(thrown instanceof Error, true);
    assert.ok(thrown.message.includes(`Publish failed for chrome: ${CHROME_ITEM_DETAIL}`), `expected ${JSON.stringify(thrown.message)} to include "Publish failed for chrome: ${CHROME_ITEM_DETAIL}"`);
    assert.ok(thrown.message.includes('firefox: WebExtError: Submission failed (2): Bad Request'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('firefox: WebExtError: Submission failed (2): Bad Request')}`);
    assert.ok(!thrown.message.includes('npm warn'), `expected ${JSON.stringify(thrown.message)} not to include ${JSON.stringify('npm warn')}`);
    assert.ok(!thrown.message.includes('Bump version'), `expected ${JSON.stringify(thrown.message)} not to include ${JSON.stringify('Bump version')}`);

    const chromeRow = lines.find((line) => line.includes('Chrome Web Store: ✗ Failed'));
    assert.ok(chromeRow.includes(`Chrome Web Store: ✗ Failed: ${CHROME_ITEM_DETAIL}`), `expected ${JSON.stringify(chromeRow)} to include "Chrome Web Store: ✗ Failed: ${CHROME_ITEM_DETAIL}"`);
    const firefoxRow = lines.find((line) => line.includes('Firefox Add-ons: ✗ Failed'));
    assert.ok(firefoxRow.includes('Firefox Add-ons: ✗ Failed: WebExtError: Submission failed (2): Bad Request'), `expected ${JSON.stringify(firefoxRow)} to include ${JSON.stringify('Firefox Add-ons: ✗ Failed: WebExtError: Submission failed (2): Bad Request')}`);
  }));

  // chrome-webstore-upload-cli writes the store's words, then advice that ends on
  // a link, on stderr, and npx's own warning sits above them: the store's words
  // are the reason.
  test('a chrome item rejection reads the store\'s words, never npx\'s warning or the tool\'s advice', step(async (t) => {
    const { thrown, lines } = await publishRejected(t, ['chrome'], { stderr: () => CHROME_ITEM_ERROR });

    assert.strictEqual(thrown instanceof Error, true);
    assert.strictEqual(thrown.message, `Publish failed for chrome: ${CHROME_ITEM_DETAIL}`);
    assert.ok(!thrown.message.includes('npm warn'), `expected ${JSON.stringify(thrown.message)} not to include ${JSON.stringify('npm warn')}`);

    const row = lines.find((line) => line.includes('Chrome Web Store: ✗ Failed'));
    assert.ok(row.includes(`Chrome Web Store: ✗ Failed: ${CHROME_ITEM_DETAIL}`), `expected ${JSON.stringify(row)} to include "Chrome Web Store: ✗ Failed: ${CHROME_ITEM_DETAIL}"`);
  }));

  // A failure the store did not word is on stdout, under the tool's progress lines.
  // Every output below is version 4.0.2's own, run against a local store, with only
  // its paths renamed. Node 24 and Node 22 print one network failure two ways.
  test('a chrome failure reads the line that says why, never a progress line, a link or npx\'s warning', { skip: NO_RECORDED_TOOLS }, step(async (t) => {
    const CLI = 'file:///home/runner/.npm/_npx/ca4a0f9d1b6c95e0/node_modules/chrome-webstore-upload-cli/source';
    const CAUSE = [
      '  [cause]: Error: getaddrinfo ENOTFOUND www.googleapis.com',
      '      at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:123:26) {',
      '    errno: -3008,',
      "    code: 'ENOTFOUND',",
      "    syscall: 'getaddrinfo',",
      "    hostname: 'www.googleapis.com'",
      '  }',
      '}',
    ];
    const UPLOAD = ['Fetching token...', 'Uploading extension.zip...'];
    const OFFLINE = 'TypeError: fetch failed (Error: getaddrinfo ENOTFOUND www.googleapis.com)';

    const FAILURES = [
      { stdout: ['Fetching token...', '[TypeError: fetch failed] {', ...CAUSE], reason: OFFLINE },
      { stdout: ['Fetching token...', 'TypeError: fetch failed', '    at node:internal/deps/undici/undici:15456:13', '    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)', `    at async ${CLI}/cli.js:131:5 {`, ...CAUSE], reason: OFFLINE },
      { stdout: [...UPLOAD, '{', "  name: 'publishers/11111111-2222-3333-4444-555555555555/items/abcdefghijklmnopabcdefghijklmnop',", "  itemId: 'abcdefghijklmnopabcdefghijklmnop',", "  crxVersion: '3.1.4',", "  uploadState: 'FAILED'", '}'], reason: "uploadState: 'FAILED'" },
      { stdout: [...UPLOAD, "{ name: 'n', itemId: 'i', uploadState: 'FAILED' }"], reason: "uploadState: 'FAILED'" },
      { stdout: [...UPLOAD, 'Publishing...', 'Error: Publish rejected', `    at handlePublishStatus (${CLI}/util.js:40:19)`, `    at doAutoPublish (${CLI}/cli.js:91:5)`, `    at async init (${CLI}/cli.js:122:9)`, `    at async ${CLI}/cli.js:131:5`], reason: 'Error: Publish rejected' },
      // The store's words opened on a line break, which leaves the cross alone
      { stdout: UPLOAD, stderr: ['❌ ', CHROME_ITEM_DETAIL, ...CHROME_ADVICE], reason: CHROME_ITEM_DETAIL },
      // A store that answered an upload with nothing
      { stdout: [...UPLOAD, '{}'], reason: 'the tool gave no reason' },
    ];

    const reasons = [];
    for (const { stdout, stderr = [] } of FAILURES) {
      const { env: { PATH } } = recordTools({
        npx: {
          'chrome-webstore-upload-cli@4.0.2': {
            status: 1,
            stdout: [...stdout, ''].join('\n'),
            stderr: ['npm warn exec The following package was not found and will be installed: chrome-webstore-upload-cli@4.0.2', ...stderr, ''].join('\n'),
          },
        },
      });

      const { thrown, lines } = await publishRejected(t, ['chrome'], { PATH });

      const reason = thrown.message.replace('Publish failed for chrome: ', '');
      assert.ok(lines.some((line) => line.includes(`Chrome Web Store: ✗ Failed: ${reason}`)), lines.join('\n'));
      reasons.push(reason);
    }

    assert.deepStrictEqual(reasons, FAILURES.map(({ reason }) => reason));
  }));
});
