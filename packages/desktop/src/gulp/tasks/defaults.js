// The local scaffold on the gulp lane: `npm start` is gulp and nothing else, so
// the `build` series has to heal the consumer tree itself. The non-gulp verbs
// (`omega test`, `omega deploy`) call ensureTarget themselves.
const build = require('../../build.js');
const logger = build.logger('defaults');
const { ensureTarget } = require('../../commands/lib/ensure-target.js');

module.exports = async function defaults() {
  await ensureTarget({
    projectDir: build.getRootPath('project'),
    log: (line) => logger.log(line),
    warn: (line) => logger.warn(line),
  });
};
