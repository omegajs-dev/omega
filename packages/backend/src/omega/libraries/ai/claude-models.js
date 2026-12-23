/**
 * The ONE list of the Claude models omega knows, for both Claude providers (`anthropic`
 * and `claude-code`): what each costs, and what a request to it may carry.
 */

const DEFAULT_MODEL = 'claude-opus-5-6';

// USD per 1M tokens. `temperature`: the model takes the setting, where every other one
// refuses it with an error. `thinking`: it thinks before it answers when the request says
// nothing about it, and that thinking counts toward `max_tokens`.
const MODEL_TABLE = {
  'claude-opus-5-6':   { input: 4.00, output: 20.00, features: { temperature: false, thinking: true } },
  'claude-opus-5-5':   { input: 4.00, output: 20.00, features: { temperature: false, thinking: true } },
  'claude-opus-5':     { input: 5.00, output: 25.00, features: { temperature: false, thinking: true } },
  'claude-opus-4-8':   { input: 5.00, output: 25.00, features: { temperature: false, thinking: false } },
  'claude-opus-4-7':   { input: 5.00, output: 25.00, features: { temperature: false, thinking: false } },
  'claude-opus-4-6':   { input: 5.00, output: 25.00, features: { temperature: true,  thinking: false } },
  'claude-sonnet-5-6': { input: 2.00, output: 10.00, features: { temperature: false, thinking: true } },
  'claude-sonnet-5-5': { input: 2.00, output: 10.00, features: { temperature: false, thinking: true } },
  'claude-sonnet-5':   { input: 2.00, output: 10.00, features: { temperature: false, thinking: true } },
  'claude-sonnet-4-6': { input: 3.00, output: 15.00, features: { temperature: true,  thinking: false } },
  'claude-haiku-5-5':  { input: 0.10, output: 0.50,  features: { temperature: false, thinking: true } },
  'claude-haiku-4-5':  { input: 1.00, output: 5.00,  features: { temperature: true,  thinking: false } },
  'claude-fable-5-2':  { input: 8.00, output: 40.00, features: { temperature: false, thinking: true } },
  'claude-fable-5-1':  { input: 10.00, output: 50.00, features: { temperature: false, thinking: true } },
  'claude-fable-5':    { input: 10.00, output: 50.00, features: { temperature: false, thinking: true } },
};

// A model the table lacks is taken for a newer one: those refuse a temperature and think
const UNLISTED_FEATURES = { temperature: false, thinking: true };

/**
 * The model a request asks for, with its table entry. One the table lacks is asked for as
 * written and priced as the default, with one warning.
 *
 * @param {object} options - The request options: `model` (none is the default) and `temperature`.
 * @param {object} [ctx] - Carries the logger the warning goes to.
 * @returns {{ name: string, input: number, output: number, features: { temperature: boolean, thinking: boolean } }}
 */
function resolveModel({ model, temperature }, ctx) {
  const name = model || DEFAULT_MODEL;
  const known = MODEL_TABLE[name];

  if (known) {
    return { name, ...known };
  }

  const dropped = temperature === undefined ? '' : `, and the temperature it was given (${temperature}) is not sent`;

  ctx?.warn?.(`Claude model "${name}" is not in omega's list: its cost is reported as ${DEFAULT_MODEL}'s${dropped}`);

  return { name, ...MODEL_TABLE[DEFAULT_MODEL], features: UNLISTED_FEATURES };
}

module.exports = { DEFAULT_MODEL, MODEL_TABLE, resolveModel };
