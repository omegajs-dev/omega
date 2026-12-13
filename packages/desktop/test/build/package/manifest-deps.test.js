// Build-layer test: a library the runtime source requires by BARE specifier is
// DECLARED by this package. The monorepo root hoists every workspace's deps, so
// `require('sharp')` resolves locally even when the manifest never names it, while
// the packed tarball a runner installs carries only what the manifest declares.
// Scope: src/lib and src/gulp, the two trees that run unbundled from the installed
// package. Internal `@omega.js/*` packages are excluded: prepare vendors them into
// dist/vendor and rewires the requires, so an install never resolves them by name.

const path = require('path');
const fs = require('fs');
const { builtinModules } = require('module');
const { packageName } = require('../../../dist/vendor/devkit/load-forms.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..');
const SOURCE_DIRS = ['lib', 'gulp'];

// The two specifiers ALLOWED undeclared, each required in a try/catch whose catch is
// the documented behaviour: firebase (@omega.js/client's; the client bridge falls
// back to no-op mode, lib/auth.js) and app-builder-bin (electron-builder's; blockmap
// generation warns and skips, lib/sign-helpers/update-info.js).
const GUARDED = new Set(['firebase', 'app-builder-bin']);

// Every bare specifier `require`d under a dir, as package names.
function requiredPackages(dir) {
  const names = new Map();

  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);

      if (entry.isDirectory()) {
        walk(file);
        continue;
      }
      if (!entry.name.endsWith('.js')) {
        continue;
      }

      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const specifier = match[1];
        if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) {
          continue;
        }

        const name = packageName(specifier);
        if (builtinModules.includes(name)) {
          continue;
        }

        if (!names.has(name)) {
          names.set(name, path.relative(PACKAGE_ROOT, file));
        }
      }
    }
  };

  walk(dir);

  return names;
}

describe('manifest deps: what the runtime source requires, the package declares', () => {
  const step = steps();

  test('every bare require under src/lib and src/gulp is declared by the manifest', step(() => {
    const pkg = require(path.join(PACKAGE_ROOT, 'package.json'));
    // dependencies ship inside the tarball; peers and optionals are installed
    // beside it (ensureTarget installs the peers on every verb).
    const declared = new Set([
      ...Object.keys(pkg.dependencies || {}),
      ...Object.keys(pkg.peerDependencies || {}),
      ...Object.keys(pkg.optionalDependencies || {}),
    ]);

    // dist/ is the tree an installed package carries: src/ as prepare writes it,
    // with the @omega.js requires rewired to dist/vendor (skipped below).
    const undeclared = [];
    for (const dir of SOURCE_DIRS) {
      for (const [name, file] of requiredPackages(path.join(PACKAGE_ROOT, 'dist', dir))) {
        // The package requiring ITSELF is node's self-reference through the
        // exports map, and the internal packages are vendored at prepare time.
        if (name === pkg.name || name.startsWith('@omega.js/') || GUARDED.has(name)) {
          continue;
        }
        if (!declared.has(name)) {
          undeclared.push(`${name} (${file})`);
        }
      }
    }

    assert.deepStrictEqual(undeclared, []);
  }));

  test('sharp, which the icon pipeline requires, is a dependency and not a hoisted accident', step(() => {
    const pkg = require(path.join(PACKAGE_ROOT, 'package.json'));

    assert.strictEqual(Boolean(pkg.dependencies.sharp), true);
    const source = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'), 'utf8');
    assert.ok(source.includes("require('sharp')"), `expected ${JSON.stringify(source)} to include ${JSON.stringify("require('sharp')")}`);
  }));
});
