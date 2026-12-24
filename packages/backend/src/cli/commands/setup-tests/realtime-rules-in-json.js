const BaseTest = require('./base-test');
const { writeJson } = require('@omega.js/devkit/write-json');
const _ = require('lodash');
const { REALTIME_RULES_FILE } = require('../../utils/realtime-rules');

class RealtimeRulesInJsonTest extends BaseTest {
  getName() {
    return 'realtime rules in JSON';
  }

  async run() {
    return this.self.firebaseJSON?.database?.rules === REALTIME_RULES_FILE;
  }

  async fix() {
    _.set(this.self.firebaseJSON, 'database.rules', REALTIME_RULES_FILE);
    writeJson(`${this.self.firebaseProjectPath}/firebase.json`, this.self.firebaseJSON);
  }
}

module.exports = RealtimeRulesInJsonTest;
