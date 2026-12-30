/**
 * The check of what a person says, ahead of every AI but the `test` provider: OpenAI's
 * moderation says of a text or a picture whether it is harmful. No AI gets a harmful one,
 * nor one that could not be checked.
 *
 * What is read, what a person gets and what is remembered:
 * docs/backend/ai-library.md § The check of a text.
 */
const crypto = require('crypto');
const fetch = require('wonderful-fetch');
const { tryParse } = require('../../context/parse.js');
const { hideKeyInError } = require('./hide-key.js');
const { normalizePrompt, stringifyContent } = require('./prompt.js');
const { loadAttachment } = require('./providers/openai-attachment.js');

const MODERATION_URL = 'https://api.openai.com/v1/moderations';
const MODERATION_MODEL = 'omni-moderation-latest';

// The milliseconds a check may take, its tries together
const CHECK_TIMEOUT = 10000;
const TRIES = 2;

// The most harmless texts and pictures one instance remembers
const HARMLESS_KEPT = 1000;

// A long text is checked in pieces, each beginning inside the one before it: OpenAI reads only
// the start of a long text and says nothing of the rest. Its limit seems to count tokens, of
// which a character of Chinese is about one
const PIECE_LENGTH = 3000;
const PIECE_OVERLAP = 200;

const NO_VERDICT = 'no verdict in the answer';

// Whose turn is not the person's. Any other word counts as theirs, a misspelt one and none too
const OTHER_ROLES = ['system', 'developer', 'assistant', 'tool'];

// What each instance has found harmless: a code of it, never the thing itself
const foundHarmless = new WeakMap();

/**
 * Every turn of the person's that holds a text or a picture, in order.
 * @param {object} options - What normalizeOptions() answers: a non-empty `messages` is the whole
 *   conversation, else it is `prompt`, `history` and `message`
 * @returns {Array<{ content: string|Array<object>, attachments: Array<object> }>}
 */
function personTurns({ messages, prompt, history, message }) {
  const turns = Array.isArray(messages) && messages.length > 0
    ? messages
    : [...normalizePrompt(prompt), ...(history?.messages || []), { ...message, role: 'user' }];

  return turns
    .filter(({ role }) => !OTHER_ROLES.includes(role))
    .map(({ content, attachments }) => ({ content, attachments: attachments || [] }))
    .filter((turn) => textOf(turn) || picturesOf(turn).length > 0);
}

/**
 * Whether any of the turns is harmful. Only what this instance has not found harmless yet is asked about.
 * @param {object} ctx - Whose log a failed check goes to
 * @param {Array<{ content: string|Array<object>, attachments?: Array<object> }>} turns - As personTurns() answers them
 * @param {object} [options]
 * @param {string} [options.key] - The OpenAI key a call goes out with (default: OPENAI_API_KEY)
 * @param {number} [options.timeout] - The call's own limit in milliseconds, which counts where it is shorter
 * @returns {Promise<boolean>}
 * @throws {Error} 503 when the check failed, its `cause` saying why. 500 when there is no key to ask with
 */
async function isHarmful(ctx, turns, { key, timeout } = {}) {
  const harmless = harmlessOf(ctx.omega);
  let open = itemsOf(turns).filter(({ mark }) => !harmless.has(mark));

  if (open.length === 0) {
    return false;
  }

  const request = { key: key || checkKey(ctx), timeout: Math.min(timeout || CHECK_TIMEOUT, CHECK_TIMEOUT) / TRIES };
  let reason;

  for (let tried = 0; tried < TRIES && open.length > 0; tried++) {
    const answers = await Promise.all(requestsOf(open).map((items) => ask(items, request, harmless)));

    if (answers.some((answer) => answer.isHarmful)) {
      return true;
    }

    open = answers.flatMap((answer) => answer.open);
    reason = answers.find((answer) => answer.reason)?.reason;
  }

  if (open.length === 0) {
    return false;
  }

  // The person's sentence alone, and never the old error, which holds OpenAI's own words
  throw ctx.report(new Error('Your request could not be checked for harmful content just now. Please try again in a moment.', {
    cause: new Error(`the check for harmful content failed: ${reason}`),
  }), { code: 503 });
}

/**
 * Let a call go on only when none of its turns is harmful.
 * @param {object} ctx - As isHarmful() takes it, and so are `turns` and `options`
 * @param {Array<object>} turns
 * @param {{ key?: string, timeout?: number }} [options]
 * @returns {Promise<void>}
 * @throws {Error} 451 with the sentence for the person when one is, and what isHarmful() throws
 */
async function checkTurns(ctx, turns, options) {
  if (await isHarmful(ctx, turns, options)) {
    throw ctx.report('Your request was blocked, because it looks harmful. Please change it and try again.', { code: 451 });
  }
}

function textOf({ content }) {
  return stringifyContent(content).trim();
}

/**
 * The pictures of a turn: its attachments, and the blocks a call to Claude holds in its content.
 * @returns {Array<{ url: string, isAddress: boolean }>} `isAddress` for one given by its address, not as data
 */
function picturesOf({ content, attachments = [] }) {
  const blocks = Array.isArray(content) ? content : [];

  return [
    ...attachments.filter((attachment) => attachment?.type === 'image').map(readPicture),
    ...blocks.filter((block) => block?.type === 'image' && block.source).map(({ source }) => ({
      url: source.url || `data:${source.media_type};base64,${source.data}`,
      isAddress: Boolean(source.url),
    })),
  ].filter(Boolean);
}

// One that cannot be read is passed over: the provider leaves it out too
function readPicture({ content, url }) {
  try {
    const loaded = loadAttachment('image', content || url, () => {});

    return loaded && { url: loaded.data, isAddress: loaded.contentType === 'url' };
  } catch {
    return null;
  }
}

/**
 * What there is to ask about: each text and each picture, `input` being what OpenAI is sent of it.
 * `mark` is what it is remembered by, and a picture's address has none: what stands there can change.
 */
function itemsOf(turns) {
  return turns.flatMap((turn) => {
    const text = textOf(turn);

    return [
      ...(text ? [{ isText: true, input: piecesOf(text), mark: markOf(`text:${text}`) }] : []),
      ...picturesOf(turn).map(({ url, isAddress }) => ({
        isText: false,
        input: [{ type: 'image_url', image_url: { url } }],
        mark: isAddress ? null : markOf(`picture:${url}`),
      })),
    ];
  });
}

// The kind stands in it, or a picture's data sent as a text first would let the picture pass
function markOf(thing) {
  return crypto.createHash('sha256').update(thing).digest('hex');
}

/** A text as OpenAI reads it to its end. A cut can halve an emoji, which stands whole in the piece beside. */
function piecesOf(text) {
  const step = PIECE_LENGTH - PIECE_OVERLAP;
  const count = Math.max(1, Math.ceil((text.length - PIECE_OVERLAP) / step));

  return Array.from({ length: count }, (_, i) => text.slice(i * step, i * step + PIECE_LENGTH).toWellFormed());
}

// One request for all the texts, and one for each picture, since OpenAI takes one picture in each
function requestsOf(items) {
  const texts = items.filter(({ isText }) => isText);
  const pictures = items.filter(({ isText }) => !isText);

  return [...(texts.length > 0 ? [texts] : []), ...pictures.map((picture) => [picture])];
}

/**
 * One request about some items. Each one found harmless is remembered at once.
 * @param {Array<object>} items - As itemsOf() answers them
 * @param {{ key: string, timeout: number }} request
 * @param {Set<string>} harmless - What the instance remembers
 * @returns {Promise<{ isHarmful: boolean, open: Array<object>, reason?: string }>} `open` holds the items with no
 *   verdict, and `reason` says why
 */
async function ask(items, { key, timeout }, harmless) {
  const input = items.flatMap((item) => item.input);
  let answer;

  try {
    answer = await fetch(MODERATION_URL, {
      method: 'post',
      response: 'text',
      timeout,
      headers: { Authorization: `Bearer ${key}` },
      body: { model: MODERATION_MODEL, input },
    });
  } catch (error) {
    return { isHarmful: false, open: items, reason: whyFailed(error, key) };
  }

  const verdicts = verdictsIn(answer);
  // Fewer verdicts than entries do not say which entry each is of
  const isWhole = verdicts.length >= input.length;
  const left = [...verdicts];
  const open = items.filter((item) => {
    const own = left.splice(0, item.input.length);

    if (!isWhole || own.some((verdict) => verdict?.flagged !== false)) {
      return true;
    }

    remember(harmless, item.mark);

    return false;
  });

  return {
    isHarmful: verdicts.some((verdict) => verdict?.flagged === true),
    open,
    ...(open.length > 0 && { reason: NO_VERDICT }),
  };
}

// { id, model, results: [{ flagged, categories, category_scores, category_applied_input_types }] }
function verdictsIn(answer) {
  const results = tryParse(answer)?.results;

  return Array.isArray(results) ? results : [];
}

/**
 * Why a check failed: the number and the code of OpenAI's error, the number of anybody else's, or
 * the connection's own words. Never OpenAI's sentence, which can quote the text or a part of the key.
 */
function whyFailed(error, key) {
  if (!error.status) {
    return hideKeyInError(error, key).message;
  }

  const { code, type } = tryParse(error.message)?.error || {};

  return `${error.status} ${code || type || ''}`.trim();
}

function checkKey(ctx) {
  try {
    return ctx.omega.env.require('OPENAI_API_KEY');
  } catch (error) {
    throw ctx.report(error);
  }
}

function harmlessOf(omega) {
  if (!foundHarmless.has(omega)) {
    foundHarmless.set(omega, new Set());
  }

  return foundHarmless.get(omega);
}

function remember(harmless, mark) {
  if (!mark) {
    return;
  }

  harmless.add(mark);

  // A set keeps the order its entries came in, so its first is the oldest
  if (harmless.size > HARMLESS_KEPT) {
    harmless.delete(harmless.values().next().value);
  }
}

module.exports = { personTurns, checkTurns, isHarmful, CHECK_TIMEOUT, HARMLESS_KEPT };
