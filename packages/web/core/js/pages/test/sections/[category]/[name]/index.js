// Section gallery entry page (/test/sections/<id>). ONE job: autosize the embedded
// variant frames, through the shared helper the component gallery uses too.
// The key mirrors the component gallery's: both spell an entry
// `<index>/<category>/<name>`, and one wildcard entry serves the whole family.
// The page needs no JS to be usable: every variant renders stacked, the rail's links
// are plain anchor jumps, and the inline min-height lets an unmeasured frame scroll.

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
