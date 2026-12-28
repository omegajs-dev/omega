/**
 * The door in front of Eleventy's watch: `omega dev` hands it whole batches of saves,
 * one build at a time. Eleventy reads its setup again only when the LAST file of a batch
 * asks for it, and a build that reads it forgets that a build is running.
 */
const path = require('node:path');
const { watchFiles } = require('@omega.js/devkit/watch');
const { toPosix } = require('../../link-resolver.js');

// Every event Eleventy's watch listens to
const SAVE_EVENTS = ['add', 'change', 'unlink'];

// As long as Eleventy's own watch waits for a file to be written whole
const QUIET_MS = 150;

/**
 * Start Eleventy's watch behind the door: devkit's watcher takes the place of its own, and
 * Eleventy hears of a save once the build that runs has ended.
 * @param {object} elev - The Eleventy instance, after its `init()`.
 * @param {object} [options]
 * @param {number} [options.since] - When Eleventy began to read, in ms: a file saved from then on is built again.
 * @returns {Promise<void>} Once the watch is listening.
 */
async function watchInBatches(elev, { since } = {}) {
  await elev.watch();

  const { watcher } = elev;
  const deliver = Object.fromEntries(SAVE_EVENTS.map((event) => [event, watcher.listeners(event)[0]]));
  await watcher.close();

  // Eleventy knows a file by the path it was given its folder by: absolute for the input
  // folder, relative for a folder of the target that asks for the setup.
  const known = ({ file, event }) => {
    const forms = [toPosix(file), `./${toPosix(path.relative(process.cwd(), file))}`];
    const setup = forms.find((form) => elev.shouldTriggerConfigReset([form]));
    return { event, setup, name: setup || forms[0] };
  };

  const watching = watchFiles({
    paths: await elev.getWatchedFiles(),
    ignore: elev.eleventyFiles.getGlobWatcherIgnores(),
    since,
    quietMs: QUIET_MS,
    onChange: async (changes) => {
      const saves = changes.map(known);
      // The files that ask for the setup go last, where Eleventy looks
      const ordered = [...saves.filter(({ setup }) => !setup), ...saves.filter(({ setup }) => setup)];

      // Of the promises Eleventy answers (none for a delete), only the last one ends, with the build
      const builds = ordered.map(({ event, name }) => deliver[event](name)).filter(Boolean);
      await builds.at(-1);
    },
  });

  // After an error it cannot go on from, Eleventy closes its watch inside the build that hit it, so
  // its close never waits for that build. Closed once, and left to say the build's own error, if any.
  let closing;
  elev.watcher = { ...watching, close: async () => { closing ??= watching.close(); } };
}

module.exports = { watchInBatches };
