// Libraries
const build = require('../../build.js');
const logger = build.logger('fontawesome');
const { series } = require('gulp');
const { emitIcons } = require('@omega.js/devkit/icons');

// Emit the brand's Font Awesome set into dist/assets/icons, so the packaged
// extension carries its icons offline: docs/shared/icons.md. Once per build and
// no watcher, since the set only changes when the brand's supply does.
function fontawesome(complete) {
  const result = emitIcons({ outDir: 'dist' });

  // Log
  logger.log(`Emitted ${result.files} icons → ${result.dest}`);

  // Complete
  return complete();
}

// Default Task
module.exports = series(fontawesome);
