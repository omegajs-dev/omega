/**
 * The setup tests' door to line-based file merging: a re-export plus the marker
 * aliases `gitignore.js` imports. The logic lives in
 * @omega.js/devkit/merge-line-files, reached through `src/utils/merge-line-files.js`
 * so vendoring rewrites one path. Never a second implementation here.
 */

const {
  mergeLineBasedFiles,
  hasSectionMarkers,
  DEFAULT_MARKER,
  CUSTOM_MARKER,
} = require('../../../../utils/merge-line-files.js');

module.exports = {
  mergeLineBasedFiles,
  hasSectionMarkers,
  // Names the setup tests import (aliases of the canonical markers).
  DEFAULT_SECTION_MARKER: DEFAULT_MARKER,
  CUSTOM_SECTION_MARKER: CUSTOM_MARKER,
};
