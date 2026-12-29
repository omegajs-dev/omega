const fetch = require('wonderful-fetch');
const { unknownPersona } = require('./unknown-persona.js');

/**
 * HTTP Client wrapper for making API calls during tests
 * Supports:
 *   - RESTful API: http.post('omega/uuids', body), http.get(...), http.delete(...)
 *   - Auth contexts: http.as('admin').post(...), http.as('basic').get(...)
 */
class HttpClient {
  constructor(options) {
    options = options || {};

    // Use API URL (port 5002, the hosting emulator) for all requests, not the
    // functions URL (port 5001), so firebase.json's rewrites apply: /omega/*
    // reaches omega_api, and a consumer route (`notes`) its own function.
    this.baseUrl = options.apiUrl || '';
    this.defaultHeaders = {};
    this.defaultAuthParams = {};
    this.timeout = options.timeout || 30000;

    // Store accounts reference for as() method
    this.accounts = options.accounts || null;
    this.adminKey = options.adminKey || '';
    this.webhookKey = options.webhookKey || '';
  }

  /**
   * Set authentication for subsequent requests
   * @param {string} type - 'none', 'privateKey', 'adminKey', 'bearer'
   * @param {object} credentials - Credentials object
   */
  setAuth(type, credentials) {
    credentials = credentials || {};

    switch (type) {
      case 'privateKey':
        this.defaultHeaders['Authorization'] = `Bearer ${credentials.privateKey}`;
        this.defaultAuthParams = {};
        break;
      case 'adminKey':
        delete this.defaultHeaders['Authorization'];
        this.defaultHeaders['omega-admin-key'] = credentials.key;
        this.defaultAuthParams = {};
        break;
      case 'bearer':
        this.defaultHeaders['Authorization'] = `Bearer ${credentials.token}`;
        this.defaultAuthParams = {};
        break;
      case 'none':
      default:
        delete this.defaultHeaders['Authorization'];
        this.defaultAuthParams = {};
        break;
    }
  }

  /**
   * Get auth config for a specific account type
   * @param {string} accountType - 'admin', 'user' (the basic account), any seeded account id, or 'none'
   * @returns {object} - { headers, authParams } for the request
   * @throws {Error} For an id no account was seeded for, naming the ids that would answer, or a seeded one whose key was not read
   */
  _getAuthConfig(accountType) {
    if (accountType === 'none') {
      return { headers: {}, authParams: {} };
    }

    if (accountType === 'admin') {
      return {
        headers: { 'omega-admin-key': this.adminKey },
        authParams: {},
      };
    }

    // User accounts - use privateKey; `user` is the basic account
    const account = this.accounts?.[accountType === 'user' ? 'basic' : accountType];
    if (!account) {
      throw unknownPersona(accountType, this._personaIds());
    }

    if (!account.privateKey) {
      throw new Error(`Persona "${accountType}" was seeded but its private key could not be read (no user doc, or no key on it), so a request as it would sign in as nobody`);
    }

    return {
      headers: { 'Authorization': `Bearer ${account.privateKey}` },
      authParams: {},
    };
  }

  /**
   * Every id `as()` answers: `none`, `admin`, `user` while a basic account is seeded, and each seeded account.
   * @returns {string[]}
   */
  _personaIds() {
    const seeded = Object.keys(this.accounts || {});
    return [...new Set(['none', 'admin', ...(seeded.includes('basic') ? ['user'] : []), ...seeded])];
  }

  /**
   * Build default auth config from instance defaults
   */
  _getDefaultAuthConfig() {
    return {
      headers: { ...this.defaultHeaders },
      authParams: { ...this.defaultAuthParams },
    };
  }

  /**
   * Format response consistently for success/error cases
   */
  _formatResponse(response, error) {
    if (error) {
      return {
        success: false,
        status: error.status || error.code || 500,
        data: null,
        error: error.message || error,
      };
    }

    return {
      success: true,
      status: response.status || 200,
      data: response,
      error: null,
    };
  }

  /**
   * Create a request helper bound to a specific auth context
   * Usage:
   *   - http.as('admin').post('omega/marketing/contacts', data)
   *   - http.as('none').get('omega/verts/serve', {width: '300'})
   * @param {string} accountType - 'admin', 'user' (the basic account), any seeded account id, or 'none'; an unseeded id throws
   * @returns {object} - Object with get(), post(), put(), delete() methods
   */
  as(accountType) {
    const authConfig = this._getAuthConfig(accountType);

    return {
      get: (route, params, options) => this._fetch('get', route, params, authConfig, options),
      post: (route, body, options) => this._fetch('post', route, body, authConfig, options),
      put: (route, body, options) => this._fetch('put', route, body, authConfig, options),
      delete: (route, body, options) => this._fetch('delete', route, body, authConfig, options),
    };
  }

  /**
   * Create a request helper with a specific private key
   * Useful when testing with dynamically generated keys
   * Usage:
   *   - http.withPrivateKey(key).post('user/profile', data)
   * @param {string} privateKey - The private key to use for authentication
   * @returns {object} - Object with get(), post(), put(), delete() methods
   */
  withPrivateKey(privateKey) {
    const authConfig = {
      headers: { 'Authorization': `Bearer ${privateKey}` },
      authParams: {},
    };

    return {
      get: (route, params, options) => this._fetch('get', route, params, authConfig, options),
      post: (route, body, options) => this._fetch('post', route, body, authConfig, options),
      put: (route, body, options) => this._fetch('put', route, body, authConfig, options),
      delete: (route, body, options) => this._fetch('delete', route, body, authConfig, options),
    };
  }

  /**
   * Internal: Make HTTP request with specific auth
   * - GET: auth params merged into query string
   * - POST/PUT/DELETE: auth params merged into body
   */
  async _fetch(method, route, data, authConfig, options) {
    options = options || {};
    data = data || {};

    const isGet = method === 'get';
    const endpoint = `/${route}`;
    const url = `${this.baseUrl}${endpoint}`;
    const headers = { ...authConfig.headers, ...options.headers };

    const fetchOptions = {
      method: method,
      response: 'json',
      timeout: options.timeout || this.timeout,
      headers: headers,
    };

    // GET: auth params go into query string
    // POST/PUT/DELETE: auth params go into body
    if (isGet) {
      fetchOptions.query = { ...authConfig.authParams, ...data };
    } else {
      fetchOptions.body = { ...authConfig.authParams, ...data };
    }

    try {
      const response = await fetch(url, fetchOptions);
      return this._formatResponse(response);
    } catch (error) {
      return this._formatResponse(null, error);
    }
  }

  // ==================== Public API ====================
  // These use the default auth set via setAuth()

  /**
   * Make a RESTful POST request (uses default auth)
   */
  async post(route, body, options) {
    return this._fetch('post', route, body, this._getDefaultAuthConfig(), options);
  }

  /**
   * Make a RESTful GET request (uses default auth)
   */
  async get(route, params, options) {
    return this._fetch('get', route, params, this._getDefaultAuthConfig(), options);
  }

  /**
   * Make a RESTful PUT request (uses default auth)
   */
  async put(route, body, options) {
    return this._fetch('put', route, body, this._getDefaultAuthConfig(), options);
  }

  /**
   * Make a RESTful DELETE request (uses default auth)
   */
  async delete(route, body, options) {
    return this._fetch('delete', route, body, this._getDefaultAuthConfig(), options);
  }
}

module.exports = HttpClient;
