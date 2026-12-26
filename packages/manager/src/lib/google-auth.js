/**
 * Google OAuth2 client: token storage, refresh, and the one-time browser consent
 * on a localhost callback server.
 *
 * ONE Google identity for the whole manager: every service authorizes
 * GOOGLE_SCOPES, the union of everything the manager touches, against ONE token
 * store, so the operator consents ONCE. The store records the scopes it was
 * granted, and a cached token missing one re-consents instead of 403ing forever.
 *
 * The store is one gitignored file on the ONE cascade: the brand's own, else its
 * company's, and a new one goes to the company, so every brand of it is signed in.
 */
const { createServer } = require('node:http');
const { emitKeypressEvents } = require('node:readline');
const { dirname, join } = require('node:path');
const fs = require('node:fs');
const chalk = require('chalk').default;
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { levelTree } = require('@omega.js/config');
const { replaceJson } = require('@omega.js/devkit/write-json');
const { isInteractive, getPromptStreams, openOrPrint } = require('@omega.js/devkit/prompt');

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

// The manager's full Google surface. Firebase Management + Cloud Platform
// (IAM, Billing, Service Usage), userinfo.email (consent-screen supportEmail
// defaults to the AUTHORIZING user), Search Console + site
// verification, GA4 admin, AdSense (read-only).
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/firebase',
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/cloud-billing',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/webmasters',
  'https://www.googleapis.com/auth/siteverification',
  'https://www.googleapis.com/auth/analytics.edit',
  'https://www.googleapis.com/auth/adsense.readonly',
];

// A headless consent gate is a PENDING HUMAN STEP, not a failure: the
// throw carries this code so the walk classes it by code — never by sniffing
// the message — and steps the operation aside into the run summary's ⚑ list
// instead of failing a service (and, downstream, a whole `omega dev` boot).
const CONSENT_REQUIRED = 'OMEGA_CONSENT_REQUIRED';

// The code of a refresh Google itself refused, its message the reason: a refresh
// that got no answer from Google has no reason to print
const REFRESH_REFUSED = 'OMEGA_REFRESH_REFUSED';

// How long a printed consent url stays clickable (the loopback listener's life)
const AUTH_WINDOW_MS = 300000;

// How often the open flow reprints its url (see startAuthUrlReprint)
const AUTH_REPRINT_MS = 60000;

// Each run's consent sessions, by its env object, then by (client id, token
// store, scopes). A caller joins the session already open or already failed, or
// every service would open a browser flow of its own, each killing the last url.
// One that SUCCEEDS drops out, so a token gone bad can re-consent.
const authSessions = new WeakMap();

// The token store's folder at each level, and the file in it
const AUTH_DIR = join('.omega', 'auth');
const TOKENS_FILE = 'google-tokens.json';

/**
 * The ONE token store every Google service shares, read and written at one path.
 *
 * @param {Object} roots
 * @param {string} roots.brandRoot - Brand monorepo root
 * @param {string|null} [roots.companyRoot] - The company tree, as levelTree takes it
 * @returns {string} The brand's own sign-in when it has one, else the company's place,
 *   else the brand's
 */
function googleTokenStorePath({ brandRoot, companyRoot }) {
  return levelTree(AUTH_DIR, { brandRoot, companyRoot }).path(TOKENS_FILE);
}

/**
 * Keep the LIVE consent url in view: reprint it on a stable line every
 * intervalMs until the flow settles. A run's other output scrolls the
 * url away, and a human reading the log clicks the first link they see, which
 * by then belongs to a dead listener.
 *
 * @param {string} url - The url the open flow is waiting on
 * @param {Object} [options] - intervalMs, expiresAt (ms epoch), log (sink)
 * @returns {Function} stop - Clears the timer; call on settle.
 */
function startAuthUrlReprint(url, options = {}) {
  const intervalMs = options.intervalMs || AUTH_REPRINT_MS;
  const log = options.log || console.log;
  const { expiresAt } = options;

  const timer = setInterval(() => {
    const minutesLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 60000)) : null;
    log('');
    log(`  ${chalk.dim('→')} Still waiting for Google consent${minutesLeft === null ? '' : ` (~${minutesLeft} min left)`}. This is the live url; any earlier one is dead:`);
    log(`  ${chalk.cyan(url)}`);
  }, intervalMs);
  // Never hold the event loop open on the reprint alone (the loopback server
  // is what keeps a waiting run alive)
  timer.unref();

  return () => clearInterval(timer);
}

class GoogleOAuth2Client {
  constructor(options = {}) {
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.scopes = options.scopes || [];
    this.tokenStorePath = options.tokenStorePath || null;
    // Read by the messages alone: which store is used is the path's answer
    this.brandRoot = options.brandRoot || null;
    this.companyRoot = options.companyRoot || null;
    // Not enumerable: a client that is itself printed must show no env value
    Object.defineProperty(this, 'env', { value: options.env || process.env });

    this.accessToken = null;
    this.refreshToken = null;
    this.tokenExpiry = null;
  }

  loadStoredTokens() {
    if (!this.tokenStorePath || !fs.existsSync(this.tokenStorePath)) {
      return null;
    }

    try {
      return JSON.parse(fs.readFileSync(this.tokenStorePath, 'utf8'));
    } catch {
      return null;
    }
  }

  saveTokens(tokens) {
    if (!this.tokenStorePath) {
      return;
    }

    // Owner-only dir + file — the store holds a cloud-platform-scoped refresh token
    fs.mkdirSync(dirname(this.tokenStorePath), { recursive: true, mode: 0o700 });
    // Record the granted scopes — getAccessToken() uses them to decide
    // whether a cached token can serve a client or needs one re-consent.
    // MERGE over the existing store: refresh-path saves carry only the token
    // triple and must not drop sidecar fields (account_email).
    const existing = this.loadStoredTokens() || {};
    replaceJson(this.tokenStorePath, { ...existing, ...tokens, scopes: this.scopes }, { mode: 0o600 });
    // mkdir's mode only applies at creation, so tighten a pre-existing folder too
    fs.chmodSync(dirname(this.tokenStorePath), 0o700);
  }

  /**
   * Best-effort: which Google account these tokens act as. Cached in the
   * token store (account_email) after the first userinfo lookup — the
   * userinfo.email scope is part of GOOGLE_SCOPES. Returns null when
   * unknowable; diagnostics must never throw over the error they decorate.
   */
  async getAccountEmail() {
    const stored = this.loadStoredTokens();
    if (stored?.account_email) {
      return stored.account_email;
    }
    try {
      const token = this.accessToken || await this.getAccessToken();
      const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (data.email) {
        this.saveTokens({ account_email: data.email });
      }
      return data.email || null;
    } catch {
      return null;
    }
  }

  /**
   * Refuse to sign in without a client id or secret, which Google would take as the
   * word `undefined` and answer as if the sign-in were gone.
   *
   * @throws {Error} Each missing key and each folder whose `.env` was read, brand first
   */
  _assertKeys() {
    const missing = [
      ['GOOGLE_CLIENT_ID', this.clientId],
      ['GOOGLE_CLIENT_SECRET', this.clientSecret],
    ].filter(([, value]) => !value).map(([key]) => key);

    if (missing.length) {
      const folders = [this.brandRoot, this.companyRoot].filter(Boolean).join(' or ') || 'the brand or its company';
      throw new Error(`Google sign-in stopped, Google was not called: no ${missing.join(', ')} in the .env of ${folders}.`);
    }
  }

  /**
   * Get a valid access token (from cache, refresh, or new auth)
   *
   * @throws {Error} With no client id or secret, a sign-in that is still good included:
   *   the same run would fail within the hour
   */
  async getAccessToken() {
    this._assertKeys();

    const storedTokens = this.loadStoredTokens();

    // A cached token only counts when it was granted every scope this client
    // needs — otherwise API calls 403 with no re-consent trigger. Stores from
    // before scope tracking (no `scopes` array) are treated as insufficient:
    // one union re-consent upgrades them.
    const grantedScopes = Array.isArray(storedTokens?.scopes) ? storedTokens.scopes : [];
    const scopesSufficient = this.scopes.every((scope) => grantedScopes.includes(scope));

    if (storedTokens && scopesSufficient) {
      this.accessToken = storedTokens.access_token;
      this.refreshToken = storedTokens.refresh_token;
      this.tokenExpiry = storedTokens.expiry;
    } else if (storedTokens) {
      console.log(`  ${chalk.dim('→')} Cached Google token is missing newly required scopes; one re-consent upgrades it`);
    }

    // Return cached token if still valid (with 5 min buffer)
    if (this.accessToken && this.tokenExpiry && Date.now() < this.tokenExpiry - 300000) {
      return this.accessToken;
    }

    let refreshFailure = null;
    if (this.refreshToken) {
      try {
        return await this.refreshAccessToken();
      } catch (error) {
        refreshFailure = this._describeRefreshFailure(error.code === REFRESH_REFUSED ? error.message : null);
        console.log(`  ${chalk.yellow('⚠')} ${chalk.yellow(refreshFailure)}`);
      }
    }

    return await this.authorizeOnce(refreshFailure);
  }

  /**
   * The line for a sign-in that would not refresh: Google's reason, the file it is in,
   * and the way back to the company's sign-in when a brand's own copy hides one.
   *
   * @param {string|null} reason - What Google answered, null for a failure it gave none for
   * @returns {string} The reason and paths only, never a token
   */
  _describeRefreshFailure(reason) {
    const failure = `Token refresh failed, need to re-authenticate${reason ? `: ${reason}` : ''}`;
    if (!this.tokenStorePath) {
      return failure;
    }

    const company = levelTree(AUTH_DIR, { companyRoot: this.companyRoot }).find(TOKENS_FILE);
    const wayBack = company && company.path !== this.tokenStorePath
      ? `. It is the brand's own copy: unless this brand has a GOOGLE_CLIENT_ID of its own, delete it and rerun to use the company's (${company.path})`
      : '';

    return `${failure} (sign-in file: ${this.tokenStorePath})${wayBack}`;
  }

  /**
   * Join this run's consent session for these credentials, or open it.
   * One session per run: see the authSessions comment above.
   *
   * @param {string|null} [refreshFailure] - Why a stored sign-in could not serve, for the headless error
   */
  authorizeOnce(refreshFailure = null) {
    if (!authSessions.has(this.env)) authSessions.set(this.env, new Map());
    const sessions = authSessions.get(this.env);
    const key = [this.clientId, this.tokenStorePath, this.scopes.join(' ')].join('|');
    const open = sessions.get(key);

    if (open) {
      return open;
    }

    const session = this.performOAuth2Flow(refreshFailure);
    sessions.set(key, session);
    // Release the slot on success only; the caller's own await owns the
    // rejection, so the catch here just keeps this branch from surfacing one.
    session.then(() => sessions.delete(key)).catch(() => {});

    return session;
  }

  /**
   * Trade the refresh token for a new access token, and save it.
   *
   * @throws {Error} Coded REFRESH_REFUSED when Google refused: its error and description,
   *   and nothing else of the answer
   */
  async refreshAccessToken() {
    const response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: this.refreshToken,
        grant_type: 'refresh_token',
      }),
    });

    const data = await response.json();

    if (data.error) {
      const description = data.error_description ? `, "${data.error_description}"` : '';
      throw errorWithCode(`Google answered ${data.error}${description}`, REFRESH_REFUSED);
    }

    this.accessToken = data.access_token;
    this.tokenExpiry = Date.now() + (data.expires_in * 1000);

    this.saveTokens({
      access_token: this.accessToken,
      refresh_token: this.refreshToken,
      expiry: this.tokenExpiry,
    });

    return this.accessToken;
  }

  /**
   * Perform the full OAuth2 authorization flow: print the auth URL, receive
   * the callback on a temporary localhost server, exchange the code.
   *
   * @param {string|null} [refreshFailure] - Appended to the headless error
   */
  async performOAuth2Flow(refreshFailure = null) {
    // Headless runs (pipeline, cron, background shells) must never open a
    // consent flow or camp on the 5-minute callback wait — fail fast with
    // the seeding instruction instead. stdout-TTY still counts as "a human
    // is watching", but OMEGA_NON_INTERACTIVE=1 beats everything.
    if (this.env.OMEGA_NON_INTERACTIVE === '1' || (!isInteractive({ env: this.env }) && !process.stdout.isTTY)) {
      throw errorWithCode(`Google consent required (scopes: ${this.scopes.join(', ')}): run the service once interactively to grant it; headless runs work from the cached token after that${refreshFailure ? `. ${refreshFailure}` : ''}`, CONSENT_REQUIRED);
    }

    // The Enter-gate keypress listener must tear down however the flow
    // settles (Enter pressed, URL clicked directly, timeout, error) — a
    // pending listener holds stdin and zombies the process at exit. The
    // url reprint tears down on the same settle.
    let disarm = null;
    let stopReprint = null;

    const flow = new Promise((resolve, reject) => {
      // RFC 8252 §7.3 loopback: an EPHEMERAL port, since Google's desktop-app
      // client type accepts any localhost port. `redirectUri` is assigned in the
      // listen callback, before the server is reachable, so the request handler
      // never sees it null.
      let redirectUri = null;

      const server = createServer(async (req, res) => {
        const reqUrl = new URL(req.url, 'http://localhost');

        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404);
          res.end('Not found');
          return;
        }

        const code = reqUrl.searchParams.get('code');
        const error = reqUrl.searchParams.get('error');

        if (error) {
          res.writeHead(400);
          res.end(`Authorization failed: ${error}`);
          server.close();
          reject(new Error(`Authorization failed: ${error}`));
          return;
        }

        if (!code) {
          res.writeHead(400);
          res.end('No authorization code received');
          server.close();
          reject(new Error('No authorization code received'));
          return;
        }

        try {
          const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({
              client_id: this.clientId,
              client_secret: this.clientSecret,
              code,
              grant_type: 'authorization_code',
              redirect_uri: redirectUri,
            }),
          });

          const tokenData = await tokenResponse.json();

          if (tokenData.error) {
            throw new Error(`Token exchange failed: ${tokenData.error_description || tokenData.error}`);
          }

          this.accessToken = tokenData.access_token;
          this.refreshToken = tokenData.refresh_token;
          this.tokenExpiry = Date.now() + (tokenData.expires_in * 1000);

          this.saveTokens({
            access_token: this.accessToken,
            refresh_token: this.refreshToken,
            expiry: this.tokenExpiry,
            // A full re-consent may be a DIFFERENT Google account — the
            // cached identity is unknown until the next userinfo lookup
            account_email: null,
          });

          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html><body><h1>Authentication successful!</h1><p>You can close this window.</p></body></html>');
          server.close();
          resolve(this.accessToken);
        } catch (err) {
          res.writeHead(500);
          res.end(`Error: ${err.message}`);
          server.close();
          reject(err);
        }
      });

      server.listen(0, () => {
        const port = server.address().port;
        redirectUri = `http://localhost:${port}/callback`;

        const authUrl = new URL(GOOGLE_AUTH_URL);
        authUrl.searchParams.set('client_id', this.clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', this.scopes.join(' '));
        authUrl.searchParams.set('access_type', 'offline');
        authUrl.searchParams.set('prompt', 'consent');

        console.log('');
        console.log(`  ${chalk.dim('→')} Google authentication required:`);
        console.log(`  ${chalk.cyan(authUrl.toString())}`);

        if (isInteractive({ env: this.env })) {
          // House rule: browser opens are gated behind Enter. Raw
          // keypress instead of a prompt: the consent can also complete via
          // a clicked URL, and the listener tears down on settle.
          disarm = this._armEnterToOpen(authUrl.toString());
        } else if (process.stdout.isTTY) {
          // stdout-TTY with piped stdin (an npu wrapper, a tee): a human is
          // watching but nobody can press Enter, so auto-open remains.
          this._openConsentPage(authUrl.toString(), (line) => console.log(line));
        }
        console.log('');

        stopReprint = startAuthUrlReprint(authUrl.toString(), { expiresAt: Date.now() + AUTH_WINDOW_MS });
      });

      // Timeout after 5 minutes, since humans relaying URLs need slack.
      // unref + clear on settle: a finished flow must never hold the
      // event loop (a live run idled minutes after its summary — the zombie
      // timer from a SUCCESSFUL auth).
      const timeout = setTimeout(() => {
        server.close();
        reject(new Error('Authentication timed out'));
      }, AUTH_WINDOW_MS);
      timeout.unref();
      server.on('close', () => clearTimeout(timeout));
    });

    return flow.finally(() => {
      if (disarm) {
        disarm();
      }
      if (stopReprint) {
        stopReprint();
      }
    });
  }

  /**
   * "Press Enter to open" on a raw keypress listener rather than a prompt:
   * the consent flow can settle without Enter ever being pressed (clicked
   * URL, timeout, error), and an abandoned prompt would pin stdin open.
   *
   * @returns {Function} disarm - Restores the input stream; call on settle.
   */
  _armEnterToOpen(url) {
    const { input, output } = getPromptStreams();
    output.write(`  ${chalk.dim('→')} Press ${chalk.bold('Enter')} to open the Google consent page in your browser...\n`);

    emitKeypressEvents(input);
    input.setRawMode?.(true);
    input.resume();

    let opened = false;
    const handler = (ch, key) => {
      if (key?.ctrl && key?.name === 'c') {
        process.exit();
      }
      if (key?.name === 'return' && !opened) {
        opened = true;
        this._openConsentPage(url, (line) => output.write(`${line}\n`));
      }
    };
    input.on('keypress', handler);

    return () => {
      input.removeListener('keypress', handler);
      input.setRawMode?.(false);
      input.pause();
    };
  }

  /**
   * Open the consent page and print whether a browser started. The wait for the
   * consent goes on either way: the printed URL completes it too.
   * @param {string} url - The consent page.
   * @param {Function} print - Writes one line.
   */
  _openConsentPage(url, print) {
    openOrPrint(url, { env: this.env, write: print, indent: '  ' }).then((started) => {
      if (started) {
        print(`  ${chalk.dim('→')} Opening your browser... (use the URL above if nothing appears)`);
      }
    });
  }

  /**
   * Make an authenticated request to any Google API
   *
   * @throws {Error} Google's refusal: `httpStatus` is the number, `status` Google's own word for
   *   it, else that number. With no answer the error has no `httpStatus`
   */
  async makeRequest(url, options = {}) {
    const token = await this.getAccessToken();

    const response = await fetch(url, {
      ...options,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    if (!response.ok) {
      // A refusal can come with no body, or with a page that is no JSON
      const data = await response.json().catch(() => null);
      const errorMessage = data?.error?.message || `HTTP ${response.status}${data ? `: ${JSON.stringify(data)}` : ', with no reason given'}`;
      let message = `Google API Error: ${errorMessage}`;
      // Permission failures are an IDENTITY seam, not a transient fault (a
      // manage identity with no role on a hand-minted project gets a raw 403
      // that diagnoses nothing), so name the acting account and both remedies
      // right in the error.
      if (response.status === 403 || data?.error?.status === 'PERMISSION_DENIED') {
        const email = await this.getAccountEmail();
        const project = url.match(/\/projects\/([a-zA-Z0-9-]+)/)?.[1];
        message += `\n      → acting Google identity: ${email || 'unknown'}${this.tokenStorePath ? ` (token store: ${this.tokenStorePath})` : ''}`;
        message += `\n      → grant it access${project ? ` (a project owner runs: gcloud projects add-iam-policy-binding ${project} --member=user:${email || '<email>'} --role=roles/owner)` : ''}, or delete the token store and rerun interactively to consent as an owning account, for every brand that uses that file`;
      }
      const error = new Error(message);
      error.details = data?.error?.details || null;
      error.status = data?.error?.status || response.status;
      error.httpStatus = response.status;
      throw error;
    }

    // Some endpoints return empty body on success (204)
    if (response.status === 204 || response.headers.get('content-length') === '0') {
      return { success: true };
    }

    return response.json();
  }
}

module.exports = { GoogleOAuth2Client, GOOGLE_SCOPES, googleTokenStorePath, startAuthUrlReprint, CONSENT_REQUIRED };
