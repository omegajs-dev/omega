/**
 * Metadata: the request service that stamps a document's `metadata` block.
 *
 * Every framework write stamps `metadata.updated` (ISO + UNIX, the same
 * whole second) and a `tag` through this one service; `created` is never touched,
 * so a re-stamp cannot rewrite a document's birth time. The tag is the
 * caller's when given, else a fresh uuid: it is the idempotency handle events
 * dedupe on. Reached as `ctx.metadata({ tag }, document)`.
 */
const uuidv4 = require('uuid').v4;
const { stamp } = require('@omega.js/client/modules/stamp.js');

/**
 * The document stamp, bound to one request context.
 */
class Metadata {
  /**
   * @param {object} ctx - the request Context (its log line names the stamp).
   */
  constructor(ctx) {
    this.ctx = ctx;
  }

  /**
   * Stamp a document and return its metadata block.
   * @param {object} [metadata] - { tag }: the tag to stamp, else a fresh uuid.
   * @param {object} [document] - the document the block is written onto (a fresh object when omitted).
   * @returns {object} the document's `metadata` block.
   */
  set(metadata = {}, document = {}) {
    document.metadata = document.metadata || {};

    document.metadata.updated = stamp();
    document.metadata.tag = metadata.tag || uuidv4();

    this.ctx.log(`Metadata: #${document.metadata.tag}`);

    return document.metadata;
  }
}

module.exports = Metadata;
