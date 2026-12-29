/**
 * Disperse service: what a walk hands on once every step that makes a value has run.
 * Today that is one thing, the keys GitHub's runners deploy with (write/secrets.js), so a
 * key a later service asks for or makes goes out in the same walk.
 *
 * Never copy signing material here: the signing tree is READ IN PLACE, and a
 * build could silently sign with a stale copy (docs/manager/disperse.md).
 */
const { repoBlock, sourceRepo } = require('@omega.js/config');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { ghGate } = require('../../lib/gh-gate.js');
const { createGitHub } = require('../repo/lib/github.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  setup: (context) => {
    const source = repoBlock(context.brandConfig) && sourceRepo(context.brandConfig);
    if (!source) {
      return { skip: true, reason: 'no repo.owner configured, so no GitHub repo to send the keys to' };
    }

    // Tests inject a fake client via context.githubApi; the real one needs gh
    // installed and signed in, as the repo service does
    let github = context.githubApi;
    if (!github) {
      const skip = ghGate(context);
      if (skip) return skip;
      github = createGitHub({ env: context.options?.env });
    }

    return { githubApi: github, sourceRepoInfo: source };
  },
});
