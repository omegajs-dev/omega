/**
 * The process of one function, as Google starts it: it boots the backend, serves one
 * sign-in, and writes down every file Node loaded for that.
 *
 *   node sign-in.js <functions folder> <answer file>
 */
const fs = require('node:fs');
const { Omega } = require('../../../dist/omega/index.js');
const { serveOnce, signInRequest } = require('../../lib/_handler-cases.js');

const [, , functionsFolder, answerFile] = process.argv;

async function main() {
  const omega = new Omega();
  omega.initialize({ cwd: functionsFolder });
  const answer = await serveOnce(omega.functions.omega_authBeforeSignIn, signInRequest({ uid: 'late-loads', email: 'late-loads@example.com' }));

  fs.writeFileSync(answerFile, JSON.stringify({ ...answer, loaded: Object.keys(require.cache).map((file) => file.split('\\').join('/')) }));
}

main().then(() => process.exit(0));
