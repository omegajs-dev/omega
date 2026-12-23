/**
 * The door in front of Eleventy's watch: `omega dev` hands it whole batches of saves,
 * one build at a time. Eleventy reads its setup again only when the LAST file of a batch
 * asks for it, and a build that reads it forgets that a build is running.
 */
const { setImmediate } = require('node:timers/promises');
const { toPosix } = require('../../link-resolver.js');

// Every event Eleventy's watch listens to, so a file's own events keep their order
const SAVE_EVENTS = ['add', 'change', 'unlink'];

/**
 * Start Eleventy's watch behind the door: a save that comes in while a build runs is
 * held, and Eleventy hears of it once that build has ended.
 * @param {object} elev - The Eleventy instance, after its `init()`.
 * @returns {Promise<void>} Once the watch is listening.
 */
async function watchInBatches(elev) {
  await elev.watch();

  const { watcher } = elev;
  let held = [];
  let building = false;

  const readsSetup = ({ file }) => elev.shouldTriggerConfigReset([toPosix(file)]);

  const buildHeld = async () => {
    building = true;
    while (held.length) {
      // One turn of the event loop gathers the saves reported together
      await setImmediate();
      const batch = held;
      held = [];

      // The files that ask for the setup go last, where Eleventy looks
      const setup = batch.filter(readsSetup);
      const ordered = [...batch.filter((save) => !setup.includes(save)), ...setup];

      // Of the promises Eleventy answers (none for a delete), only the last one ends, with the build
      const builds = ordered.map(({ deliver, file }) => deliver(file)).filter(Boolean);
      await builds.at(-1);
    }
    building = false;
  };

  for (const event of SAVE_EVENTS) {
    const [deliver] = watcher.listeners(event);
    watcher.off(event, deliver);
    watcher.on(event, (file) => {
      held.push({ deliver, file });
      if (!building) buildHeld();
    });
  }
}

module.exports = { watchInBatches };
