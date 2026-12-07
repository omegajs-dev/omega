/**
 * Test: cli/utils/ensure-target.js — the engines.node stamp
 * The engines.node stamp derives from the FRAMEWORK's pinned Cloud Functions
 * runtime (`omega.functionsRuntime` — engines.node is the dev floor `>=22.22`,
 * not a version) — never the ambient process. The scaffold must produce the
 * same app under any shell Node (cp195 journey catch: an ambient-24 run
 * stamped 24 against the v22/* .nvmrc default and `omega dev` died on the
 * omega.initialize() version mismatch).
 */
const path = require('path');
const os = require('os');
const fs = require('fs');

const { ensureTargetOffline } = require('./_ensure-target-offline.js');
const frameworkPackage = require('../../package.json');
const { withScratchHome } = require('./_scratch-home.js');
const defineCases = require('../../dist/vendor/devkit/test/define-cases.js');

// ensureTarget() against a bare manifest in a temp dir runs the REAL stamp
async function runScaffoldPackageJson(manifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engines-pin-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2));

  await ensureTargetOffline({ projectDir: dir });

  const written = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  return written;
}

module.exports = defineCases(withScratchHome({
  description: 'ensureTarget engines.node pin (framework SSOT, never ambient)',
  type: 'group',

  tests: [
    {
      name: 'fresh-app-gets-the-framework-pin',
      async run({ expect }) {
        const frameworkMajor = String(parseInt(frameworkPackage.omega.functionsRuntime, 10));
        const written = await runScaffoldPackageJson({ name: 'pin-test-app' });

        expect(written.engines.node, `engines.node must be the framework's pinned runtime (${frameworkMajor}), independent of the node running the scaffold (${process.versions.node})`).toBe(frameworkMajor);
      },
    },

    {
      name: 'existing-engines-survive-untouched',
      async run({ expect }) {
        const written = await runScaffoldPackageJson({ name: 'pin-test-app', engines: { node: '20' } });

        expect(written.engines.node, 'a consumer-authored engines.node is never overwritten').toBe('20');
      },
    },

    {
      name: 'nvmrc-lockstep-fix-writes-the-same-major',
      async run({ expect }) {
        // The nvmrc target check heals .nvmrc to `v<engines.node>/*` — with
        // engines stamped from the framework pin, both files must agree
        const frameworkMajor = String(parseInt(frameworkPackage.omega.functionsRuntime, 10));
        const written = await runScaffoldPackageJson({ name: 'pin-test-app' });

        expect(`v${written.engines.node}/*`, '.nvmrc heal target (v<engines>/*) matches the framework pin').toBe(`v${frameworkMajor}/*`);
      },
    },
  ],
}));
