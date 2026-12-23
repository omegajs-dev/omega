/**
 * The ONE reader of a tool call's arguments, for every AI provider.
 *
 * Arguments are only ever one JSON object: text around it means the call is broken,
 * and a tool must never run on the part that was left. So this is not
 * `parseJsonReply`, which reads a written answer and cuts the words around it away.
 */
const JSON5 = require('json5');
const { isPlainObject } = require('@omega.js/config/merge');

/**
 * Read a tool call's arguments into an object.
 *
 * @param {object|string} [args] - The arguments, parsed or as JSON text. Nothing, or blank text, is `{}`.
 * @param {string} provider - The provider the error names: `openai`, `anthropic`, `claude-code` or `test`.
 * @param {string} tool - The tool's name, for the error.
 * @returns {object} The arguments.
 * @throws {Error} When they are not one readable object. It quotes none of them: they can hold a customer's details.
 */
function parseToolArguments(args, provider, tool) {
  const isText = typeof args === 'string';

  if (args === undefined || args === null || (isText && !args.trim())) {
    return {};
  }

  let parsed = args;

  if (isText) {
    try {
      parsed = JSON5.parse(args);
    } catch (e) {
      throw unreadableArguments(provider, tool, e.message);
    }
  }

  if (!isPlainObject(parsed)) {
    throw unreadableArguments(provider, tool, 'they are not an object');
  }

  return parsed;
}

// The error of arguments nobody can read, for a caller that finds it out before the call itself
function unreadableArguments(provider, tool, reason) {
  return new Error(`${provider}: the arguments of the tool "${tool}" cannot be read: ${reason}`);
}

module.exports = { parseToolArguments, unreadableArguments };
