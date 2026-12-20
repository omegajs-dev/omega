/**
 * Assets service: the brand's derived visual collateral generated from its
 * logo sources: wordmark/combomark SVGs, color/black variants + PNG size
 * ladders, PSD template exports, macOS/Windows app icons and social profile
 * icons. A target's build derives its own brand image (devkit's brand-image).
 *
 * Sources are committed at `assets/logo/*.svg`; each, like a PSD template and the
 * font, resolves at the strongest level holding it, never copied. Derived files
 * land in `.omega/assets/`, mtime-diffed; `--reset-assets` clears them (lib/reset.js).
 * A brandmark no level holds is generated into the brand through MrLogo when a
 * credential resolves (lib/brandmark-api.js), else the service skips with guidance.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;
const { createServiceRunner } = require('../../lib/service-runner.js');
const { input } = require('@omega.js/devkit/prompt');
const { withSpinner } = require('@omega.js/devkit/flows');
const { resolveLogoAuth, generateBrandmark, MRLOGO_URL } = require('./lib/brandmark-api.js');
const { resolveResetKinds, resetAssetsCache } = require('./lib/reset.js');
const { canPrompt } = require('../../lib/run-gates.js');
const { MINT_ROOT, BRANDMARK_SOURCE, levelFile } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.assets,
  setup: async (context) => {
    const { brandRoot, companyRoot } = context;
    const { env } = context.options || {};
    const findBrandmark = () => levelFile(BRANDMARK_SOURCE, { brandRoot, companyRoot, env });
    let brandmark = findBrandmark();

    // The brandmark is the root of every derived asset, so when no level holds one the
    // brand gets its own from MrLogo, when a credential resolves: setting a credential IS
    // the consent to spend the API call. A dry run never generates.
    if (!brandmark) {
      if (!context.options?.dryRun) {
        try {
          const auth = await resolveLogoAuth({
            brandConfig: context.brandConfig,
            brandRoot: context.brandRoot,
            log: (line) => console.log(`    ${line}`),
            env,
          });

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
        return { skip: true, reason: `no ${BRANDMARK_SOURCE} in the brand repo or its company tree (add the brand's logo source, set MRLOGO_SERVICE_ACCOUNT / MRLOGO_API_KEY / LOGO_API_ID_TOKEN in the brand .env for AI generation, or make one at ${MRLOGO_URL})` };
      }
    }

    const outDir = join(context.brandRoot, MINT_ROOT);

    // The force refresh: clear the asked kinds before the operations
    // run, so the mtime gate below sees them missing and rebuilds them. Loud
    // by design, because this is the one thing the service destroys and an
    // operator who typed the flag by accident has to see what went.
    const resetKinds = resolveResetKinds(context.options?.resetAssets);
    if (resetKinds.length > 0) {
      const dryRun = context.options?.dryRun || false;
      const { removed } = resetAssetsCache({ outDir, kinds: resetKinds, dryRun });
      const what = `${chalk.bold(resetKinds.join(' + '))} ${chalk.dim(`(${removed.length} path${removed.length === 1 ? '' : 's'} under ${MINT_ROOT}/)`)}`;

      console.log(dryRun
        ? `    ${chalk.yellow('[DRY RUN]')} Would reset ${what}`
        : `    ${chalk.yellow('↺')} Reset ${what}; regenerating below`);
    }

    return {
      brandmarkPath: brandmark.path,
      outDir,
    };
  },
});
