/**
 * Test: `withScratchHome` takes a scratch home before a suite's own `setup`
 * and gives it back after its own `cleanup`, pass or fail
 *
 * Run: npx omega test backend:helpers/scratch-home
 *
 * Each case drives a hand-made suite object's `setup` and `cleanup` directly,
 * never through the runner, over an earlier home that is a folder of the case
 * itself, so the machine's brand list is never involved.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { loadConfig } = require('./_shared-config.js');
const { withScratchHome } = require('./_scratch-home.js');
const defineCases = require('../../dist/vendor/devkit/test/define-cases.js');
const { takeScratchHome } = require('../../dist/vendor/devkit/test/scratch-home.js');

const SEEDED = `${JSON.stringify({ 'seeded-brand': { root: os.tmpdir(), name: 'Seeded', url: null } })}\n`;

// Point OMEGA_HOME at a fresh folder of the case; the after puts the run's own home back.
function earlierHome(after) {
  after(takeScratchHome());
  return process.env.OMEGA_HOME;
}

module.exports = defineCases({
  description: 'withScratchHome: a scratch home around a suite',
  type: 'group',

  tests: [
    {
      name: 'setup-takes-a-new-home-first-and-cleanup-gives-the-earlier-one-back',
      async run({ expect, after }) {
        const earlier = earlierHome(after);
        let homeInSetup = null;

        const suite = withScratchHome({
          description: 'hand-made',
          tests: [],
          setup() { homeInSetup = process.env.OMEGA_HOME; },
        });

        await suite.setup({});
        const scratch = process.env.OMEGA_HOME;
        after(() => fs.rmSync(scratch, { recursive: true, force: true }));

        expect(scratch, 'the home moved off the earlier one').not.toBe(earlier);
        expect(fs.statSync(scratch).isDirectory(), `${scratch} exists while taken`).toBe(true);
        expect(homeInSetup, "the suite's own setup ran on the scratch home").toBe(scratch);

        await suite.cleanup({});

        expect(process.env.OMEGA_HOME, 'the earlier home is back').toBe(earlier);
        expect(fs.existsSync(scratch), `${scratch} is left behind`).toBe(false);
      },
    },

    {
      name: 'a-recording-load-writes-in-the-scratch-home-and-leaves-the-earlier-list-alone',
      async run({ expect, after }) {
        const earlier = earlierHome(after);
        jetpack.write(path.join(earlier, 'brands.json'), SEEDED);

        const brandRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'backend-scratch-brand-')));
        after(() => fs.rmSync(brandRoot, { recursive: true, force: true }));
        jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), `{
          brand: { id: 'scratch-brand', name: 'Scratch Brand', url: 'https://scratch.test' },
          targets: { backend: { type: 'backend' } },
        }`);

        const suite = withScratchHome({ description: 'hand-made', tests: [] });
        await suite.setup({});
        const scratch = process.env.OMEGA_HOME;
        after(() => fs.rmSync(scratch, { recursive: true, force: true }));

        loadConfig(brandRoot, 'backend');
        const recorded = jetpack.read(path.join(scratch, 'brands.json'), 'json');

        await suite.cleanup({});

        expect(recorded['scratch-brand'].root, 'the load recorded its brand in the scratch home').toBe(brandRoot);
        expect(jetpack.read(path.join(earlier, 'brands.json')), 'the earlier list is byte for byte as seeded').toBe(SEEDED);
      },
    },

    {
      name: 'a-throwing-suite-cleanup-still-gives-the-home-back-and-reaches-the-caller',
      async run({ expect, after }) {
        const earlier = earlierHome(after);

        const suite = withScratchHome({
          description: 'hand-made',
          tests: [],
          cleanup() { throw new Error('suite cleanup broke'); },
        });

        await suite.setup({});
        const scratch = process.env.OMEGA_HOME;
        after(() => fs.rmSync(scratch, { recursive: true, force: true }));

        await expect(suite.cleanup({}), 'the error reaches the caller').rejects.toThrow('suite cleanup broke');

        expect(process.env.OMEGA_HOME, 'the earlier home is back').toBe(earlier);
        expect(fs.existsSync(scratch), `${scratch} is left behind`).toBe(false);
      },
    },
  ],
});
