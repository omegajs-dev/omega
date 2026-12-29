import path from 'path';
import { instanceEnv } from '../../libraries/env.js';
import { readTestMode, applyEnvFromFile } from '../../../test/utils/test-mode-file.js';

/**
 * GET /health — the deployed backend's liveness + version probe
 *
 * Public by design: no auth, and it echoes NO request input, so it is safe at a
 * production URL. @omega.js/manager's live API check reads it on a real host and
 * the test runner reads it to confirm the emulator's project + mode. A liveness
 * probe is not a test route, so it lives outside the dev-only `test/` folder,
 * whose gate has zero exceptions.
 *
 * An admin alone also reads `edgeKey`: whether this backend holds the brand's edge key and
 * the request brought it, which the manager's edge and testing services ask.
 */
export default async ({ ctx, omega, user }) => {
  const env = instanceEnv(omega);

  // Re-read the test-mode file before reporting `testExtendedMode`: the watch
  // omega.initialize() installs may need half a second, and the runner must see
  // the value as it is now.
  try {
    const projectDir = path.dirname(omega.cwd);
    const data = readTestMode(projectDir, { env });
    applyEnvFromFile(data, { env });
  } catch (e) {
    // Non-fatal: if the file can't be read, fall through to whatever
    // the instance's env already has.
  }

  const response = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    environment: ctx.meta?.environment || 'unknown',
    projectId: omega.config?.cloud?.config?.projectId || env.GCLOUD_PROJECT || 'unknown',
    version: omega.package?.version || 'unknown',
    backendVersion: omega.version || 'unknown',
    testExtendedMode: !!env.TEST_EXTENDED_MODE,
    ...(user.roles.admin && { edgeKey: ctx.request.edgeKey }),
  };

  ctx.log('Health check', response);

  return ctx.respond(response);
};
