/**
 * Sentry API client (api/0) — organizations, teams, projects, client keys.
 * Named-method surface so tests can fake it method-for-method.
 *
 * Auth: SENTRY_AUTH_TOKEN in the `.env` cascade (a PERSONAL auth token: org
 * tokens are CI-scoped and cannot create teams/projects; its scopes stand on its
 * env schema row). Multi-region SaaS: every org carries links.regionUrl;
 * setRegionUrl() repoints the client so all org-scoped calls hit the org's home
 * region.
 */
const { refusedCall } = require('@omega.js/config');

const { callText } = require('../../../lib/key-permissions.js');

const SENTRY_API_BASE = 'https://sentry.io/api/0';

class SentryAPI {
  constructor(options = {}) {
    const { env = process.env } = options;
    this.authToken = options.authToken || env.SENTRY_AUTH_TOKEN;
    this.apiBase = SENTRY_API_BASE;
    // Not enumerable: a client that is itself printed must show no env value
    Object.defineProperty(this, 'env', { value: env });
  }

  /** Repoint org-scoped calls at the org's home region (multi-region SaaS). */
  setRegionUrl(regionUrl) {
    if (regionUrl) {
      this.apiBase = `${regionUrl.replace(/\/$/, '')}/api/0`;
    }
  }

  async makeRequest(endpoint, options = {}) {
    const response = await fetch(`${this.apiBase}${endpoint}`, {
      ...options,
      headers: {
        'Authorization': `Bearer ${this.authToken}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    if (response.status === 204) {
      return null;
    }

    const text = await response.text();
    const data = text ? JSON.parse(text) : null;

    if (!response.ok) {
      // DRF validation errors have no detail/message — they're field-keyed
      // ({"platform": ["Invalid platform"]}); serialize so the failure names
      // its field instead of reading as a bare statusText.
      const message = data?.detail
        || data?.message
        || (data ? JSON.stringify(data) : response.statusText);
      const error = new Error(`Sentry API error (${response.status}): ${message}`);
      if (response.status === 403) {
        refusedCall(error, { key: 'SENTRY_AUTH_TOKEN', call: callText(endpoint, options), said: message, env: this.env });
      }
      throw error;
    }

    return data;
  }

  /** Organizations the token can see (an org token sees exactly one). */
  async getOrganizations() {
    return this.makeRequest('/organizations/');
  }

  /** Teams in the organization. */
  async getTeams(orgSlug) {
    return this.makeRequest(`/organizations/${orgSlug}/teams/`);
  }

  async createTeam(orgSlug, slug) {
    return this.makeRequest(`/organizations/${orgSlug}/teams/`, {
      method: 'POST',
      body: JSON.stringify({ slug }),
    });
  }

  /**
   * Projects in the organization (first 100 — slugs are matched exactly,
   * and a colliding create on a beyond-page project 409s honestly).
   */
  async getProjects(orgSlug) {
    return this.makeRequest(`/organizations/${orgSlug}/projects/?per_page=100`);
  }

  async createProject(orgSlug, teamSlug, { name, slug, platform }) {
    return this.makeRequest(`/teams/${orgSlug}/${teamSlug}/projects/`, {
      method: 'POST',
      body: JSON.stringify({ name, slug, platform }),
    });
  }

  /** Client keys for a project (a fresh project always has one). */
  async getProjectKeys(orgSlug, projectSlug) {
    return this.makeRequest(`/projects/${orgSlug}/${projectSlug}/keys/`);
  }
}

module.exports = { SentryAPI, SENTRY_API_BASE };
