/**
 * Shared fixtures for the migrations suites: the service run on a case's own
 * project (emulator-projects.js), and the documents more than one suite stores:
 * a user and a notification already converged, and the legacy attribution with
 * the touch it folds into.
 */
const { join } = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');
const { stamp } = require('@omega.js/account/stamp');
const { mkTmp } = require('@omega.js/devkit/test');
const { SERVICE_ACCOUNT_REL } = require('@omega.js/devkit/service-account');

const { OPERATIONS } = require('../../src/config.js');
const { DEFAULT_USER } = require('../../src/services/migrations/lib/user-schema.js');
const service = require('../../src/services/migrations/index.js');

const CREATION_TIME = '2024-03-01T00:00:00.000Z';

const emailOf = (uid) => `${uid}@fixture-brand.test`;

function stageBrand() {
  return mkTmp('omega-migrations-');
}

function brandConfig(overrides = {}) {
  return {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    cloud: { shared: false },
    ...overrides,
  };
}

/** One run of the service; with a `project`, the brand holds that project's service account. */
async function runService(config, { root = stageBrand(), project, options = { migration: true } } = {}) {
  if (project) jetpack.write(join(root, SERVICE_ACCOUNT_REL), project.serviceAccount);

  return service.run({
    brandId: 'fixture-brand',
    brandRoot: root,
    brandConfig: config,
    operations: OPERATIONS.migrations,
    options,
    serviceData: {},
  });
}

/**
 * A project of the case's own, off the suite's emulators.
 *
 * @param {object} google - startProjects' answer
 * @param {Object<string, object>} docs - The documents it holds, a data per path
 * @param {string[]} [uids] - The accounts Firebase Auth knows, each created at CREATION_TIME
 * @returns {Promise<object>}
 */
async function projectWith(google, docs, uids = []) {
  const project = google.project();
  await project.seedAll(docs);
  for (const uid of uids) await project.addUser({ uid, email: emailOf(uid), password: 'fixture-password', createdAt: CREATION_TIME });
  return project;
}

/** A users document already converged to the @omega.js/account schema (auth creation time reconciled). */
function convergedUser(uid = 'uid-1') {
  const data = structuredClone(DEFAULT_USER);
  data.auth = { uid, email: emailOf(uid), temporary: false };
  data.affiliate.code = 'abc1234';
  data.api = { clientId: 'client-1', privateKey: 'f'.repeat(64) };
  data.metadata = { created: stamp(CREATION_TIME), updated: stamp('2024-04-01T00:00:00.000Z') };
  data.flags.signupProcessed = true;
  const grantedAt = (text) => ({ ...stamp(CREATION_TIME), source: 'signup', ip: null, text });
  data.consent = {
    legal: { status: 'granted', grantedAt: grantedAt('I agree to the terms.') },
    marketing: {
      status: 'granted',
      grantedAt: grantedAt('I agree to marketing.'),
      revokedAt: { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null },
    },
  };
  return data;
}

/** A notifications document already in the canonical shape. */
function convergedNotification() {
  return {
    token: 'tok-1',
    owner: 'uid-1',
    tags: ['news'],
    attribution: {},
    metadata: { created: stamp('2023-05-01T00:00:00.000Z'), updated: stamp('2023-06-01T00:00:00.000Z') },
    context: {
      client: {
        language: 'en', mobile: false, device: null, platform: 'MacIntel', browser: null,
        vendor: null, runtime: null, userAgent: 'UA', url: 'https://fixture-brand.test/',
      },
    },
  };
}

/** The legacy attribution: one `utm` blob, last-tagged-wins, no first/last touch. */
function legacyAttribution() {
  return {
    affiliate: {
      code: 'AFF1234',
      timestamp: '2024-02-01T00:00:00.000Z',
      url: 'https://fixture-brand.test/?aff=AFF1234',
      page: '/',
    },
    utm: {
      tags: { utm_source: 'newsletter', utm_medium: 'email' },
      timestamp: '2024-02-02T00:00:00.000Z',
      url: 'https://fixture-brand.test/pricing?utm_source=newsletter',
      page: '/pricing',
    },
  };
}

/** The touch that blob folds into: no clickIds/referrer husks, they were never captured. */
function foldedTouch() {
  return {
    tags: { utm_source: 'newsletter', utm_medium: 'email' },
    referrer: null,
    url: 'https://fixture-brand.test/pricing?utm_source=newsletter',
    page: '/pricing',
    timestamp: '2024-02-02T00:00:00.000Z',
  };
}

/** What that attribution is once folded: the affiliate untouched, the blob gone. */
function foldedAttribution() {
  return { affiliate: legacyAttribution().affiliate, first: foldedTouch(), last: foldedTouch() };
}

/** The ids on the printed `--ids` line that repeats what was refused, undefined with no such line. */
const repeatedIds = (lines) => stripVTControlCharacters(lines.join('\n')).match(/--ids[= ]([\w,-]+)/)?.[1];

module.exports = {
  CREATION_TIME, emailOf, stageBrand, brandConfig, runService, projectWith, repeatedIds,
  convergedUser, convergedNotification, legacyAttribution, foldedTouch, foldedAttribution,
};
