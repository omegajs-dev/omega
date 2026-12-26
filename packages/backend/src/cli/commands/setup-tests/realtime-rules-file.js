const BaseTest = require('./base-test');
const path = require('path');
const jetpack = require('fs-jetpack');
const { REALTIME_RULES_FILE, realtimeRulesFault } = require('../../utils/realtime-rules');

/**
 * The brand's database.rules.json holds omega's block, and none of the block's names a second
 * time. The scaffold writes the file and keeps the block current; a file with either fault
 * stops the run untouched, since only the brand can say what to do with its own part.
 */
class RealtimeRulesFileTest extends BaseTest {
  getName() {
    return 'realtime rules file has the OMEGA block';
  }

  async run() {
    const contents = jetpack.read(path.join(this.self.firebaseProjectPath, REALTIME_RULES_FILE)) || '';
    const fault = realtimeRulesFault(contents);

    return fault ? new Error(fault) : true;
  }
}

module.exports = RealtimeRulesFileTest;
