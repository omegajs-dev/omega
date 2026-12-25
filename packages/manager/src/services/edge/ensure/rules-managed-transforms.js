/**
 * Ensure Managed Transforms match `edge.providers.cloudflare.rules.managedTransforms`.
 *
 * Config turns each Cloudflare-named transform on or off, and one it does not name keeps
 * its place. Cloudflare takes the request and the response list in one PATCH.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { cacheRead } = require('../lib/read-cache.js');
const { getZoneId, hasZone } = require('../lib/ruleset-helper.js');

const REQUEST_HEADERS_MAP = {
  addClientCertificateHeaders: 'add_client_certificate_headers',
  addVisitorLocationHeaders: 'add_visitor_location_headers',
  removeVisitorIpHeaders: 'remove_visitor_ip_headers',
  addWafCredentialCheckStatusHeader: 'add_waf_credential_check_status_header',
};

const RESPONSE_HEADERS_MAP = {
  removeXPoweredByHeader: 'remove_x-powered-by_header',
  addSecurityHeaders: 'add_security_headers',
};

module.exports = async function ensureManagedTransforms(context) {
  if (!hasZone(context)) return;

  const { cloudflareApi: api, brandRoot, brandConfig } = context;
  const zoneId = getZoneId(context);

  // === READ ===
  const data = await api.makeRequest(`/zones/${zoneId}/managed_headers`);
  const managedRequestHeaders = data.result.managed_request_headers || [];
  const managedResponseHeaders = data.result.managed_response_headers || [];

  console.log(`      ${chalk.green('✓')} Read`);
  cacheRead(brandRoot, 'rules-managed-transforms', { managedRequestHeaders, managedResponseHeaders });

  // === COMPARE ===
  const config = brandConfig?.edge?.providers?.cloudflare?.rules?.managedTransforms;
  const turned = [];
  const updatedRequestHeaders = [...managedRequestHeaders];
  const updatedResponseHeaders = [...managedResponseHeaders];

  const applyDiff = (configSection, map, headersList) => {
    if (!configSection) return;
    for (const [configKey, apiId] of Object.entries(map)) {
      const targetEnabled = configSection[configKey];
      if (targetEnabled === null || targetEnabled === undefined) continue;

      const headerIndex = headersList.findIndex((h) => h.id === apiId);
      const currentEnabled = headerIndex >= 0 ? headersList[headerIndex].enabled : false;

      if (currentEnabled !== targetEnabled) {
        console.log(`      ${chalk.dim('·')} ${apiId}: ${chalk.dim(currentEnabled)} => ${chalk.cyan(targetEnabled)}`);
        turned.push(`${apiId} ${targetEnabled ? 'on' : 'off'}`);
        if (headerIndex >= 0) {
          headersList[headerIndex] = { ...headersList[headerIndex], enabled: targetEnabled };
        } else {
          headersList.push({ id: apiId, enabled: targetEnabled });
        }
      }
    }
  };

  applyDiff(config?.request, REQUEST_HEADERS_MAP, updatedRequestHeaders);
  applyDiff(config?.response, RESPONSE_HEADERS_MAP, updatedResponseHeaders);

  if (turned.length === 0) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  // === CHANGE ===
  await change(context, {
    what: `turn the managed headers ${turned.join(', ')}`,
    write: () => api.makeRequest(`/zones/${zoneId}/managed_headers`, {
      method: 'PATCH',
      body: JSON.stringify({
        managed_request_headers: updatedRequestHeaders,
        managed_response_headers: updatedResponseHeaders,
      }),
    }),
  });
};
