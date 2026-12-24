const BaseTest = require('./base-test');
const path = require('path');
const jetpack = require('fs-jetpack');
const { omegaAllRulesRegex } = require('./helpers.js');
const { REALTIME_RULES_FILE, NO_BLOCK } = require('../../utils/realtime-rules');

/**
 * The brand's database.rules.json holds omega's block. The scaffold writes the file and keeps
 * the block current; one with no block stops the run untouched, since a deploy of it ships
 * none of omega's rules and only the brand can say where in its own file the block goes.
 */
class RealtimeRulesFileTest extends BaseTest {
  getName() {
    return 'realtime rules file has the OMEGA block';
  }

  async run() {
    const contents = jetpack.read(path.join(this.self.firebaseProjectPath, REALTIME_RULES_FILE)) || '';

    if (!contents.match(omegaAllRulesRegex)) {
      return new Error(NO_BLOCK);
    }

    return true;
  }
}

module.exports = RealtimeRulesFileTest;
