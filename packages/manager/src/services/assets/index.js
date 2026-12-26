/**
 * Assets service: the brand's derived visual collateral generated from its
 * logo sources: wordmark/combomark SVGs, color/black variants + PNG size
 * ladders, PSD template exports, macOS/Windows app icons and social profile
 * icons. A target's build derives its own brand image (devkit's brand-image).
 *
 * Sources are committed at `assets/logo/*.svg`; each, like a PSD template and the
 * font, resolves at the strongest level holding it, never copied. Derived files
 * land in `.omega/assets/`, mtime-diffed; `--reset-assets` clears them (lib/reset.js).
 * A brandmark no level holds is written into the brand once: by MrLogo when a credential
 * is set (lib/brandmark-api.js), else a starter with the brand's first letter.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { input } = require('@omega.js/devkit/prompt');
const { withSpinner } = require('@omega.js/devkit/flows');
const { resolveLogoAuth, generateBrandmark, MRLOGO_KEYS, MRLOGO_URL } = require('./lib/brandmark-api.js');
const { STARTER_FONT, loadFont } = require('./lib/font-loader.js');
const { resolveResetKinds, resetAssetsCache } = require('./lib/reset.js');
const { generateStarterMark } = require('./lib/svg-logo-generator.js');
const { canPrompt, dryRunPlan } = require('../../lib/run-gates.js');
const { MINT_ROOT, BRANDMARK_SOURCE, levelFile, resolveCompany } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

/**
 * The company whose folder is not on this machine, when the brand names another brand as its
 * company. A logo made here is for good, and it would beat that company's own, unread here.
 *
 * @param {object} context - The setup's context
 * @param {object} env - The env object that names the machine home
 * @returns {string|null} The company's id, or null when nothing of a company can be missing here
 */
function absentCompany({ brandConfig, brandRoot }, env) {
  const { id, root } = resolveCompany(brandRoot, brandConfig, { env });
  return id && id !== brandConfig.brand.id && !root ? id : null;
}

/**
 * Write the brand's starter brandmark, in `brand.font` when one is named.
 *
 * @param {object} context - The setup's context
 * @throws {Error} When the named font is found nowhere, or no letter can be drawn for the brand
 */
function writeStarterMark({ brandConfig, brandRoot, companyRoot, options }) {
  const { brand } = brandConfig;
  const { font, fontPath } = loadFont(brand.font || STARTER_FONT, brandRoot, { companyRoot, env: options?.env });

  jetpack.write(join(brandRoot, BRANDMARK_SOURCE), generateStarterMark(brand, font, fontPath));
  console.log(`    ${chalk.green('✓')} Made a starter logo at ${chalk.cyan(BRANDMARK_SOURCE)}: put the brand's real logo in its place`);
}

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.assets,
  setup: async (context) => {
    const { brandRoot, companyRoot } = context;
    const { env = process.env, dryRun = false } = context.options || {};
    const findBrandmark = () => levelFile(BRANDMARK_SOURCE, { brandRoot, companyRoot, env });
    let brandmark = findBrandmark();

    // The brandmark is the root of every derived asset, so when no level holds one the
    // brand gets its own: from MrLogo when a credential is set, which IS the consent to
    // spend the API call, else a starter, unless a logo of its own has an address already.
    if (!brandmark) {
      const wantsStarter = !MRLOGO_KEYS.some((key) => env[key]) && !context.brandConfig.brand.images?.brandmark;
      const absent = absentCompany(context, env);

      if (absent) {
        return { skip: true, reason: `no ${BRANDMARK_SOURCE} in the brand repo, and its company ${absent}, which may hold one, is not on this machine: no logo is made (clone the company and run any omega verb inside it once, or add the brand's logo source)` };
      }

      if (wantsStarter && dryRun) {
        dryRunPlan(`make a starter logo at ${BRANDMARK_SOURCE}`);
        return { skip: true, reason: `dry run: a real run makes the starter logo ${BRANDMARK_SOURCE} first` };
      }

      if (wantsStarter) {
        writeStarterMark(context);
      } else if (!dryRun) {
        try {
          const auth = await resolveLogoAuth(context);

          if (auth) {
            const direction = canPrompt(context.options)
              ? (await input({ message: 'Logo prompt (press Enter to skip):', default: '', env })).trim()
              : '';
            await withSpinner('Generating brandmark via MrLogo', () =>
              generateBrandmark({ brandConfig: context.brandConfig, brandmarkPath: join(brandRoot, BRANDMARK_SOURCE), direction, token: auth.token, env }), { env });
          }
        } catch (error) {
          console.log(`    ${chalk.yellow('⚠')} Brandmark generation failed${chalk.dim(`: ${error.message}`)}`);
        }
      }

      brandmark = findBrandmark();
      if (!brandmark) {
        return { skip: true, reason: `no ${BRANDMARK_SOURCE} in the brand repo or its company tree (add the brand's logo source, or make one at ${MRLOGO_URL}; no starter logo is made where brand.images.brandmark or ${MRLOGO_KEYS.join(' / ')} is set)` };
      }
    }

    const outDir = join(context.brandRoot, MINT_ROOT);

    // The force refresh: clear the asked kinds before the operations
    // run, so the mtime gate below sees them missing and rebuilds them. Loud
    // by design, because this is the one thing the service destroys and an
    // operator who typed the flag by accident has to see what went.
    const resetKinds = resolveResetKinds(context.options?.resetAssets);
    if (resetKinds.length > 0) {
      const { removed } = resetAssetsCache({ outDir, kinds: resetKinds, dryRun });
      const what = `${resetKinds.join(' + ')} (${removed.length} path${removed.length === 1 ? '' : 's'} under ${MINT_ROOT}/)`;

      if (dryRun) {
        dryRunPlan(`reset ${what}`);
      } else {
        console.log(`    ${chalk.yellow('↺')} Reset ${what}; regenerating below`);
      }
    }

    return {
      brandmarkPath: brandmark.path,
      outDir,
    };
  },
});
