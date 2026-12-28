// watchTask: the one gulp task that runs a build task again when its files change. Each of
// the pipeline's tasks is a series of its own first run and this.

// Libraries
const { lastRun, series } = require('gulp');
const { watchFiles } = require('@omega.js/devkit/watch');
const build = require('../build.js');

/**
 * A gulp task that starts a watch and ends. In build mode it only says that it skips.
 * @param {string} name - The task's name in the log.
 * @param {string|string[]} paths - The files to watch, as devkit's `watchFiles` takes them. One saved
 *   since the task's own last run began counts as changed.
 * @param {function} task - `(complete, changes)`, a gulp task, run once at a time; `changes` is `[{ file, event }]`.
 * @returns {function} The gulp task.
 */
function watchTask(name, paths, task) {
  const logger = build.logger(`${name}:watcher`);

  function watcher(complete) {
    // Quit if in build mode
    if (build.isBuildMode()) {
      logger.log('Skipping watcher in build mode');
      return complete();
    }

    logger.log('Watching for changes...');

    watchFiles({
      paths,
      since: lastRun(task),
      onChange: (changes) => new Promise((resolve) => {
        changes.forEach(({ file }) => logger.log(`File changed (${file})`));

        // Through gulp, which waits for a stream, a promise or `complete` alike and says a
        // failed run's error itself. The next save runs the task again.
        const run = (done) => task(done, changes);
        run.displayName = task.name;
        series(run)(() => resolve());
      }),
    });

    return complete();
  }
  watcher.displayName = `${name}Watcher`;

  return watcher;
}

module.exports = { watchTask };
