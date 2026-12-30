/**
 * Firebase / Google Cloud API client — omega-manager's FirebaseAPI ported.
 * One authenticated fetch wrapper (Google OAuth2) fronting the Firebase
 * Management, Service Usage, Cloud Resource Manager, IAM, Billing, IAP,
 * Identity Toolkit, Firestore, Realtime Database, Storage, and Hosting APIs.
 *
 * Every call handlers make is a named method here (nothing reaches into the
 * auth layer directly) — tests fake this surface method-for-method.
 *
 * Auth: GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET in the .env; tokens cache to
 * .omega/auth/google-tokens.json, the brand's own file or its company's.
 */
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

const { googleApiIsOff } = require('@omega.js/config');
const { ARTIFACT_REGISTRY_API, IMAGE_STORE, IMAGE_POLICIES, imageStoresUrl, imageStoreUrl } = require('@omega.js/config/image-store');

const { GoogleOAuth2Client } = require('../../../lib/google-auth.js');
const { isRefused } = require('../../../lib/refused.js');
const { finishWith, NOT_READY } = require('../../../lib/run-gates.js');
const { writeWhenReady, GOOGLE_LIMIT_MS } = require('../../../lib/write-when-ready.js');

// The code of an error a long-running operation itself reported, told from a look that failed
const OPERATION_FAILED = 'OPERATION_FAILED';

const FIREBASE_API_BASE = 'https://firebase.googleapis.com/v1beta1';
const SERVICE_USAGE_API_BASE = 'https://serviceusage.googleapis.com/v1';
// The one Service Usage call v1 does not have
const SERVICE_IDENTITY_API_BASE = 'https://serviceusage.googleapis.com/v1beta1';
const IDENTITY_TOOLKIT_API_BASE = 'https://identitytoolkit.googleapis.com/v2';
const FIREBASE_HOSTING_API_BASE = 'https://firebasehosting.googleapis.com/v1beta1';
const RESOURCE_MANAGER_V1 = 'https://cloudresourcemanager.googleapis.com/v1';
const RESOURCE_MANAGER_V3 = 'https://cloudresourcemanager.googleapis.com/v3';
const FIRESTORE_API_BASE = 'https://firestore.googleapis.com/v1';
const CLOUD_BILLING_API_BASE = 'https://cloudbilling.googleapis.com/v1';

// How many APIs Google turns on in one request: it refuses a longer list whole
const ENABLE_LIMIT = 20;

// Poll budget for a hosting domain claim (see settleDomainClaim)
const DOMAIN_CLAIM_POLL = { maxAttempts: 3, delayMs: 1000, pendingOk: true };

class FirebaseAPI {
  constructor(options = {}) {
    const { env = process.env, run } = options;
    // The run's own options, which say whether a call may wait
    this.run = { ...run, env };
    // The APIs this run turned on, and those of them it has waited for in vain
    this._turnedOn = new Set();
    this._waitedOut = new Set();
    this.auth = new GoogleOAuth2Client({
      service: 'cloud',
      clientId: options.clientId || env.GOOGLE_CLIENT_ID,
      clientSecret: options.clientSecret || env.GOOGLE_CLIENT_SECRET,
      tokenStorePath: options.tokenStorePath || null,
      brandRoot: options.brandRoot,
      companyRoot: options.companyRoot,
      env,
    });
  }

  request(url, options = {}) {
    return this.auth.makeRequest(url, options);
  }

  /**
   * A request every method makes: one to an API this very run turned on is asked again while
   * Google still refuses it as off, once in a run up to the limit, and any other refusal is
   * thrown at once.
   *
   * @param {string} url
   * @param {object} [options] - As request() takes them
   * @returns {Promise<object>} Google's answer
   * @throws {Error} Google's refusal, or NOT_READY for an API it is still turning on once nobody waits any longer
   */
  async _ask(url, options) {
    const { host } = new URL(url);
    // Google names the API that is off, which is not always the one that was called
    const serviceOf = (error) => error.details.find(({ reason }) => reason).metadata?.service || host;
    const isComing = (error) => googleApiIsOff(error.details) && this._turnedOn.has(serviceOf(error));

    try {
      return await writeWhenReady(() => this.request(url, options), {
        options: this.run,
        waits: (error) => isComing(error) && !this._waitedOut.has(serviceOf(error)),
        message: `Waiting for Google to finish turning on an API (${host})`,
        limitMs: GOOGLE_LIMIT_MS,
      });
    } catch (error) {
      if (!isComing(error)) throw error;
      this._waitedOut.add(serviceOf(error));
      throw errorWithCode(`Google is still turning on ${serviceOf(error)}; ${finishWith('cloud')}`, NOT_READY);
    }
  }

  /**
   * Read a thing that may not be there. A refusal (a 404, a 403) says it is not. A read that
   * failed says nothing, and neither does a sign-in that lacks the permission: taken for "not
   * there", the caller would make the thing again.
   *
   * @param {string} url
   * @param {object} [options] - As request() takes them
   * @returns {Promise<object|null>} Google's answer, null for a refusal
   * @throws {Error} The failure itself: too many requests, a fault at Google, no answer, a missing permission
   */
  async _readOrNull(url, options) {
    try {
      return await this._ask(url, options);
    } catch (error) {
      if (isRefused(error.httpStatus) && !error.refused) return null;
      throw error;
    }
  }

  /**
   * Poll a long-running operation until it completes.
   *
   * A spent poll budget is not proof of failure: some Google operations
   * stay RUNNING for as long as the outside world takes to catch up, and a
   * hosting domain claim waiting on DNS verification is the normal case, not
   * an error. Callers whose operation can legitimately outlive the budget
   * pass `pendingOk` and get `{ pending: true, operationName }` back; every
   * other caller keeps the hard timeout. An operation that reports an error
   * is terminal either way.
   */
  async waitForOperation(operationName, apiBase, options = {}) {
    const maxAttempts = options.maxAttempts || 30;
    const delayMs = options.delayMs ?? 2000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const operation = await this._ask(`${apiBase}/${operationName}`);

      if (operation.done) {
        if (operation.error) {
          throw errorWithCode(`Operation failed: ${operation.error.message}`, OPERATION_FAILED);
        }
        return operation.response;
      }

      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    if (options.pendingOk) {
      return { pending: true, operationName };
    }

    throw new Error('Operation timed out');
  }

  // ===========================================================================
  // FIREBASE MANAGEMENT — projects + web apps
  // ===========================================================================

  /** Firebase project details (null if inaccessible) */
  async getProject(projectId) {
    return this._readOrNull(`${FIREBASE_API_BASE}/projects/${projectId}`);
  }

  /**
   * Raw project-access probe: getProject() answers null for a refusal (its
   * consumers treat "inaccessible" and "absent" alike), but the access
   * self-heal needs the refusal itself. PERMISSION_DENIED here is the
   * identity seam (lib/access-heal.js); anything else is a genuine fault.
   * Resource Manager GET works for any role and for projects not yet
   * Firebase-added.
   */
  probeProjectAccess(projectId) {
    return this._ask(`${RESOURCE_MANAGER_V1}/projects/${projectId}`);
  }

  /** All Firebase projects visible to the authed user */
  async listProjects() {
    const response = await this._ask(`${FIREBASE_API_BASE}/projects`);
    return response.results || [];
  }

  /**
   * Organizations visible to the authed user: [] when there are none or Google
   * refuses the search (an account with no organization is the normal case). A
   * search that failed throws: taken for "none", that answer would be saved.
   */
  async listOrganizations() {
    const response = await this._readOrNull(`${RESOURCE_MANAGER_V1}/organizations:search`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return response?.organizations || [];
  }

  /**
   * Create a GCP project, inside the organization when configured: that's what
   * gives the compute service account its default roles. A long-running
   * operation, awaited. Firebase is added on its own (addFirebase).
   */
  async createProject(projectId, displayName, organizationId = null) {
    const payload = { projectId, name: displayName };
    if (organizationId) {
      payload.parent = { type: 'organization', id: organizationId };
    }

    const response = await this._ask(`${RESOURCE_MANAGER_V1}/projects`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (response.name) {
      await this.waitForOperation(response.name, RESOURCE_MANAGER_V1);
    }
  }

  /** Add Firebase to a GCP project; waits for the operation */
  async addFirebase(projectId) {
    const response = await this._ask(`${FIREBASE_API_BASE}/projects/${projectId}:addFirebase`, {
      method: 'POST',
    });
    if (response.name) {
      await this.waitForOperation(response.name, FIREBASE_API_BASE);
    }
  }

  async listWebApps(projectId) {
    const response = await this._ask(`${FIREBASE_API_BASE}/projects/${projectId}/webApps`);
    return response.apps || [];
  }

  /** Create a web app; waits for the operation and returns the appId */
  async createWebApp(projectId, displayName) {
    const response = await this._ask(`${FIREBASE_API_BASE}/projects/${projectId}/webApps`, {
      method: 'POST',
      body: JSON.stringify({ displayName }),
    });

    if (response.name) {
      const result = await this.waitForOperation(response.name, FIREBASE_API_BASE);
      return result?.appId;
    }

    return response.appId;
  }

  async updateWebAppDisplayName(projectId, appId, displayName) {
    return this._ask(`${FIREBASE_API_BASE}/projects/${projectId}/webApps/${appId}?updateMask=displayName`, {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    });
  }

  /** SDK config for an existing web app */
  async getWebAppConfig(projectId, appId) {
    return this._ask(`${FIREBASE_API_BASE}/projects/${projectId}/webApps/${appId}/config`);
  }

  // ===========================================================================
  // CLOUD RESOURCE MANAGER — GCP project identity + IAM policy
  // ===========================================================================

  /** GCP project (v3 — carries the editable displayName) */
  async getGcpProject(projectId) {
    return this._readOrNull(`${RESOURCE_MANAGER_V3}/projects/${projectId}`);
  }

  async updateProjectName(projectId, displayName) {
    return this._ask(`${RESOURCE_MANAGER_V3}/projects/${projectId}?updateMask=displayName`, {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    });
  }

  /** Project number (required by the Service Usage API) */
  async getProjectNumber(projectId) {
    if (this._projectNumbers?.[projectId]) {
      return this._projectNumbers[projectId];
    }
    const response = await this._ask(`${RESOURCE_MANAGER_V1}/projects/${projectId}`);
    this._projectNumbers = this._projectNumbers || {};
    this._projectNumbers[projectId] = response.projectNumber;
    return response.projectNumber;
  }

  /**
   * The organization a project sits in, straight or through folders. Unlike its
   * neighbours a refused read throws: "could not read" is no "in none".
   *
   * @param {string} projectId
   * @returns {Promise<string|null>} The organization's id, null for a project in none
   * @throws {Error} Google's own, for an answer with a folder and no organization, or for an empty one
   */
  async getProjectOrganization(projectId) {
    const { ancestor } = await this._ask(`${RESOURCE_MANAGER_V1}/projects/${projectId}:getAncestry`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    // Google always lists the project itself first, so an answer without it says nothing
    if (!ancestor?.length) throw new Error('Google\'s answer names neither the project nor what it sits in');
    const idOf = (type) => ancestor.find(({ resourceId }) => resourceId.type === type)?.resourceId.id;

    const organizationId = idOf('organization');
    if (!organizationId && idOf('folder')) {
      throw new Error(`Google names folder ${idOf('folder')} above it and no organization`);
    }

    return organizationId || null;
  }

  /**
   * Move a project into an organization. Only Google's support can undo it, so the
   * caller has a person's yes.
   *
   * @param {string} projectId
   * @param {string} organizationId
   * @returns {Promise<object>} waitForOperation's answer: `{ pending: true }` while Google still moves it,
   *   and after a look at the running move that failed, which says nothing of the move
   * @throws {Error} Google's own, for a move it refused
   */
  async moveProject(projectId, organizationId) {
    const response = await this._ask(`${RESOURCE_MANAGER_V3}/projects/${projectId}:move`, {
      method: 'POST',
      body: JSON.stringify({ destinationParent: `organizations/${organizationId}` }),
    });

    try {
      return await this.waitForOperation(response.name, RESOURCE_MANAGER_V3, { pendingOk: true });
    } catch (error) {
      if (error.code === OPERATION_FAILED) throw error;
      return { pending: true, operationName: response.name };
    }
  }

  async getIamPolicy(projectId) {
    return this._ask(`${RESOURCE_MANAGER_V1}/projects/${projectId}:getIamPolicy`, {
      method: 'POST',
      body: JSON.stringify({ options: { requestedPolicyVersion: 3 } }),
    });
  }

  async setIamPolicy(projectId, policy) {
    return this._ask(`${RESOURCE_MANAGER_V1}/projects/${projectId}:setIamPolicy`, {
      method: 'POST',
      body: JSON.stringify({ policy }),
    });
  }

  // ===========================================================================
  // SERVICE USAGE — Google Cloud API enablement
  // ===========================================================================

  /** Names (e.g. 'firebase.googleapis.com') of all ENABLED services */
  async listEnabledServices(projectId) {
    const projectNumber = await this.getProjectNumber(projectId);
    const enabled = [];
    let pageToken = '';

    do {
      const url = `${SERVICE_USAGE_API_BASE}/projects/${projectNumber}/services?filter=state:ENABLED&pageSize=200${pageToken ? `&pageToken=${pageToken}` : ''}`;
      const response = await this._ask(url);
      for (const service of response.services || []) {
        // name is 'projects/{n}/services/{serviceName}'
        enabled.push(service.name.split('/').pop());
      }
      pageToken = response.nextPageToken || '';
    } while (pageToken);

    return enabled;
  }

  async isServiceEnabled(projectId, serviceName) {
    const projectNumber = await this.getProjectNumber(projectId);
    const service = await this._readOrNull(`${SERVICE_USAGE_API_BASE}/projects/${projectNumber}/services/${serviceName}`);
    return service?.state === 'ENABLED';
  }

  async enableService(projectId, serviceName) {
    const projectNumber = await this.getProjectNumber(projectId);
    const response = await this._ask(`${SERVICE_USAGE_API_BASE}/projects/${projectNumber}/services/${serviceName}:enable`, {
      method: 'POST',
      body: JSON.stringify({}),
    });

    if (response.name) {
      await this.waitForOperation(response.name, SERVICE_USAGE_API_BASE);
    }
    this._turnedOn.add(serviceName);

    return { enabled: true, service: serviceName };
  }

  async enableServices(projectId, serviceNames) {
    const projectNumber = await this.getProjectNumber(projectId);

    for (let at = 0; at < serviceNames.length; at += ENABLE_LIMIT) {
      const serviceIds = serviceNames.slice(at, at + ENABLE_LIMIT);
      const response = await this._ask(`${SERVICE_USAGE_API_BASE}/projects/${projectNumber}/services:batchEnable`, {
        method: 'POST',
        body: JSON.stringify({ serviceIds }),
      });

      if (response.name) {
        await this.waitForOperation(response.name, SERVICE_USAGE_API_BASE);
      }
      serviceIds.forEach((service) => this._turnedOn.add(service));
    }

    return { enabled: true, services: serviceNames };
  }

  /**
   * Have Google make its own account for a service in the project (Pub/Sub's, say).
   * One that is there already is left as it is.
   */
  async generateServiceIdentity(projectId, service) {
    const projectNumber = await this.getProjectNumber(projectId);
    const response = await this._ask(`${SERVICE_IDENTITY_API_BASE}/projects/${projectNumber}/services/${service}:generateServiceIdentity`, {
      method: 'POST',
      body: JSON.stringify({}),
    });

    // Google answers a finished operation outright for one it has made before
    if (!response.done) {
      await this.waitForOperation(response.name, SERVICE_IDENTITY_API_BASE);
    }
  }

  // ===========================================================================
  // IAM — service accounts
  // ===========================================================================

  async listServiceAccounts(projectId) {
    const response = await this._readOrNull(`https://iam.googleapis.com/v1/projects/${projectId}/serviceAccounts`);
    return response?.accounts || [];
  }

  /**
   * A service account's OWN IAM policy (who may act as it), which is a
   * different resource from the project policy: `roles/iam.serviceAccountUser`
   * only counts when it is granted HERE.
   *
   * The sibling project-level read passes the policy version in its body; this
   * IAM resource declares no request body and takes it on the query string.
   */
  async getServiceAccountIamPolicy(projectId, serviceAccountEmail) {
    return this._ask(`https://iam.googleapis.com/v1/projects/${projectId}/serviceAccounts/${serviceAccountEmail}:getIamPolicy?options.requestedPolicyVersion=3`, {
      method: 'POST',
    });
  }

  async setServiceAccountIamPolicy(projectId, serviceAccountEmail, policy) {
    return this._ask(`https://iam.googleapis.com/v1/projects/${projectId}/serviceAccounts/${serviceAccountEmail}:setIamPolicy`, {
      method: 'POST',
      body: JSON.stringify({ policy }),
    });
  }

  async createServiceAccount(projectId, accountId, displayName) {
    return this._ask(`https://iam.googleapis.com/v1/projects/${projectId}/serviceAccounts`, {
      method: 'POST',
      body: JSON.stringify({
        accountId,
        serviceAccount: { displayName },
      }),
    });
  }

  /**
   * Create and download a service account key — returned decoded (Google
   * only shows keys ONCE at creation; they cannot be re-downloaded)
   */
  async createServiceAccountKey(projectId, serviceAccountEmail) {
    const response = await this._ask(`https://iam.googleapis.com/v1/projects/${projectId}/serviceAccounts/${serviceAccountEmail}/keys`, {
      method: 'POST',
      body: JSON.stringify({ privateKeyType: 'TYPE_GOOGLE_CREDENTIALS_FILE' }),
    });

    if (response.privateKeyData) {
      return JSON.parse(Buffer.from(response.privateKeyData, 'base64').toString('utf8'));
    }

    return response;
  }

  // ===========================================================================
  // BILLING — Blaze plan
  // ===========================================================================

  async getProjectBillingInfo(projectId) {
    return this._readOrNull(`${CLOUD_BILLING_API_BASE}/projects/${projectId}/billingInfo`);
  }

  /** Billing accounts visible to the authed user (open + closed; callers mark closed) */
  async listBillingAccounts() {
    const response = await this._ask(`${CLOUD_BILLING_API_BASE}/billingAccounts`);
    return response.billingAccounts || [];
  }

  async linkBillingAccount(projectId, billingAccountName) {
    return this._ask(`${CLOUD_BILLING_API_BASE}/projects/${projectId}/billingInfo`, {
      method: 'PUT',
      body: JSON.stringify({ billingAccountName }),
    });
  }

  // ===========================================================================
  // IAP — OAuth consent screen (brand)
  // ===========================================================================

  async listBrands(projectId) {
    const response = await this._readOrNull(`https://iap.googleapis.com/v1/projects/${projectId}/brands`);
    return response?.brands || [];
  }

  /**
   * supportEmail must be the caller's email or a Google Group they own.
   *
   * The AUDIENCE cannot be asked for (proven live): `orgInternalOnly`
   * is output-only, an API-made brand is born Internal whatever the body
   * says, and the create itself is org-only (an org-less project answers
   * 400 "Project must belong to an organization"). The caller takes the
   * returned brand through the audience stopper.
   */
  async createBrand(projectId, applicationTitle, supportEmail) {
    return this._ask(`https://iap.googleapis.com/v1/projects/${projectId}/brands`, {
      method: 'POST',
      body: JSON.stringify({ applicationTitle, supportEmail }),
    });
  }

  /**
   * Email of the AUTHORIZING user, the only always-valid consent-screen
   * supportEmail. Null when Google does not tell it.
   */
  async getAuthenticatedEmail() {
    const info = await this._readOrNull('https://www.googleapis.com/oauth2/v2/userinfo');
    return info?.email || null;
  }

  // ===========================================================================
  // IDENTITY TOOLKIT — authentication configuration
  // ===========================================================================

  /** Upgrade Firebase Auth to Identity Platform (requires Blaze) */
  async initializeIdentityPlatform(projectId) {
    return this._ask(`${IDENTITY_TOOLKIT_API_BASE}/projects/${projectId}/identityPlatform:initializeAuth`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async getIdentityConfig(projectId) {
    return this._readOrNull(`${IDENTITY_TOOLKIT_API_BASE}/projects/${projectId}/config`);
  }

  /**
   * Change the sign-in config. A nested field (e.g. 'client.permissions.disabledUserDeletion') is
   * named by itself: Object.keys would name 'client', and write all of it.
   */
  async updateIdentityConfig(projectId, config, updateMaskFields) {
    const updateMask = (updateMaskFields || Object.keys(config)).join(',');
    return this._ask(`${IDENTITY_TOOLKIT_API_BASE}/projects/${projectId}/config?updateMask=${updateMask}`, {
      method: 'PATCH',
      body: JSON.stringify(config),
    });
  }

  async getIdpConfig(projectId, idpId) {
    return this._readOrNull(`${IDENTITY_TOOLKIT_API_BASE}/projects/${projectId}/defaultSupportedIdpConfigs/${idpId}`);
  }

  // ===========================================================================
  // FIRESTORE
  // ===========================================================================

  async getFirestoreDatabase(projectId, databaseId = '(default)') {
    return this._readOrNull(`${FIRESTORE_API_BASE}/projects/${projectId}/databases/${databaseId}`);
  }

  async createFirestoreDatabase(projectId, locationId = 'nam5') {
    const response = await this._ask(`${FIRESTORE_API_BASE}/projects/${projectId}/databases?databaseId=(default)`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'FIRESTORE_NATIVE',
        locationId,
      }),
    });

    if (response.name) {
      await this.waitForOperation(response.name, FIRESTORE_API_BASE);
    }

    return response;
  }

  /** Enable Point-in-Time Recovery (7-day disaster recovery) */
  async enableFirestorePITR(projectId, databaseId = '(default)') {
    const response = await this._ask(`${FIRESTORE_API_BASE}/projects/${projectId}/databases/${databaseId}?updateMask=pointInTimeRecoveryEnablement`, {
      method: 'PATCH',
      body: JSON.stringify({
        pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED',
      }),
    });

    // Firestore answers this PATCH with an already-finished operation and purges
    // its record at once, so polling its name 404s "Operation does not exist".
    // Poll only an unfinished one, and surface a finished one's error here.
    if (response.done && response.error) {
      throw new Error(`Operation failed: ${response.error.message}`);
    }
    if (!response.done && response.name?.includes('operations')) {
      await this.waitForOperation(response.name, FIRESTORE_API_BASE);
    }

    return response;
  }

  // ===========================================================================
  // REALTIME DATABASE
  // ===========================================================================

  async listRealtimeDatabases(projectId) {
    const response = await this._readOrNull(`https://firebasedatabase.googleapis.com/v1beta/projects/${projectId}/locations/-/instances`);
    return response?.instances || [];
  }

  /** The default instance must be named {projectId}-default-rtdb */
  async createRealtimeDatabase(projectId, locationId = 'us-central1') {
    const databaseId = `${projectId}-default-rtdb`;
    return this._ask(`https://firebasedatabase.googleapis.com/v1beta/projects/${projectId}/locations/${locationId}/instances?databaseId=${databaseId}`, {
      method: 'POST',
      body: JSON.stringify({ type: 'DEFAULT_DATABASE' }),
    });
  }

  // ===========================================================================
  // STORAGE
  // ===========================================================================

  async getStorageBucket(projectId) {
    const response = await this._readOrNull(`https://firebasestorage.googleapis.com/v1beta/projects/${projectId}/defaultBucket`);
    return response?.bucket || null;
  }

  /**
   * Create the default bucket via the Firebase Storage API (new buckets are
   * {projectId}.firebasestorage.app; pre-Oct-2024 ones {projectId}.appspot.com)
   */
  async createDefaultStorageBucket(projectId, location = 'us-central1') {
    const existing = await this.getStorageBucket(projectId);
    if (existing?.name) {
      return { alreadyLinked: true, bucket: existing.name };
    }

    const response = await this._ask(`https://firebasestorage.googleapis.com/v1beta/projects/${projectId}/defaultBucket`, {
      method: 'POST',
      body: JSON.stringify({
        location,
        storageClass: 'STANDARD',
      }),
    });

    const bucketName = response?.bucket?.name || response?.name;
    return { created: true, bucket: bucketName };
  }

  // ===========================================================================
  // ARTIFACT REGISTRY: the images of the functions (@omega.js/config/image-store)
  // ===========================================================================

  /** The store with its rules, null when there is none */
  async getImageStore(projectId) {
    return this._readOrNull(imageStoreUrl(projectId));
  }

  /** Make the store with the rule on it; waits for the operation */
  async createImageStore(projectId) {
    const response = await this._ask(`${imageStoresUrl(projectId)}?repositoryId=${IMAGE_STORE}`, {
      method: 'POST',
      body: JSON.stringify({ format: 'DOCKER', cleanupPolicies: IMAGE_POLICIES }),
    });
    if (!response.done && response.name) {
      await this.waitForOperation(response.name, ARTIFACT_REGISTRY_API);
    }
  }

  /** Put the rule on a store that has none */
  async setImageRule(projectId) {
    return this._ask(`${imageStoreUrl(projectId)}?updateMask=cleanupPolicies,cleanupPolicyDryRun`, {
      method: 'PATCH',
      body: JSON.stringify({ cleanupPolicies: IMAGE_POLICIES, cleanupPolicyDryRun: false }),
    });
  }

  // ===========================================================================
  // HOSTING — sites + custom domains
  // ===========================================================================

  async listHostingSites(projectId) {
    const response = await this._ask(`${FIREBASE_HOSTING_API_BASE}/projects/${projectId}/sites`);
    return response.sites || [];
  }

  async createHostingSite(projectId, siteId) {
    return this._ask(`${FIREBASE_HOSTING_API_BASE}/projects/${projectId}/sites?siteId=${siteId}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async getCustomDomain(projectId, siteId, domainName) {
    const encodedDomain = encodeURIComponent(domainName);
    return this._readOrNull(`${FIREBASE_HOSTING_API_BASE}/projects/${projectId}/sites/${siteId}/customDomains/${encodedDomain}`);
  }

  async createCustomDomain(projectId, siteId, domainName) {
    const encodedDomain = encodeURIComponent(domainName);
    const response = await this._ask(`${FIREBASE_HOSTING_API_BASE}/projects/${projectId}/sites/${siteId}/customDomains?customDomainId=${encodedDomain}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });

    return this.settleDomainClaim(response);
  }

  async undeleteCustomDomain(projectId, siteId, domainName) {
    const encodedDomain = encodeURIComponent(domainName);
    const response = await this._ask(`${FIREBASE_HOSTING_API_BASE}/projects/${projectId}/sites/${siteId}/customDomains/${encodedDomain}:undelete`, {
      method: 'POST',
      body: JSON.stringify({}),
    });

    return this.settleDomainClaim(response);
  }

  /**
   * Wait on a domain claim's operation, briefly. The claim only completes once
   * DNS verification lands (hours away, normally), so the budget is short: long
   * enough to surface an operation that fails outright, then the claim is
   * reported PENDING and hosting's own verification poller takes over.
   */
  async settleDomainClaim(response) {
    if (!response.name?.includes('operations')) {
      return response;
    }

    const outcome = await this.waitForOperation(response.name, FIREBASE_HOSTING_API_BASE, DOMAIN_CLAIM_POLL);

    return outcome?.pending ? { ...response, pending: true } : response;
  }

  /**
   * Domain verification status:
   * { exists, verified, deleted?, ownershipState, hostState, certState, requiredDnsUpdates }
   */
  async checkDomainStatus(projectId, siteId, domainName) {
    const domain = await this.getCustomDomain(projectId, siteId, domainName);

    if (!domain) {
      return { verified: false, exists: false };
    }

    if (domain.deleteTime) {
      return { verified: false, exists: false, deleted: true };
    }

    const ownershipActive = domain.ownershipState === 'OWNERSHIP_ACTIVE';
    const hostActive = domain.hostState === 'HOST_ACTIVE';
    const verified = ownershipActive && hostActive;

    // requiredDnsUpdates: { discovered: [...], desired: [...] } — we want desired
    let dnsUpdates = [];
    if (domain.requiredDnsUpdates) {
      if (Array.isArray(domain.requiredDnsUpdates.desired)) {
        dnsUpdates = domain.requiredDnsUpdates.desired;
      } else if (Array.isArray(domain.requiredDnsUpdates)) {
        dnsUpdates = domain.requiredDnsUpdates;
      }
    }

    // ACME challenge for SSL rides in cert.verification.dns.desired
    if (Array.isArray(domain.cert?.verification?.dns?.desired)) {
      dnsUpdates = [...dnsUpdates, ...domain.cert.verification.dns.desired];
    }

    return {
      exists: true,
      verified,
      ownershipState: domain.ownershipState,
      certState: domain.certState,
      hostState: domain.hostState,
      requiredDnsUpdates: dnsUpdates,
    };
  }
}

module.exports = { FirebaseAPI };
