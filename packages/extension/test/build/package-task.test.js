// Build-layer tests for gulp/tasks/package.js: the packaged output a consumer
// ships. The one build.js and no sidecar, the version guard, the icon prune,
// declared arrays beating defaults, a real firefox artifact (panel keys, gecko
// id, chrome-only permissions), resolved config tokens in the manifest and the
// store descriptions, and the build hook paths and ctx. Each test stages a temp
// project and requires the task fresh inside it (utils/package-project.js).

require('../../dist/vendor/devkit/test/temp-home.js');

const path = require('path');
const fs   = require('fs');
const JSON5 = require('json5');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv, mkTmp, captureConsole } = require('@omega.js/extension/test');
const { hashKey } = require('../../dist/vendor/devkit/translate/index.js');
const { SRC, stageProject, inProject, MANIFEST } = require('../../dist/test/utils/package-project.js');

const PUBLISH_TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'publish.js');
const { readBakedBuildJson } = require(path.join(SRC, 'gulp', 'tasks', 'utils', 'build-json.js'));

// OMEGA_ENVIRONMENT is the ONE environment input and src/build.js WRITES it at
// load from the lane, so a case that flips OMEGA_BUILD_MODE and re-enters
// inProject() clears it too, or the lane's word would be left behind it.
const CLEARED = { OMEGA_ENVIRONMENT: undefined };

// A consumer build hook that records WHICH path the resolver found it at, and
// the SHAPE of the argument it was handed.
const HOOK = (which) => `
import fs from 'node:fs';
import path from 'node:path';

export default async (ctx) => {
  fs.writeFileSync(path.join(process.cwd(), 'hook-ran.json'), JSON.stringify({
    which: '${which}',
    keys: Object.keys(ctx || {}).sort(),
    projectRoot: ctx && ctx.projectRoot,
    mode: ctx && ctx.mode,
    hasBuild: Boolean(ctx && ctx.build && typeof ctx.build.getConfig === 'function'),
  }));
};
`;

// A packageable project carrying the given hook files, so a hook runs where a
// consumer's runs: inside the real package lane.
function stageHookProject(files) {
  return stageProject({
    config: `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`,
    files: {
      'dist/manifest.json': MANIFEST(`description: 'a packageable extension'`),
      'dist/assets/js/x.js': `globalThis.probe = 1;\n`,
      'dist/_locales/en/messages.json': `{ "appName": { "message": "Staged" } }`,
      ...files,
    },
  });
}

// Run the package lane to its end, answering its failure (undefined when none).
function runPackage(task) {
  return new Promise((resolve) => task.packageFn(resolve));
}

describe('package task: the one build.js ships, no build.json sidecar, manifest version guard, icon prune', () => {
  const step = steps();

  test('the packaged artifact carries the ONE build.js, and no build.json (#743)', step(async () => {
    // The snapshot is one file at the artifact's root, written by the bundle
    // task and copied here with the rest of dist: the page template loads it
    // with a script tag and background.js with importScripts. No sidecar
    // describes the same build a second time.
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`,
      files: {
        'dist/manifest.json': MANIFEST(`description: 'a packageable extension'`),
        'dist/build.js': `self.OMEGA_BUILD_JSON = {"config":{"brand":{"id":"staged"}}};\nself.OMEGA_BUILD_JSON.config.dev = null;\n`,
        'dist/assets/js/components/popup.bundle.js': `globalThis.probe = 1;\n`,
        'dist/_locales/en/messages.json': `{ "appName": { "message": "Staged" } }`,
      },
    });
    try {
      await inProject(tmp, async (task) => {
        const failure = await new Promise((resolve) => task.packageFn(resolve));
        assert.strictEqual(failure, undefined);

        const raw = path.join(tmp, 'packaged', 'chrome', 'raw');
        // The package lane ran for real: the compiled manifest is there…
        assert.strictEqual(fs.existsSync(path.join(raw, 'manifest.json')), true);
        // …and so is the one snapshot every context loads, unchanged.
        assert.strictEqual(fs.existsSync(path.join(raw, 'build.js')), true);
        assert.strictEqual(readBakedBuildJson(path.join(raw, 'build.js')).config.brand.id, 'staged');
        // The sidecar nothing read is gone.
        assert.strictEqual(fs.existsSync(path.join(raw, 'build.json')), false);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the packaged copy ships the bundles without their source maps, which stay in dist', step(async () => {
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`,
      files: {
        'dist/manifest.json': MANIFEST(`description: 'a packageable extension'`),
        'dist/assets/js/x.js': `globalThis.probe = 1;\n//# sourceMappingURL=x.js.map\n`,
        'dist/assets/js/x.js.map': `{"version":3,"sources":[],"mappings":""}`,
        'dist/_locales/en/messages.json': `{ "appName": { "message": "Staged" } }`,
      },
    });
    try {
      await inProject(tmp, async (task) => {
        const failure = await new Promise((resolve) => task.packageFn(resolve));
        assert.strictEqual(failure, undefined);

        const raw = path.join(tmp, 'packaged', 'chrome', 'raw');
        assert.strictEqual(fs.existsSync(path.join(raw, 'assets', 'js', 'x.js')), true);
        assert.strictEqual(fs.existsSync(path.join(raw, 'assets', 'js', 'x.js.map')), false);
        assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'assets', 'js', 'x.js.map')), true);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the manifest\'s dev origin is the RESOLVED website origin, never a baked literal (#262)', step(async () => {
    // Same staging as the dev.ports test: a brand with a live website app
    // that published a bumped, https origin beside its port.
    const brand = mkTmp('extension-dev-origin-brand-');
    fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), `{ brand: { id: 'staged', name: 'Staged' } }`);
    fs.mkdirSync(path.join(brand, 'targets', 'web', '.temp'), { recursive: true });
    fs.writeFileSync(path.join(brand, 'targets', 'web', '.temp', 'ports.json'), JSON.stringify({
      ports: { website: 4001 }, origin: 'https://localhost:4001', pid: process.pid, startedAt: 'x',
    }));

    const app = path.join(brand, 'targets', 'extension');
    fs.mkdirSync(path.join(app, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), `{ "name": "staged-ext", "version": "3.1.4" }`);
    fs.writeFileSync(path.join(app, 'dist', 'manifest.json'), MANIFEST(`description: 'no externally_connectable anywhere'`));

    try {
      await inProject(app, async (task) => {
        const outputDir = path.join(app, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        // Protocol AND port both follow the live dev server, never a baked
        // http://localhost:4000 while `omega dev` serves https
        assert.deepStrictEqual(m.externally_connectable.matches, ['https://localhost:4001/*']);
      });
    } finally {
      fs.rmSync(brand, { recursive: true, force: true });
    }
  }));

  test('a versionless app FAILS the package task (no green build, no raw JSON5 manifest)', step(async () => {
    const tmp = stageProject({
      pkg: `{ "name": "versionless-ext" }`,
      files: {
        'dist/manifest.json': MANIFEST(`description: 'no version anywhere'`),
        'dist/assets/js/placeholder.js': `// keeps the redaction walk happy\n`,
      },
    });
    try {
      await inProject(tmp, async (task) => {
        // Drive the real gulp task: it must hand its `complete` callback an error.
        // (The build-error reporter fires for real here: its notifly note in
        // the log is the failure being reported, not a test problem.)
        const failure = await new Promise((resolve) => task.packageFn(resolve));
        assert.ok(failure instanceof Error);
        assert.match(failure.message, /version/);
        assert.strictEqual(failure.plugin, 'Package');

        // Never compiled: the packaged manifest is still the raw copied source
        const packaged = JSON5.parse(fs.readFileSync(path.join(tmp, 'packaged', 'chrome', 'raw', 'manifest.json'), 'utf8'));
        assert.strictEqual(packaged.version, undefined);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('icon prune: string default_icon is dropped when unminted, kept when minted', step(async () => {
    const icon = 'assets/images/icons/icon-48x.png';
    const staged = (files) => stageProject({
      files: Object.assign({ 'dist/manifest.json': MANIFEST(`action: { default_icon: '${icon}' }`) }, files),
    });

    const missing = staged({});
    const minted  = staged({ [`dist/${icon}`]: 'PNG' });
    try {
      await inProject(missing, async (task) => {
        const outputDir = path.join(missing, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.strictEqual(m.action.default_icon, undefined);
        assert.strictEqual(m.version, '3.1.4');
        // the full default ladder is unminted too, so `icons` goes entirely
        assert.strictEqual(m.icons, undefined);
      });

      await inProject(minted, async (task) => {
        const outputDir = path.join(minted, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.strictEqual(m.action.default_icon, icon);
        // the 48x default in `icons` survives on the same file
        assert.strictEqual(m.icons['48'], icon);
      });
    } finally {
      fs.rmSync(missing, { recursive: true, force: true });
      fs.rmSync(minted,  { recursive: true, force: true });
    }
  }));

  test('icon prune: object default_icon is pruned PER ENTRY (chrome\'s size→path map)', step(async () => {
    const tmp = stageProject({
      files: {
        'dist/manifest.json': MANIFEST(`action: { default_icon: {
              '48': 'assets/images/icons/icon-48x.png',
              '32': 'assets/images/icons/icon-32x.png',
              '16': 'assets/images/icons/icon-16x.png',
            } }`),
        'dist/assets/images/icons/icon-16x.png': 'PNG',
      },
    });
    try {
      await inProject(tmp, async (task) => {
        const outputDir = path.join(tmp, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.deepStrictEqual(m.action.default_icon, { '16': 'assets/images/icons/icon-16x.png' });
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('icon prune: a fully minted object default_icon is untouched', step(async () => {
    const tmp = stageProject({
      files: {
        'dist/manifest.json': MANIFEST(`action: { default_icon: {
              '32': 'assets/images/icons/icon-32x.png',
              '16': 'assets/images/icons/icon-16x.png',
            } }`),
        'dist/assets/images/icons/icon-32x.png': 'PNG',
        'dist/assets/images/icons/icon-16x.png': 'PNG',
      },
    });
    try {
      await inProject(tmp, async (task) => {
        const outputDir = path.join(tmp, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.deepStrictEqual(m.action.default_icon, {
          '32': 'assets/images/icons/icon-32x.png',
          '16': 'assets/images/icons/icon-16x.png',
        });
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('pipeline failures re-throw instead of finishing green (malformed locale)', step(async () => {
    // compileLocales: a locale that is not JSON5 makes the parse throw, and
    // the task fails rather than logging and returning green.
    const localeTmp = stageProject({
      files: { 'dist/_locales/en/messages.json': '{ not: valid json5 ][' },
    });
    try {
      await inProject(localeTmp, async (task) => {
        let thrown = null;
        await task.compileLocales(path.join(localeTmp, 'out')).catch((e) => { thrown = e; });
        assert.ok(thrown instanceof Error);
      });
    } finally {
      fs.rmSync(localeTmp, { recursive: true, force: true });
    }
  }));

  test('externally_connectable: an explicitly EMPTY consumer array ships NO origins (#260)', step(async () => {
    const tmp = stageProject({
      files: { 'dist/manifest.json': MANIFEST(`externally_connectable: { matches: [] }`) },
    });
    try {
      await inProject(tmp, async (task) => {
        const outputDir = path.join(tmp, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        // The dev origin the framework default carries never reaches the artifact
        assert.strictEqual(m.externally_connectable, undefined);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('externally_connectable: a consumer array REPLACES the default, absent keeps it (#260)', step(async () => {
    const declared = stageProject({
      files: { 'dist/manifest.json': MANIFEST(`externally_connectable: { matches: ['https://example.com/*'] }`) },
    });
    const absent = stageProject({
      files: { 'dist/manifest.json': MANIFEST(`description: 'no externally_connectable anywhere'`) },
    });
    try {
      await inProject(declared, async (task) => {
        const outputDir = path.join(declared, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.deepStrictEqual(m.externally_connectable.matches, ['https://example.com/*']);
      });

      await inProject(absent, async (task) => {
        const outputDir = path.join(absent, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        // No live website published an origin: the classic assumption, over
        // the protocol `omega dev` speaks by default
        assert.deepStrictEqual(m.externally_connectable.matches, ['https://localhost:4000/*']);
      });
    } finally {
      fs.rmSync(declared, { recursive: true, force: true });
      fs.rmSync(absent, { recursive: true, force: true });
    }
  }));

  test('background.scripts: a declared consumer array REPLACES the framework bundle entry (#260)', step(async () => {
    const declared = stageProject({
      files: {
        'dist/manifest.json': MANIFEST(`
              background: { scripts: ['assets/js/my-background.js'] },
              browser_specific_settings: { gecko: { id: 'staged@example.com' } },
            `),
      },
    });
    const absent = stageProject({
      files: {
        'dist/manifest.json': MANIFEST(`browser_specific_settings: { gecko: { id: 'staged@example.com' } }`),
      },
    });

    try {
      await inProject(declared, async (task) => {
        const outputDir = path.join(declared, 'out-firefox');
        await task.compileManifest(outputDir, 'firefox');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));

        // The framework's own bundle is NOT unioned back in: a consumer
        // that swaps the background entry ships only what it declared
        assert.deepStrictEqual(m.background.scripts, ['assets/js/my-background.js']);
        assert.strictEqual(m.background.service_worker, undefined);
      });

      await inProject(absent, async (task) => {
        const outputDir = path.join(absent, 'out-firefox');
        await task.compileManifest(outputDir, 'firefox');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));

        // Declaring nothing still gets the framework bundle
        assert.deepStrictEqual(m.background.scripts, ['assets/js/components/background.bundle.js']);
      });
    } finally {
      fs.rmSync(declared, { recursive: true, force: true });
      fs.rmSync(absent, { recursive: true, force: true });
    }
  }));

  test('gecko.data_collection_permissions.required: a declared consumer array REPLACES the default (#260)', step(async () => {
    const tmp = stageProject({
      files: {
        'dist/manifest.json': MANIFEST(`
              browser_specific_settings: {
                gecko: {
                  id: 'staged@example.com',
                  data_collection_permissions: { required: ['none'] },
                },
              },
            `),
      },
    });

    try {
      await inProject(tmp, async (task) => {
        const outputDir = path.join(tmp, 'out-firefox');
        await task.compileManifest(outputDir, 'firefox');
        const permissions = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'))
          .browser_specific_settings.gecko.data_collection_permissions;

        // Firefox reads `none` as "collects nothing": unioning the
        // framework's authenticationInfo back in would declare a data
        // collection the extension does not do
        assert.deepStrictEqual(permissions.required, ['none']);
        // The key the consumer left alone still carries the default
        assert.deepStrictEqual(permissions.optional, ['technicalAndInteraction']);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the release upload uploads the zips the package task actually writes (#265)', step(async () => {
    // The upload lives in the publish task, so both halves are driven for real:
    // the package task writes the zips, the publish task uploads them, and a
    // drift in either one's path is a failed copy rather than a green build.
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`,
      files: {
        'dist/manifest.json': MANIFEST(`description: 'a packageable extension'`),
        'dist/assets/js/components/popup.bundle.js': `globalThis.probe = 1;\n`,
        'dist/_locales/en/messages.json': `{ "appName": { "message": "Staged" } }`,
      },
    });

    try {
      // No YAML names a zip path any more: the workflow calls the task.
      const workflow = fs.readFileSync(path.join(SRC, 'defaults', '.github', 'workflows', 'publish.yml'), 'utf8');
      assert.doesNotMatch(workflow, /packaged\/[^\s"']*\.zip/);

      await inProject(tmp, async (task) => {
        const targets = Object.keys(task.TARGETS);
        assert.ok(targets.length > (0));

        const failure = await new Promise((resolve) => task.packageFn(resolve));
        assert.strictEqual(failure, undefined);

        // The zips are a BUILD-mode artifact, and a build-mode packageFn
        // also zips the source out of git, which a temp project has none of.
        await withEnv({ ...CLEARED, OMEGA_BUILD_MODE: 'true' }, () => task.packageZip());

        const calls = [];
        const publish = require(PUBLISH_TASK_PATH);
        await publish.publishToGitHubRelease({
          config: { brand: { id: 'acme' }, repo: { provider: 'github', owner: 'Acme-Org' } },
          execFn: (file, args) => {
            calls.push(args);
            if (args[1] === 'view') throw new Error('release not found (HTTP 404)');
            return '';
          },
        });

        const uploaded = calls.filter((args) => args[1] === 'upload').map((args) => args[3]);
        assert.strictEqual(uploaded.length, targets.length);

        // Every uploaded asset IS the zip the package task just wrote
        for (const target of targets) {
          const written = path.join(tmp, 'packaged', target, 'extension.zip');
          assert.strictEqual(fs.existsSync(written), true);

          const asset = uploaded.find((file) => path.basename(file) === `extension-${target}.zip`);
          assert.notStrictEqual(asset, undefined);
          assert.strictEqual(fs.readFileSync(asset).equals(fs.readFileSync(written)), true);
        }
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('firefox: side_panel maps to sidebar_action, every chrome-only permission is dropped, chrome keeps them (#264, #957)', step(async () => {
    const tmp = stageProject({
      files: {
        'dist/manifest.json': MANIFEST(`
              permissions: ['sidePanel', 'offscreen', 'storage'],
              side_panel: { default_path: 'views/sidepanel/index.html' },
              browser_specific_settings: { gecko: { id: 'staged@example.com' } },
            `),
      },
    });
    try {
      await inProject(tmp, async (task) => {
        const firefoxDir = path.join(tmp, 'out-firefox');
        await task.compileManifest(firefoxDir, 'firefox');
        const firefox = JSON.parse(fs.readFileSync(path.join(firefoxDir, 'manifest.json'), 'utf8'));

        // Chrome-only panel keys are gone; firefox's own key carries the panel
        assert.strictEqual(firefox.side_panel, undefined);
        assert.strictEqual(firefox.sidebar_action.default_panel, 'views/sidepanel/index.html');
        assert.deepStrictEqual(firefox.permissions, ['storage']);
        // The background translation firefox already did stays intact
        assert.strictEqual(firefox.background.service_worker, undefined);
        assert.ok(firefox.background.scripts.includes('assets/js/components/background.bundle.js'), `expected ${JSON.stringify(firefox.background.scripts)} to include ${JSON.stringify('assets/js/components/background.bundle.js')}`);

        const chromeDir = path.join(tmp, 'out-chrome');
        await task.compileManifest(chromeDir, 'chrome');
        const chrome = JSON.parse(fs.readFileSync(path.join(chromeDir, 'manifest.json'), 'utf8'));

        assert.strictEqual(chrome.side_panel.default_path, 'views/sidepanel/index.html');
        assert.deepStrictEqual(chrome.permissions, ['sidePanel', 'offscreen', 'storage']);
        assert.strictEqual(chrome.sidebar_action, undefined);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('firefox: a missing browser_specific_settings.gecko.id FAILS the compile (#264)', step(async () => {
    const tmp = stageProject({
      files: { 'dist/manifest.json': MANIFEST(`description: 'no gecko id anywhere'`) },
    });
    try {
      await inProject(tmp, async (task) => {
        let thrown = null;
        await task.compileManifest(path.join(tmp, 'out-firefox'), 'firefox').catch((e) => { thrown = e; });
        assert.ok(thrown instanceof Error);
        // Actionable: names the key and what to put in it
        assert.match(thrown.message, /browser_specific_settings\.gecko\.id/);
        assert.strictEqual(fs.existsSync(path.join(tmp, 'out-firefox', 'manifest.json')), false);

        // The same source still packages for chrome: the gate is firefox's alone
        await task.compileManifest(path.join(tmp, 'out-chrome'), 'chrome');
        assert.strictEqual(fs.existsSync(path.join(tmp, 'out-chrome', 'manifest.json')), true);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('firefox: a missing gecko id DERIVES from the brand config: url host first, brand id fallback (#264)', step(async () => {
    // A fresh scaffold declares no gecko id but always has brand facts:
    // its first build must produce a working firefox artifact, not a throw.
    const withUrl = stageProject({
      config: `{ brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' } }`,
      files: { 'dist/manifest.json': MANIFEST(`description: 'no gecko id declared'`) },
    });
    const idOnly = stageProject({
      config: `{ brand: { id: 'staged-brand', name: 'Staged' } }`,
      files: { 'dist/manifest.json': MANIFEST(`description: 'no gecko id declared'`) },
    });

    try {
      await inProject(withUrl, async (task) => {
        const outputDir = path.join(withUrl, 'out-firefox');
        await task.compileManifest(outputDir, 'firefox');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.strictEqual(m.browser_specific_settings.gecko.id, 'extension@staged.example.com');
      });

      await inProject(idOnly, async (task) => {
        const outputDir = path.join(idOnly, 'out-firefox');
        await task.compileManifest(outputDir, 'firefox');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.strictEqual(m.browser_specific_settings.gecko.id, 'extension@staged-brand.extension');
      });
    } finally {
      fs.rmSync(withUrl, { recursive: true, force: true });
      fs.rmSync(idOnly, { recursive: true, force: true });
    }
  }));

  test('deriveFirefoxId: the url host first, the brand id next, then nothing (#893)', step(() => {
    // The derivation has ONE home (lib/listings.js), because two readers ask
    // it the same question: the package task, for the gecko id it writes
    // into the manifest, and the local scaffold, which pins that same value
    // into the brand config.
    const { deriveFirefoxId } = require(path.join(SRC, 'lib', 'listings.js'));

    assert.strictEqual(deriveFirefoxId({ brand: { id: 'staged-brand', url: 'https://staged.example.com/app' } }), 'extension@staged.example.com');
    assert.strictEqual(deriveFirefoxId({ brand: { id: 'staged-brand' } }), 'extension@staged-brand.extension');
    assert.strictEqual(deriveFirefoxId({}), '');
  }));

  test('firefox: the CONFIG listing id is the gecko id, and a contradicting manifest fails (#893)', step(async () => {
    // One home for the AMO add-on id: a brand declares it in config and the
    // manifest is written from it, so a publish and a package can never
    // address two different add-ons.
    const configured = stageProject({
      config: `{ brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' }, targets: { extension: { type: 'extension', listings: { firefox: { id: 'addon@staged.example.com' } } } } }`,
      files: { 'dist/manifest.json': MANIFEST(`description: 'id comes from config'`) },
    });
    const contradicting = stageProject({
      config: `{ brand: { id: 'staged-brand', name: 'Staged' }, targets: { extension: { type: 'extension', listings: { firefox: { id: 'addon@staged.example.com' } } } } }`,
      files: { 'dist/manifest.json': MANIFEST(`browser_specific_settings: { gecko: { id: 'other@staged.example.com' } }`) },
    });

    try {
      await inProject(configured, async (task) => {
        const outputDir = path.join(configured, 'out-firefox');
        await task.compileManifest(outputDir, 'firefox');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.strictEqual(m.browser_specific_settings.gecko.id, 'addon@staged.example.com');
      });

      await inProject(contradicting, async (task) => {
        let thrown = null;
        await task.compileManifest(path.join(contradicting, 'out-firefox'), 'firefox').catch((e) => { thrown = e; });
        assert.ok(thrown instanceof Error);
        assert.match(thrown.message, /other@staged\.example\.com/);
        assert.match(thrown.message, /addon@staged\.example\.com/);
        assert.strictEqual(fs.existsSync(path.join(contradicting, 'out-firefox', 'manifest.json')), false);
      });
    } finally {
      fs.rmSync(configured, { recursive: true, force: true });
      fs.rmSync(contradicting, { recursive: true, force: true });
    }
  }));

  test('store description assets ship RENDERED brand tokens: English and translated (#289)', step(async () => {
    // The scaffolded config/description.md is written with `{{ brand.name }}`
    // tokens; copied verbatim they reach the live store listing unrendered.
    const source = `{{ brand.name }} makes browsing better.\nGet it at {{ brand.url }}.`;
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged Brand', url: 'https://staged.example.com' } }`,
      files: {
        'config/description.md': source,
        // A translated variant carries the same tokens through the translator, saved under its source's hash
        'translations/es/description.json': JSON.stringify({ [hashKey(source)]: `{{ brand.name }} mejora tu navegación.\n` }),
      },
    });
    try {
      await inProject(tmp, async (task) => {
        await task.deployStoreAssets();

        const descDir = path.join(tmp, 'packaged', 'assets', 'description');

        const en = fs.readFileSync(path.join(descDir, 'en.md'), 'utf8');
        assert.ok(en.includes('Staged Brand makes browsing better.'), `expected ${JSON.stringify(en)} to include ${JSON.stringify('Staged Brand makes browsing better.')}`);
        assert.ok(en.includes('Get it at https://staged.example.com.'), `expected ${JSON.stringify(en)} to include ${JSON.stringify('Get it at https://staged.example.com.')}`);
        assert.ok(!en.includes('{{'), `expected ${JSON.stringify(en)} not to include ${JSON.stringify('{{')}`);

        const es = fs.readFileSync(path.join(descDir, 'es.md'), 'utf8');
        assert.ok(es.includes('Staged Brand mejora tu navegación.'), `expected ${JSON.stringify(es)} to include ${JSON.stringify('Staged Brand mejora tu navegación.')}`);
        assert.ok(!es.includes('{{'), `expected ${JSON.stringify(es)} not to include ${JSON.stringify('{{')}`);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('homepage_url is baked from brand.url on every target, declared wins, absent ships nothing (#576)', step(async () => {
    const derived = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com/extension' } }`,
      files: { 'dist/manifest.json': MANIFEST(`description: 'no homepage_url declared'`) },
    });
    const declared = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com' } }`,
      files: { 'dist/manifest.json': MANIFEST(`homepage_url: 'https://staged.example.com/chrome'`) },
    });
    const noBrandUrl = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged' } }`,
      files: { 'dist/manifest.json': MANIFEST(`browser_specific_settings: { gecko: { id: 'staged@example.com' } }`) },
    });

    try {
      // Chrome and Firefox both link the store listing's developer site from it
      for (const target of ['chrome', 'firefox']) {
        await inProject(derived, async (task) => {
          const outputDir = path.join(derived, `out-${target}`);
          await task.compileManifest(outputDir, target);
          const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
          assert.strictEqual(m.homepage_url, 'https://staged.example.com/extension');
        });
      }

      await inProject(declared, async (task) => {
        const outputDir = path.join(declared, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.strictEqual(m.homepage_url, 'https://staged.example.com/chrome');
      });

      await inProject(noBrandUrl, async (task) => {
        const outputDir = path.join(noBrandUrl, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
        assert.strictEqual(m.homepage_url, undefined);
      });
    } finally {
      fs.rmSync(derived, { recursive: true, force: true });
      fs.rmSync(declared, { recursive: true, force: true });
      fs.rmSync(noBrandUrl, { recursive: true, force: true });
    }
  }));

  test('config tokens in the manifest resolve before writing, an unresolved one fails the compile (#958)', step(async () => {
    const config = `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com' } }`;
    const SCRIPT = (match) => MANIFEST(`content_scripts: [{ matches: ['${match}'], js: ['content.js'] }]`);
    const resolved = stageProject({ config, files: { 'dist/manifest.json': SCRIPT('{{ brand.url }}/*') } });
    const typo = stageProject({ config, files: { 'dist/manifest.json': SCRIPT('{{ brand.uri }}/*') } });

    try {
      await inProject(resolved, async (task) => {
        await task.compileManifest(path.join(resolved, 'out'), 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(resolved, 'out', 'manifest.json'), 'utf8'));
        assert.deepStrictEqual(m.content_scripts[0].matches, ['https://staged.example.com/*']);
      });

      // A literal token is a match pattern Chrome refuses to load
      await inProject(typo, async (task) => {
        let thrown = null;
        await task.compileManifest(path.join(typo, 'out'), 'chrome').catch((e) => { thrown = e; });
        assert.ok(thrown instanceof Error, 'expected the compile to throw');
        assert.ok(thrown.message.includes('{{ brand.uri }}'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('{{ brand.uri }}')}`);
        assert.strictEqual(fs.existsSync(path.join(typo, 'out', 'manifest.json')), false);
      });
    } finally {
      fs.rmSync(resolved, { recursive: true, force: true });
      fs.rmSync(typo, { recursive: true, force: true });
    }
  }));

  test('every manifest match pattern is checked, an illegal one fails the compile naming it (#957)', step(async () => {
    const config = `{ brand: { id: 'staged', name: 'Staged' } }`;
    const LEGAL = ['*://*.example.com/*', 'https://example.com/*', 'http://localhost:*/*', 'file:///*', '<all_urls>'];
    const ILLEGAL = ['htp://example.com/*', 'https://example.com'];
    const list = (patterns) => patterns.map((p) => `'${p}'`).join(', ');
    const HOSTS = (patterns) => MANIFEST(`host_permissions: [${list(patterns)}]`);
    const SCRIPT = (patterns) => MANIFEST(`content_scripts: [{ matches: [${list(patterns)}], js: ['content.js'] }]`);
    const legal = stageProject({
      config,
      files: { 'dist/manifest.json': MANIFEST(`host_permissions: [${list(LEGAL)}], content_scripts: [{ matches: [${list(LEGAL)}], js: ['content.js'] }]`) },
    });
    const illegal = {
      host_permissions: stageProject({ config, files: { 'dist/manifest.json': HOSTS(ILLEGAL) } }),
      'content_scripts[].matches': stageProject({ config, files: { 'dist/manifest.json': SCRIPT(ILLEGAL) } }),
    };

    try {
      await inProject(legal, async (task) => {
        await task.compileManifest(path.join(legal, 'out'), 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(legal, 'out', 'manifest.json'), 'utf8'));
        assert.deepStrictEqual(m.host_permissions, LEGAL);
        assert.deepStrictEqual(m.content_scripts[0].matches, LEGAL);
      });

      // Chrome refuses to load a manifest carrying any of these, so the build stops first
      for (const [where, tmp] of Object.entries(illegal)) {
        await inProject(tmp, async (task) => {
          let thrown = null;
          await task.compileManifest(path.join(tmp, 'out'), 'chrome').catch((e) => { thrown = e; });
          assert.ok(thrown instanceof Error, `${where}: expected the compile to throw`);
          assert.ok(thrown.message.includes('illegal match pattern'), `${where}: expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('illegal match pattern')}`);
          for (const pattern of ILLEGAL) assert.ok(thrown.message.includes(pattern), `${where}: expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify(pattern)}`);
          assert.strictEqual(fs.existsSync(path.join(tmp, 'out', 'manifest.json')), false, where);
        });
      }
    } finally {
      fs.rmSync(legal, { recursive: true, force: true });
      for (const tmp of Object.values(illegal)) fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the match-pattern check reads every key that carries one, once per distinct pattern', step(async () => {
    const { illegalMatchPatterns } = require(path.join(SRC, 'gulp', 'tasks', 'package.js'));
    const manifest = {
      content_scripts: [{ matches: ['https://a.example/*', 'bad-a'], exclude_matches: ['bad-b', 'bad-a'] }],
      host_permissions: ['<all_urls>', 'bad-c'],
      optional_host_permissions: ['*://*/foo', 'bad-d'],
      web_accessible_resources: [{ resources: ['x.png'], matches: ['file:///*', 'bad-e'] }],
    };

    assert.deepStrictEqual(illegalMatchPatterns(manifest), ['bad-a', 'bad-b', 'bad-c', 'bad-d', 'bad-e']);
    assert.deepStrictEqual(illegalMatchPatterns({}), []);
  }));

  test('externally_connectable: a build-mode default is the BRAND origin, no dev origin (#583)', step(async () => {
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com' } }`,
      files: { 'dist/manifest.json': MANIFEST(`description: 'no externally_connectable anywhere'`) },
    });
    try {
      await withEnv({ ...CLEARED, OMEGA_BUILD_MODE: 'true' }, () => inProject(tmp, async (task) => {
        const outputDir = path.join(tmp, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));

        // The published extension is reachable from the brand's own site;
        // the localhost dev origin is not in a packaged build
        assert.deepStrictEqual(m.externally_connectable.matches, ['https://staged.example.com/*']);
      }));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('externally_connectable: a dev default carries the brand origin AND the dev origin (#583)', step(async () => {
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com/' } }`,
      files: { 'dist/manifest.json': MANIFEST(`description: 'no externally_connectable anywhere'`) },
    });

    try {
      await inProject(tmp, async (task) => {
        const outputDir = path.join(tmp, 'out');
        await task.compileManifest(outputDir, 'chrome');
        const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));

        // A trailing slash in brand.url is normalized to a match pattern
        assert.deepStrictEqual(m.externally_connectable.matches, [
          'https://staged.example.com/*',
          'https://localhost:4000/*',
        ]);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('externally_connectable: a DECLARED consumer value still wins in build mode (#583, #260)', step(async () => {
    const declared = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com' } }`,
      files: { 'dist/manifest.json': MANIFEST(`externally_connectable: { matches: ['https://partner.example.com/*'] }`) },
    });
    const emptied = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com' } }`,
      files: { 'dist/manifest.json': MANIFEST(`externally_connectable: { matches: [] }`) },
    });
    try {
      await withEnv({ ...CLEARED, OMEGA_BUILD_MODE: 'true' }, async () => {
        await inProject(declared, async (task) => {
          const outputDir = path.join(declared, 'out');
          await task.compileManifest(outputDir, 'chrome');
          const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
          assert.deepStrictEqual(m.externally_connectable.matches, ['https://partner.example.com/*']);
        });

        await inProject(emptied, async (task) => {
          const outputDir = path.join(emptied, 'out');
          await task.compileManifest(outputDir, 'chrome');
          const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
          assert.strictEqual(m.externally_connectable, undefined);
        });
      });
    } finally {
      fs.rmSync(declared, { recursive: true, force: true });
      fs.rmSync(emptied, { recursive: true, force: true });
    }
  }));

  test('build hooks run from the NESTED hooks/build/pre.js setup migrates to (#571)', step(async () => {
    const tmp = stageHookProject({ 'hooks/build/pre.js': HOOK('nested') });
    try {
      await inProject(tmp, async (task) => {
        assert.strictEqual(await runPackage(task), undefined);
        const ran = JSON.parse(fs.readFileSync(path.join(tmp, 'hook-ran.json'), 'utf8'));
        assert.strictEqual(ran.which, 'nested');
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('a build hook receives the ONE OMEGA ctx shape: { build, projectRoot, mode } (#591)', step(async () => {
    const tmp = stageHookProject({ 'hooks/build/pre.js': HOOK('nested') });
    try {
      await inProject(tmp, async (task) => {
        assert.strictEqual(await runPackage(task), undefined);

        const ran = JSON.parse(fs.readFileSync(path.join(tmp, 'hook-ran.json'), 'utf8'));
        assert.deepStrictEqual(ran.keys, ['build', 'mode', 'projectRoot']);
        assert.strictEqual(ran.projectRoot, fs.realpathSync(tmp));
        assert.strictEqual(ran.mode, 'development');
        assert.strictEqual(ran.hasBuild, true);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('a build hook run under OMEGA_BUILD_MODE gets mode: production (#591)', step(async () => {
    const tmp = stageHookProject({ 'hooks/build/pre.js': HOOK('nested') });
    try {
      await withEnv({ ...CLEARED, OMEGA_BUILD_MODE: 'true' }, () => inProject(tmp, async (task) => {
        // A build-mode package also zips the source from git, which this temp
        // project has none of; the pre hook runs before that step.
        await runPackage(task);

        const ran = JSON.parse(fs.readFileSync(path.join(tmp, 'hook-ran.json'), 'utf8'));
        assert.strictEqual(ran.mode, 'production');
      }));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('a project with no hook at all logs the miss through the framework logger, never a bare console.warn (#571)', step(async (t) => {
    const tmp = stageHookProject({});
    const warned = captureConsole(t, ['warn']);
    try {
      await inProject(tmp, async (task) => {
        assert.strictEqual(await runPackage(task), undefined);
      });
      assert.deepStrictEqual(warned.filter((line) => /hook/i.test(line)), []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
