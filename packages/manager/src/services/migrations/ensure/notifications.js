/**
 * Notifications collection migration: converges push-subscription docs to the
 * canonical @omega.js/backend + @omega.js/client shape, then validates each
 * against the schema below. Every fix is named at its function.
 */
const { isDeepStrictEqual } = require('node:util');
const { runMigration, FieldValue } = require('../lib/migration-runner.js');
const { createMetadataFix } = require('../lib/ensure-metadata.js');
const { validateDocument } = require('../lib/schema-validator.js');
const { createSanitizeFix } = require('../lib/sanitize-strings.js');
const { createAttributionFoldFix } = require('../lib/attribution-touch.js');

/**
 * Default context structure from @omega.js/client's getContext()
 */
const DEFAULT_CONTEXT = {
  client: {
    language: null,
    mobile: null,
    device: null,
    platform: null,
    browser: null,
    vendor: null,
    runtime: null,
    userAgent: null,
    url: null,
  },
};

/**
 * Notifications collection schema
 * Based on @omega.js/client's notifications _saveSubscription()
 */
const schema = {
  token: { type: 'string', required: true },
  owner: { type: 'string', required: true, nullable: true },
  tags: { type: 'array', required: true, itemType: 'string' },
  attribution: { type: 'object', required: true },
  metadata: {
    type: 'object',
    required: true,
    properties: {
      created: {
        type: 'object',
        required: true,
        properties: {
          timestamp: { type: 'string', required: true },
          timestampUNIX: { type: 'number', required: true },
        },
      },
      updated: {
        type: 'object',
        required: true,
        properties: {
          timestamp: { type: 'string', required: true },
          timestampUNIX: { type: 'number', required: true },
        },
      },
    },
  },
  context: {
    type: 'object',
    required: true,
    properties: {
      client: {
        type: 'object',
        required: true,
        properties: {
          language: { type: 'string', required: true, nullable: true },
          mobile: { type: 'boolean', required: true, nullable: true },
          device: { type: 'string', required: true, nullable: true },
          platform: { type: 'string', required: true, nullable: true },
          browser: { type: 'string', required: true, nullable: true },
          vendor: { type: 'string', required: true, nullable: true },
          runtime: { type: 'string', required: true, nullable: true },
          userAgent: { type: 'string', required: true, nullable: true },
          url: { type: 'string', required: true, nullable: true },
        },
      },
    },
  },
};

/**
 * Notifications collection migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results
 */
module.exports = async function ensureNotifications(context) {
  return runMigration(context, {
    collection: 'notifications',

    fixes: [
      // Fix: uid → owner (rename + delete uid)
      (data) => {
        if (data.uid === undefined) {
          return null;
        }
        const updates = { uid: FieldValue.delete() };
        if (data.owner === undefined) {
          updates.owner = data.uid;
        }
        return updates;
      },

      // Fix: owner.uid (object) → owner (string)
      (data) => {
        if (typeof data.owner !== 'object' || data.owner?.uid === undefined) {
          return null;
        }
        return { owner: data.owner.uid };
      },

      // Fix: Move created/updated → metadata.created/metadata.updated
      // Falls back to the document's server createTime/updateTime if missing
      createMetadataFix({
        legacyCreatedFields: ['created'],
        legacyUpdatedFields: ['updated'],
      }),

      // Fix: build full context structure with all fields
      (data) => {
        const existing = data.context || {};
        const existingClient = existing.client || {};

        // Merge existing values over defaults
        const mergedClient = { ...DEFAULT_CONTEXT.client, ...existingClient };

        // If old url field exists, use it as context.client.url
        if (data.url && !existingClient.url) {
          mergedClient.url = data.url;
        }

        const merged = { client: mergedClient };

        // Check if anything changed
        const isComplete = data.context
          && isDeepStrictEqual(data.context, merged)
          && !data.url;

        if (isComplete) {
          return null;
        }

        const updates = { context: merged };
        if (data.url) {
          updates.url = FieldValue.delete();
        }
        return updates;
      },

      // Fix: fold the legacy attribution.utm blob → attribution.first/last. A
      // subscription copies the client's stored attribution verbatim, so an old
      // doc carries the same blob users and payments do.
      createAttributionFoldFix(),

      // Fix: add empty attribution when missing
      (data) => {
        if (data.attribution !== undefined) {
          return null;
        }
        return { attribution: {} };
      },

      // Fix: trim whitespace on all string values
      createSanitizeFix(),
    ],

    // Validate against schema
    validate: (data) => {
      return validateDocument(data, schema);
    },
  });
};
