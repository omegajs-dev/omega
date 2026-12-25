// Audit: fail-fast checks before electron-builder runs (its error messages are
// useless), on what the config check cannot know: the files a build needs, an
// address for the releases repo, and the warnings. `build.getConfig()` has
// already refused a config the schema check finds fault with.
//
// Every problem is collected into ONE thrown Error with a numbered list, so the
// consumer fixes them all in one pass instead of fix-rebuild-fix.

const path    = require('path');
const jetpack = require('fs-jetpack');
const build = require('../../build.js');
const { shownPath } = require('@omega.js/devkit/typed-path');
const { formatErrors, releasesRepo, releasesOn, repoMissing, hasOmegaConfig, loadConfig } = require('@omega.js/config');

const logger = build.logger('audit');

module.exports = function audit(done) {
  const cwd      = process.cwd();
  const config   = build.getConfig();
  const errors   = [];
  const warnings = [];

  function fileMustExist(rel, label) {
    if (!rel) return;
    const abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel);
    if (!jetpack.exists(abs)) errors.push(`${label} not found at ${shownPath(rel)}`);
  }

  // 1. The load's WARNINGS, which `build.getConfig()` hands nobody. They come off
  // the same LOAD, which judges what the brand AUTHORED before the build
  // attaches its own facts.
  const { warnings: configWarnings } = hasOmegaConfig(cwd)
    ? loadConfig(cwd, 'desktop', { environment: build.getEnvironment() })
    : { warnings: [] };
  warnings.push(...configWarnings);

  // 2. File existence for paths the build references (not in schema because these are
  // tied to the build pipeline, not the config shape).
  fileMustExist('src/main.js',    'src/main.js');
  fileMustExist('src/preload.js', 'src/preload.js');
  if (build.isPublishMode() || build.isBuildMode()) {
    // Icon must exist when packaging — dev runs fine with the default Electron icon.
    fileMustExist(config.brand.images?.icon, 'config.brand.images.icon');
  }
  // Publishing needs an ADDRESS for the releases repo, and no repo name is ever
  // typed: @omega.js/config's releasesRepo derives `<brand.id>-releases` under
  // the brand's owner, so only a missing owner (or brand.id) leaves it unaddressable.
  if (build.isPublishMode() && releasesOn(config) && !releasesRepo(config)) {
    errors.push(`the releases repo is unaddressable. ${repoMissing('releases')}`);
  }

  // 3. Soft warnings — not fatal but worth surfacing.
  if (config.brand.id === 'myapp' || config.brand.name === 'MyApp') {
    warnings.push('config still uses the scaffold defaults ("myapp" / "MyApp") — set brand.id and brand.name before publishing.');
  }

  // MAS distribution — currently STUBBED. Surface a warning if a consumer tries to
  // turn it on so they know it's not yet wired up.
  if (config.platforms?.mac?.mas?.enabled === true) {
    warnings.push('platforms.mac.mas.enabled is true but Mac App Store distribution is not yet implemented in @omega.js/desktop (the config keys are reserved for a future release). The standard mac DMG/zip targets will still build normally — the MAS variant is silently skipped.');
  }

  // Report.
  for (const w of warnings) {
    logger.warn(w);
  }

  if (errors.length > 0) {
    return done(new Error(`audit failed — fix the following before continuing:\n${formatErrors(errors)}`));
  }

  logger.log(`audit ok (${warnings.length} warning${warnings.length === 1 ? '' : 's'})`);
  done();
};
