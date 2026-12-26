/**
 * Test: what the sign-in function's process loads before it answers.
 *
 * Google waits seven seconds for it, its cold start included, so what it never uses must not
 * load: the drawing of mails, the mail and the AI library, the schema checker, Firestore and
 * the request pipeline. The function runs in a process of its own, as on Google's side, since
 * a suite's process has loaded all of them.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, mkTmp, ownEnv, runOk, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { bootOmega, FIXTURE_DIR } = require('../lib/_boot-omega.js');

const CHILD = path.join(__dirname, '..', 'fixtures', 'late-loads', 'sign-in.js');

// The env Google gives the function, on a project that is nobody's, and the emulator's own
// switch for a token that nobody signed.
const FUNCTION_ENV = {
  K_SERVICE: 'omega-authbeforesignin',
  FUNCTION_TARGET: 'omega_authBeforeSignIn',
  GCLOUD_PROJECT: 'demo-late-loads',
  FIREBASE_CONFIG: JSON.stringify({ projectId: 'demo-late-loads' }),
  FUNCTIONS_EMULATOR: undefined,
  GOOGLE_APPLICATION_CREDENTIALS: undefined,
  OMEGA_ENVIRONMENT: 'testing',
  FIREBASE_DEBUG_MODE: 'true',
  FIREBASE_DEBUG_FEATURES: JSON.stringify({ skipTokenVerification: true }),
};

// What must not be there, by what it is.
const LATE = {
  'the drawing of mails': /\/node_modules\/(mjml|juice|cheerio)[^/]*\//,
  'the mail library': /\/omega\/libraries\/email\//,
  'the AI library': /\/omega\/libraries\/ai\//,
  'the schema checker': /\/node_modules\/zod\//,
  Firestore: /\/node_modules\/@google-cloud\/firestore\//,
  'the request pipeline': /\/omega\/pipeline\.js$/,
};

describe('the sign-in function of a brand with no hook, in its own process', () => {
  let answer;

  before(() => {
    const env = ownEnv(FUNCTION_ENV);
    // A boot in this process first: it writes each required key the env lacks into it
    bootOmega(undefined, { env });
    const answerFile = path.join(mkTmp('omega-late-loads-'), 'answer.json');

    runOk(process.execPath, [CHILD, FIXTURE_DIR, answerFile], { env, timeout: SPAWN_TIMEOUT });
    answer = JSON.parse(fs.readFileSync(answerFile, 'utf8'));
  });

  test('lets the person in', () => {
    assert.strictEqual(answer.status, 200, answer.text);
    assert.ok(answer.loaded.some((file) => file.endsWith('/events/auth/before-signin.js')), 'the function itself ran');
  });

  for (const [what, file] of Object.entries(LATE)) {
    test(`has not loaded ${what}`, () => {
      assert.deepStrictEqual(answer.loaded.filter((loaded) => file.test(loaded)).slice(0, 3), []);
    });
  }
});
