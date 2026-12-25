/**
 * Ensure project identity: the GCP display name matches the brand and a web
 * app named 'Web App' exists.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');

const WEB_APP_NAME = 'Web App';

module.exports = async function ensureProjectSettings(context) {
  const { firebaseApi: api, brandConfig, projectId } = context;
  const brandName = brandConfig.brand?.name;

  // === Project display name ===
  const gcpProject = await api.getGcpProject(projectId);

  if (gcpProject?.displayName === brandName) {
    console.log(`      ${chalk.green('✓')} Project name: ${chalk.cyan(brandName)}`);
  } else {
    await change(context, {
      what: `rename the project from ${gcpProject?.displayName || '(unknown)'} to ${brandName}`,
      write: () => api.updateProjectName(projectId, brandName),
    });
  }

  // === Web app ===
  const [app] = await api.listWebApps(projectId);

  if (app?.displayName === WEB_APP_NAME) {
    console.log(`      ${chalk.green('✓')} Web app: ${chalk.cyan(WEB_APP_NAME)}`);
  } else if (app) {
    await change(context, {
      what: `rename the web app from ${app.displayName} to ${WEB_APP_NAME}`,
      write: () => api.updateWebAppDisplayName(projectId, app.appId, WEB_APP_NAME),
    });
  } else {
    await change(context, {
      what: `create web app "${WEB_APP_NAME}"`,
      write: () => api.createWebApp(projectId, WEB_APP_NAME),
    });
  }
};
