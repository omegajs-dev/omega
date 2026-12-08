/**
 * Update service tests — the REAL install/build handler against temp brand
 * monorepos, with real `npm run build` spawns (a one-liner that appends to
 * dist/, so every run is counted on disk). What they pin is the incremental
 * contract (#445): the two fingerprints — the target's own files and its
 * installed `@omega.js/*` frameworks, in both the npm-install and the
 * local-link lane — the converged skip that follows when neither moved, the
 * `--force` override, and the missing/corrupt cache falling back to a full
 * run that rewrites the file.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { recordBrand } = require('@omega.js/config');

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega (#677).
require('@omega.js/devkit/test/temp-home');

const targets = require('../src/services/update/write/targets.js');

// Counted on disk: dist/ is excluded from the fingerprint sweep, so the build
// recording itself never dirties the target's own input set.
const BUILD_SCRIPT = "node -e \"const fs=require('fs');fs.mkdirSync('dist',{recursive:true});fs.appendFileSync('dist/builds.txt','x')\"";

/**
 * Stage a brand root with one web target that declares @omega.js/web, plus the
 * installed framework it resolves to (a plain directory = the npm-install
 * lane; `linked` symlinks it from outside the brand = the local-link lane).
 */
function stageBrand({ linked = false, version = '0.1.0' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omega-update-test-')));
  const targetPath = path.join(root, 'targets', 'website');

  jetpack.write(path.join(targetPath, 'package.json'), {
    name: 'website',
    private: true,
    scripts: { build: BUILD_SCRIPT },
    dependencies: { '@omega.js/web': `^${version}` },
  });
  jetpack.write(path.join(targetPath, 'src', 'index.md'), '# home\n');

  // The merge-chain layers above the target — part of the build's input set
  jetpack.write(path.join(root, 'config', 'omega.json5'), `{ brand: { id: 'fixture', name: 'Fixture' } }`);
  jetpack.write(path.join(root, '.env'), 'KEY="value"\n');

  const installedPath = path.join(root, 'node_modules', '@omega.js', 'web');
  const frameworkPath = linked ? path.join(root, '..', `${path.basename(root)}-framework`) : installedPath;

  jetpack.write(path.join(frameworkPath, 'package.json'), { name: '@omega.js/web', version });
  jetpack.write(path.join(frameworkPath, 'dist', 'build.js'), 'module.exports = 1;\n');

  if (linked) {
    jetpack.dir(path.dirname(installedPath));
    fs.symlinkSync(path.resolve(frameworkPath), installedPath);
  }

  return { root, targetPath, frameworkPath };
}

/** Run the update service's write handler over the staged brand. */
function run(root, targetPath, options = {}) {
  return targets({
    brandRoot: root,
    targets: [{ name: 'website', path: targetPath, target: 'web' }],
    options,
  });
}

/** How many times the target's build script has run. */
function buildCount(targetPath) {
  return (jetpack.read(path.join(targetPath, 'dist', 'builds.txt')) || '').length;
}

function readCacheFile(root) {
  return jetpack.read(path.join(root, '.omega', 'cache', 'update.json'), 'json');
}

/** The one build step the handler records for the target. */
function buildStep(result) {
  return result.output.results.website.steps.find((step) => step.phase === 'build');
}

describe('update', () => {
  // ─── Converged skip ──────────────────────────────────────────────────────────
  test('an unchanged target skips its build and the cache records both fingerprints', async () => {
    const { root, targetPath } = stageBrand();

    const first = await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 1, 'first run builds');
    assert.strictEqual(buildStep(first).skipped, undefined, 'first run really built');

    const second = await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 1, 'converged rerun builds nothing');
    assert.deepStrictEqual({ skipped: buildStep(second).skipped, reason: buildStep(second).reason, success: buildStep(second).success }, { skipped: true, reason: 'converged', success: true });

    const cache = readCacheFile(root);
    assert.strictEqual(cache.version, 2); // v2: the per-target map key is `targets` (#455)
    assert.ok(cache.targets.website.files, 'target-file fingerprint cached');
    assert.ok(cache.targets.website.frameworks, 'framework fingerprint cached');
    assert.ok(cache.targets.website.updatedAt, 'stamped');
  });

  // ─── Target files ────────────────────────────────────────────────────────────
  test('a changed target source file triggers the build again', async () => {
    const { root, targetPath } = stageBrand();

    await run(root, targetPath);
    jetpack.write(path.join(targetPath, 'src', 'index.md'), '# home, edited\n');
    await run(root, targetPath);

    assert.strictEqual(buildCount(targetPath), 2, 'a source edit is fresh input');
  });

  test('build output, logs and machinery dirs never count as target input', async () => {
    const { root, targetPath } = stageBrand();

    await run(root, targetPath);
    jetpack.write(path.join(targetPath, 'dist', 'index.html'), '<html></html>');
    jetpack.write(path.join(targetPath, '.temp', 'scratch.json'), { a: 1 });
    jetpack.write(path.join(targetPath, 'logs', 'website.log'), 'noise');
    jetpack.write(path.join(targetPath, 'firebase-debug.log'), 'noise');
    jetpack.write(path.join(targetPath, 'node_modules', 'left-pad', 'index.js'), '//');
    await run(root, targetPath);

    assert.strictEqual(buildCount(targetPath), 1, 'excluded paths leave the target converged');
  });

  test('a brand-level config or .env edit triggers the build again', async () => {
    const { root, targetPath } = stageBrand();

    await run(root, targetPath);
    jetpack.write(path.join(root, 'config', 'omega.json5'), `{ brand: { id: 'fixture', name: 'Fixture, renamed' } }`);
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 2, 'a brand config edit is fresh input');

    jetpack.write(path.join(root, '.env'), 'KEY="changed value"\n');
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 3, 'a brand .env edit is fresh input');
  });

  test('#681: a brand `.env.<environment>` overlay edit triggers the build again', async () => {
    const { root, targetPath } = stageBrand();

    await run(root, targetPath);

    // The overlay is a real layer of the cascade (#586) and it carries the values
    // that DIFFER per environment, which is exactly what a build bakes in. The
    // chain fingerprinted the base `.env` by exact path only, so editing the
    // overlay left the target converged and the build served the old key.
    jetpack.write(path.join(root, '.env.development'), 'KEY="from the overlay"\n');
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 2, 'a new brand overlay is fresh input');

    jetpack.write(path.join(root, '.env.development'), 'KEY="edited in the overlay"\n');
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 3, 'a brand overlay edit is fresh input');

    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 3, 'an untouched overlay leaves the target converged');
  });

  // #677: the company layer is part of a build's input set too, and it resolves
  // through the ONE rule: the same relative path inside the company tree.
  test('a company config or .env edit triggers the build again', async () => {
    const { root, targetPath } = stageBrand();

    const companyBrandRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-update-company-'));
    jetpack.write(path.join(companyBrandRoot, 'company', 'config', 'omega.json5'), '{ monitoring: { providers: { sentry: { org: "fixture-co" } } } }');
    jetpack.write(path.join(companyBrandRoot, 'company', '.env'), 'COMPANY_KEY="value"\n');
    recordBrand({ id: 'fixture-co', root: companyBrandRoot, name: 'Fixture Co', url: 'https://fixture-co.test' });
    jetpack.write(path.join(root, 'config', 'omega.json5'), `{ brand: { id: 'fixture', name: 'Fixture' }, company: { id: 'fixture-co' } }`);

    await run(root, targetPath);

    jetpack.write(path.join(companyBrandRoot, 'company', 'config', 'omega.json5'), '{ monitoring: { providers: { sentry: { org: "fixture-co-renamed" } } } }');
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 2, 'a company config edit is fresh input');

    jetpack.write(path.join(companyBrandRoot, 'company', '.env'), 'COMPANY_KEY="changed value"\n');
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 3, 'a company .env edit is fresh input');

    jetpack.write(path.join(companyBrandRoot, 'company', '.env.development'), 'COMPANY_KEY="from the overlay"\n');
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 4, 'a company overlay is fresh input');

    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 4, 'an untouched company layer leaves the target converged');
  });

  // ─── Frameworks ──────────────────────────────────────────────────────────────
  test('an installed framework version bump triggers the build again', async () => {
    const { root, targetPath, frameworkPath } = stageBrand();

    await run(root, targetPath);
    jetpack.write(path.join(frameworkPath, 'package.json'), { name: '@omega.js/web', version: '0.2.0' });
    await run(root, targetPath);

    assert.strictEqual(buildCount(targetPath), 2, 'a new installed version is fresh input');
  });

  test('a locally linked framework rebuild triggers the build again', async () => {
    const { root, targetPath, frameworkPath } = stageBrand({ linked: true });

    await run(root, targetPath);
    await run(root, targetPath);
    assert.strictEqual(buildCount(targetPath), 1, 'a link with untouched dist stays converged');

    jetpack.write(path.join(frameworkPath, 'dist', 'build.js'), 'module.exports = 2; // rebuilt\n');
    await run(root, targetPath);

    assert.strictEqual(buildCount(targetPath), 2, "the link target's build output is fresh input");
  });

  // ─── Overrides ───────────────────────────────────────────────────────────────
  test('--force rebuilds a converged target', async () => {
    const { root, targetPath } = stageBrand();

    await run(root, targetPath);
    const forced = await run(root, targetPath, { force: true });

    assert.strictEqual(buildCount(targetPath), 2, 'force ignores the cache');
    assert.strictEqual(buildStep(forced).skipped, undefined, 'forced run really built');
  });

  test('a corrupt cache is treated as fresh and rewritten', async () => {
    const { root, targetPath } = stageBrand();

    await run(root, targetPath);
    jetpack.write(path.join(root, '.omega', 'cache', 'update.json'), '{ not json');
    await run(root, targetPath);

    assert.strictEqual(buildCount(targetPath), 2, 'an unreadable cache means a full run');
    assert.ok(readCacheFile(root).targets.website.files, 'and the file is rebuilt');
  });

  test('a dry run neither builds nor writes the cache', async () => {
    const { root, targetPath } = stageBrand();

    const result = await run(root, targetPath, { dryRun: true });

    assert.strictEqual(buildCount(targetPath), 0, 'dry run builds nothing');
    assert.strictEqual(buildStep(result).dryRun, true);
    assert.strictEqual(jetpack.exists(path.join(root, '.omega', 'cache', 'update.json')), false, 'no cache written');
  });

  // ─── Translation ─────────────────────────────────────────────────────────────
  test('a non-interactive update builds the web and the extension target cache-only, and a type that translates nothing with no flag', async () => {
    // Each build records the arguments npm handed its script (a file, so node never reads them as its own options)
    const ARGS_SCRIPT = 'node record-args.js';
    const RECORD = "const fs = require('fs');\nfs.mkdirSync('dist', { recursive: true });\nfs.writeFileSync('dist/args.json', JSON.stringify(process.argv.slice(2)));\n";
    const { root, targetPath: webPath } = stageBrand();
    const extensionPath = path.join(root, 'targets', 'extension');
    jetpack.write(path.join(webPath, 'package.json'), { ...jetpack.read(path.join(webPath, 'package.json'), 'json'), scripts: { build: ARGS_SCRIPT } });
    jetpack.write(path.join(webPath, 'record-args.js'), RECORD);
    jetpack.write(path.join(extensionPath, 'record-args.js'), RECORD);
    jetpack.write(path.join(extensionPath, 'package.json'), {
      name: 'extension',
      private: true,
      scripts: { build: ARGS_SCRIPT },
      dependencies: { '@omega.js/extension': '^0.1.0' },
    });
    jetpack.write(path.join(root, 'node_modules', '@omega.js', 'extension', 'package.json'), { name: '@omega.js/extension', version: '0.1.0' });
    // desktop's row says translates: false
    const desktopPath = path.join(root, 'targets', 'desktop');
    jetpack.write(path.join(desktopPath, 'record-args.js'), RECORD);
    jetpack.write(path.join(desktopPath, 'package.json'), {
      name: 'desktop',
      private: true,
      scripts: { build: ARGS_SCRIPT },
      dependencies: { '@omega.js/desktop': '^0.1.0' },
    });
    jetpack.write(path.join(root, 'node_modules', '@omega.js', 'desktop', 'package.json'), { name: '@omega.js/desktop', version: '0.1.0' });

    const previous = process.env.OMEGA_NON_INTERACTIVE;
    process.env.OMEGA_NON_INTERACTIVE = '1';
    try {
      await targets({
        brandRoot: root,
        targets: [
          { name: 'website', path: webPath, target: 'web' },
          { name: 'extension', path: extensionPath, target: 'extension' },
          { name: 'desktop', path: desktopPath, target: 'desktop' },
        ],
        options: {},
      });
    } finally {
      if (previous === undefined) delete process.env.OMEGA_NON_INTERACTIVE;
      else process.env.OMEGA_NON_INTERACTIVE = previous;
    }

    assert.deepStrictEqual(jetpack.read(path.join(webPath, 'dist', 'args.json'), 'json'), ['--cached-only'], 'web');
    assert.deepStrictEqual(jetpack.read(path.join(extensionPath, 'dist', 'args.json'), 'json'), ['--cached-only'], 'extension');
    assert.deepStrictEqual(jetpack.read(path.join(desktopPath, 'dist', 'args.json'), 'json'), [], 'desktop');
  });
});
