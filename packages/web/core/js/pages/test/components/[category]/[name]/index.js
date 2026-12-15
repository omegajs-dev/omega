// Component gallery entry page (/test/components/<id>), one wildcard entry for
// the whole generated family. ONE job: autosize the embedded variant frames,
// through the helper the section gallery's entry pages use. The page needs no JS
// to be usable: the variants render stacked and the links are anchor jumps.

// Libraries
import omega from '@omega.js/web/runtime';
import autosizeShowcaseFrames from '__main_assets__/js/libs/showcase-frames.js';

// Module
export default () => {
  return new Promise(async function (resolve) {
    // Initialize when DOM is ready
    await omega.dom.ready();

    autosizeShowcaseFrames();

    // Resolve after initialization
    return resolve();
  });
};
