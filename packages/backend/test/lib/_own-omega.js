/**
 * A REAL instance and a REAL Context of a case's own. `ownOmega` is the bundled
 * fixture booted fresh (_boot-omega.js) with the parts the case names laid on it,
 * and `ownContext` a Context that keeps every line it writes. Nothing is faked: a
 * part that reaches a cloud is replaced on them by the suite, that one part alone.
 * `_`-prefixed: a helper, never a suite.
 */
const path = require('node:path');
const { ownEnv, mkTmp } = require('@omega.js/backend/test');
const { buildUser } = require('./_route-harness.js');
const Context = require('../../dist/omega/context.js');

/**
 * Boot an instance for one case.
 * @param {object} [options]
 * @param {object} [options.config] - Top-level config keys, each replacing the fixture's whole
 * @param {object} [options.admin] - The firebase-admin it reads and writes through (_own-firestore.js)
 * @param {string} [options.cwd] - The functions directory its handlers load from
 * @param {Object<string, string|undefined>} [options.env] - Vars set on its own env; `undefined` removes one
 * @param {object} [options.instance] - The instance to boot (a new one by default)
 * @returns {object} The instance
 */
function ownOmega({ config = {}, admin, cwd, env, instance } = {}) {
  // Loaded here alone: it puts the process on a scratch home, and a suite that only takes
  // ownContext on the run's instance keeps the real one, where a sub-brand finds its parent
  const { bootOmega } = require('./_boot-omega.js');
  const omega = bootOmega(instance, { env: ownEnv(env) });

  Object.assign(omega.config, config);
  if (admin) omega.firebase.admin = admin;
  if (cwd) omega.cwd = cwd;

  return omega;
}

/** One argument of a line as the log shows it, an object whole, so nothing inside it hides. */
function render(arg) {
  if (arg instanceof Error) return arg.stack;

  return typeof arg === 'string' ? arg : JSON.stringify(arg);
}

/**
 * A Context on `omega`, recorded on the way to the console: every line still goes out.
 * @param {object} omega - The instance
 * @param {{req?: object, res?: object}} [exchange] - The HTTP exchange, for a route
 * @param {object} [options] - The Context's own options, and `user`, the signed-in caller's document
 * @returns {{ ctx: object, calls: Array<{level: string, args: Array, line: string}>, logs: string[] }}
 *   `calls` is every line in order, the debug ones too; `logs` the text of those a normal run prints
 */
function ownContext(omega, exchange, { user, ...options } = {}) {
  const ctx = new Context(omega, exchange, options);
  const calls = [];
  const logs = [];
  const write = ctx._log;

  // Where authenticate() lands the caller
  if (user) ctx._services.user = buildUser(user);

  ctx._log = (level, ...args) => {
    const line = args.map(render).join(' ');

    calls.push({ level, args, line });
    if (level !== 'debug') logs.push(line);

    return write.call(ctx, level, ...args);
  };

  return { ctx, calls, logs };
}

/**
 * An instance and a Context for a handler that mails: each email it hands over is
 * kept on its way to the real mailer, which builds and renders it, then stops at the
 * capture a testing run has for SendGrid, in a folder of the case's own. Never on the
 * extended lane, which delivers.
 * @param {object} [options] - ownOmega's `config` and `admin`, and ownContext's `exchange` and `user`, for a route
 * @returns {object} `omega` and ownContext's three, `sent`, what each send was given, `statuses()`,
 *   how each ended, and `mails()`, each as the mailer built it for SendGrid
 */
function ownMailer({ config, admin, exchange, user } = {}) {
  const omega = ownOmega({ config, admin, cwd: path.join(mkTmp('omega-mail-'), 'dist'), env: { TEST_EXTENDED_MODE: undefined } });
  const context = ownContext(omega, exchange, { user });
  const { email } = context.ctx;
  const send = email.send.bind(email);
  const sent = [];
  const answers = [];

  email.send = (settings) => {
    sent.push(settings);
    answers.push(send(settings));

    return answers.at(-1);
  };

  return {
    omega,
    ...context,
    sent,
    statuses: async () => (await Promise.all(answers)).map(({ status }) => status),
    mails: async () => (await Promise.all(answers)).map(({ options }) => options),
  };
}

module.exports = { ownOmega, ownContext, ownMailer, render };
