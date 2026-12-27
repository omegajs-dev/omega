const BaseTest = require('./base-test');
const powertools = require('node-powertools');
const { envSchemaEntry } = require('@omega.js/config');

class FirebaseAuthTest extends BaseTest {
  getName() {
    return 'firebase CLI is authenticated';
  }

  getWarning() {
    return [
      'You are not logged in to Firebase.',
      `Run: ${envSchemaEntry('FIREBASE_SIGN_IN').signIn.run}`,
    ];
  }

  async run() {
    try {
      await powertools.execute('firebase projects:list', { log: false, config: { env: this.env } });
      return true;
    } catch (error) {
      return 'warn';
    }
  }
}

module.exports = FirebaseAuthTest;
