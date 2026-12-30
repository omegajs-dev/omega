const BaseCommand = require('./base-command');
const chalk = require('chalk').default;
const { resolveEnvChain } = require('@omega.js/config');
const { hideKey } = require('@omega.js/devkit/hide-key');
const { confirm } = require('@omega.js/devkit/prompt');
const { shownFile } = require('@omega.js/devkit/typed-path');
const { initFirebase } = require('./firebase-init');
const { resolveTarget } = require('../utils/target');
const BEMClient = require('../../mcp/client.js');

class AuthCommand extends BaseCommand {
  /**
   * Run the subcommand.
   * @returns {Promise<number|undefined>} The exit code 1 after an error
   */
  async execute() {
    const argv = this.main.argv;
    const args = argv._ || [];
    const subcommand = args[0]; // e.g., 'auth:get' or 'auth:set-claims'
    const action = subcommand.split(':').slice(1).join(':'); // handles 'auth:set-claims'

    // Initialize Firebase. Every subcommand — reads and writes alike — defaults
    // to the EMULATOR; --production is the deliberate opt-in to touch live
    // (src/cli/utils/target.js owns the rule).
    const { emulator: isEmulator, label: target } = resolveTarget(argv);
    let firebase;

    try {
      firebase = await initFirebase({
        firebaseProjectPath: this.firebaseProjectPath,
        emulator: isEmulator,
        env: this.env,
      });
    } catch (error) {
      return this.fail(`Firebase init failed: ${error.message}`);
    }

    const { admin, projectId, apiUrl } = firebase;
    this.log(chalk.gray(`  Target: ${projectId} (${target})\n`));

    // Dispatch to subcommand handler
    switch (action) {
      case 'get':
        return await this.get(admin, args, argv);
      case 'list':
        return await this.list(admin, args, argv);
      case 'delete':
        return await this.del(admin, args, argv, { isEmulator, target, apiUrl });
      case 'set-claims':
        return await this.setClaims(admin, args, argv, target);
      case 'token':
        return await this.token(admin, args, argv, isEmulator);
      default:
        return this.fail(`Unknown auth subcommand: ${action}`, 'Available: auth:get, auth:list, auth:delete, auth:set-claims, auth:token');
    }
  }

  /**
   * Mint a custom token for a user and print the one-click sign-in URL —
   * the QA "log in as anyone" surface. The auth pages already consume
   * ?authCustomToken= (+ optional returnUrl), so the printed URL signs
   * the browser in directly. Emulator by default; --production is explicit.
   * Usage: npx omega auth:token ada@example.com
   *        npx omega auth:token <uid> [--production] --url http://localhost:4000 --return /account
   */
  async token(admin, args, argv, isEmulator) {
    const identifier = args[1];

    if (!identifier) {
      return this.fail('Usage: npx omega auth:token <uid-or-email> [--production] [--url http://localhost:4000] [--return /account]');
    }

    try {
      const user = await this.resolveUser(admin, identifier);
      const token = await admin.auth().createCustomToken(user.uid);
      const base = String(argv.url || 'http://localhost:4000').replace(/\/+$/, '');
      const returnUrl = String(argv.return || '/dashboard/account');
      const signinUrl = `${base}/signin?authCustomToken=${encodeURIComponent(token)}&returnUrl=${encodeURIComponent(returnUrl)}`;

      this.log(chalk.bold(`\n  Custom token for ${user.email || user.uid}${isEmulator ? chalk.gray(' (emulator)') : chalk.red(' (PRODUCTION)')}`));
      this.log(`  ${chalk.gray('Sign-in URL:')}`);
      this.log(`  ${chalk.cyan(signinUrl)}\n`);
    } catch (error) {
      return this.fail(`Token mint failed: ${error.message}`);
    }
  }

  /**
   * Resolve a user identifier to a UserRecord.
   * Accepts UID or email address (auto-detected via @).
   */
  async resolveUser(admin, identifier) {
    if (!identifier) {
      return null;
    }

    // If it contains '@', treat as email
    if (identifier.includes('@')) {
      return await admin.auth().getUserByEmail(identifier);
    }

    return await admin.auth().getUser(identifier);
  }

  /**
   * Get a user by UID or email.
   * Usage: npx omega auth:get ada@example.com
   *        npx omega auth:get abc123uid
   */
  async get(admin, args, argv) {
    const identifier = args[1];

    if (!identifier) {
      return this.fail('Usage: npx omega auth:get <uid-or-email>');
    }

    try {
      const user = await this.resolveUser(admin, identifier);
      this.output(user.toJSON(), argv);
    } catch (error) {
      if (error.code === 'auth/user-not-found') {
        return this.fail(`User not found: ${identifier}`);
      }
      return this.fail(`Failed to get user: ${error.message}`);
    }
  }

  /**
   * List users.
   * Usage: npx omega auth:list [--limit 100] [--page-token TOKEN]
   */
  async list(admin, args, argv) {
    const limit = parseInt(argv.limit, 10) || 100;
    const pageToken = argv.pageToken || undefined;

    try {
      const result = await admin.auth().listUsers(limit, pageToken);

      const users = result.users.map(user => ({
        uid: user.uid,
        email: user.email || null,
        displayName: user.displayName || null,
        disabled: user.disabled,
        createdAt: user.metadata.creationTime,
        lastSignIn: user.metadata.lastSignInTime,
        customClaims: user.customClaims || {},
      }));

      this.log(chalk.gray(`  Found ${users.length} user(s)\n`));

      if (result.pageToken) {
        this.log(chalk.gray(`  Next page: --page-token ${result.pageToken}\n`));
      }

      this.output(users, argv);
    } catch (error) {
      return this.fail(`Failed to list users: ${error.message}`);
    }
  }

  /**
   * Delete a user through the backend, which alone knows whether the account may end and all that
   * goes with it. Emulator unless --production.
   * Usage: npx omega auth:delete ada@example.com [--production] [--yes] [--url http://localhost:5002]
   */
  async del(admin, args, argv, { isEmulator, target, apiUrl }) {
    const identifier = args[1];
    const address = argv.url || apiUrl;
    const adminKey = this.env.OMEGA_ADMIN_KEY;

    if (!identifier) {
      return this.fail('Usage: npx omega auth:delete <uid-or-email> [--production] [--yes] [--url http://localhost:5002]');
    }

    if (!adminKey) {
      // The brand's .env is where `omega manage` puts the key. A target with no brand has its own
      const { brand, local } = resolveEnvChain(this.firebaseProjectPath, { env: this.env });

      return this.fail(`There is no OMEGA_ADMIN_KEY in ${shownFile(brand || local, { env: this.env })}. The backend asks for it before it deletes an account.`);
    }

    if (!address) {
      return this.fail('Missing brand.url in config/omega.json5, so the live backend has no address. Set it, or name the backend with --url.');
    }

    // Resolve user first to show who we're deleting
    let user;
    try {
      user = await this.resolveUser(admin, identifier);
    } catch (error) {
      if (error.code === 'auth/user-not-found') {
        return this.fail(`User not found: ${identifier}`);
      }

      // The local sign-ins and the local backend are one stack: with no answer here, neither runs
      if (isEmulator && !argv.url && error.code === 'app/network-error') {
        return this.noBackend(address, error);
      }

      return this.fail(`Failed to resolve user: ${error.message}`);
    }

    this.log(chalk.gray(`  User: ${user.uid} (${user.email || 'no email'})`));

    if (!isEmulator) {
      const confirmed = await confirm({
        message: `Delete user "${user.uid}" (${user.email || 'no email'}) from PRODUCTION?`,
        default: false,
        required: true,
        env: this.env,
      });

      if (!confirmed) {
        this.log(chalk.gray('  Aborted.'));
        return;
      }
    }

    try {
      const client = new BEMClient({ baseUrl: address, adminKey });

      await client.call('DELETE', '/omega/user', { uid: user.uid });
      this.logSuccess(`User deleted from ${target}: ${user.uid}`);
    } catch (error) {
      // An answer has a status, and a refusal's message is the backend's own words
      return error.status
        ? this.fail(error.message)
        : this.noBackend(address, error);
    }
  }

  /**
   * Say that no backend answers, and below it why.
   * @param {string} address - Where it was asked
   * @param {Error} error - What the question ended in. fetch keeps its own reason in the `cause`
   * @returns {number} The exit code
   */
  noBackend(address, error) {
    // fetch quotes a header it cannot send, whose blanks it trims, and JSON.parse the start of an
    // answer that is none, which can be a part of the key
    const said = error.cause?.message || error.cause?.code || error.message;
    const [reason] = hideKey(said, this.env.OMEGA_ADMIN_KEY.trim()).split(': SyntaxError');

    return this.fail(`The backend at ${address} does not answer. Start it with "npx omega dev", or name another with --url.`, reason);
  }

  /**
   * Set custom claims on a user. Emulator unless --production.
   * Usage: npx omega auth:set-claims ada@example.com '{"admin": true}' [--production]
   */
  async setClaims(admin, args, argv, target) {
    const identifier = args[1];
    const jsonString = args[2];

    if (!identifier || !jsonString) {
      return this.fail('Usage: npx omega auth:set-claims <uid-or-email> \'<json>\' [--production]');
    }

    let claims;
    try {
      claims = JSON.parse(jsonString);
    } catch (error) {
      return this.fail(`Invalid JSON: ${error.message}`);
    }

    let user;
    try {
      user = await this.resolveUser(admin, identifier);
    } catch (error) {
      if (error.code === 'auth/user-not-found') {
        return this.fail(`User not found: ${identifier}`);
      }
      return this.fail(`Failed to resolve user: ${error.message}`);
    }

    try {
      await admin.auth().setCustomUserClaims(user.uid, claims);
      this.logSuccess(`Custom claims set for ${user.uid} on ${target}:`);
      this.output(claims, argv);
    } catch (error) {
      return this.fail(`Failed to set claims: ${error.message}`);
    }
  }
}

module.exports = AuthCommand;
