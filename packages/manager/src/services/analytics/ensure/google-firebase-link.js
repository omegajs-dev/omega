/**
 * Ensure the GA4 property is linked to the brand's Firebase project, and rename
 * the stream Firebase auto-creates on linking, whose id a run that links saves.
 *
 * A property holds at most one link and a project links to at most one property,
 * so a project linked to the WRONG property is unlinked there and linked here.
 * GA holds a just-deleted link for a moment, so the run waits for the property.
 * A link may store the project NUMBER rather than the ID, and
 * cloud.config.messagingSenderId IS that number.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { finishWith } = require('../../../lib/run-gates.js');
const { writeWhenReady, GOOGLE_LIMIT_MS } = require('../../../lib/write-when-ready.js');

const MEASUREMENT_ID_PATH = 'cloud.config.measurementId';

module.exports = async function ensureGoogleFirebaseLink(context) {
  const { analyticsApi: api, propertyId, brandConfig } = context;

  // Same derivation as the cloud service, ONE home: the client web
  // config names the project
  const projectId = brandConfig.cloud?.config?.projectId;

  if (brandConfig.cloud?.shared === true) {
    console.log(chalk.dim('      ⊘ Shared Firebase project: the link belongs to its owning brand'));
    return;
  }

  if (!projectId) {
    console.log(chalk.dim('      ⊘ No cloud.config.projectId configured: nothing to link'));
    return;
  }

  // Links can reference the project by ID or number
  const projectNumber = brandConfig.cloud?.config?.messagingSenderId || null;
  const isOurProject = (linkedProject) => linkedProject === projectId
    || (projectNumber && linkedProject === projectNumber);

  // === READ: the configured property's link ===
  const links = await api.listFirebaseLinks(propertyId);

  if (links.length > 0) {
    const linkedProject = (links[0].project || '').replace('projects/', '');

    // The property belongs to another project: that's not ours to break
    if (!isOurProject(linkedProject)) {
      console.log(`      ${chalk.yellow('⚠')} GA property ${chalk.cyan(propertyId)} is linked to a DIFFERENT Firebase project: ${chalk.cyan(linkedProject)}`);
      console.log(`      ${chalk.dim('→')} Unlink it in GA Admin (or fix analytics.providers.google.propertyId), then rerun`);
      return { status: 'warned', reason: `the GA property is linked to a different Firebase project (${linkedProject})`, output: { firebaseLink: { error: `property linked to different project: ${linkedProject}` } } };
    }

    console.log(`      ${chalk.green('✓')} GA property linked to this Firebase project`);
    await normalizeFirebaseStream(context, projectId);
  } else {
    if (!await linkProperty(context, projectId, isOurProject)) return;

    // The Firebase app has this id only now, and the cloud service has saved its settings
    // already. On every other run that service reads the id from Firebase itself
    const stream = await normalizeFirebaseStream(context, projectId);
    const measurementId = stream?.webStreamData?.measurementId;
    if (measurementId && measurementId !== brandConfig.cloud.config.measurementId) {
      writeBrandConfig(context, { [MEASUREMENT_ID_PATH]: measurementId });
    }
  }

  return { output: { firebaseLink: { propertyId, linked: true } } };
};

/** GA's answer while a just-deleted link still holds the property. */
function isLinkNotReady(error) {
  return error.message.includes('Precondition') || error.message.includes('already linked');
}

/**
 * Link the property to the project, once a link of the project to another property is gone.
 *
 * @param {object} context - Handler context
 * @param {string} projectId - The brand's Firebase project
 * @param {Function} isOurProject - (id or number) => whether a link names that project
 * @returns {Promise<boolean>} Whether it is linked now
 */
async function linkProperty(context, projectId, isOurProject) {
  const { analyticsApi: api, propertyId, options = {} } = context;

  console.log(`      ${chalk.dim('→')} No link on property ${chalk.cyan(propertyId)}, searching all GA properties...`);
  const elsewhere = await findExistingLink(api, isOurProject, propertyId);

  if (elsewhere) {
    const unlinked = await change(context, {
      what: `unlink the Firebase project ${projectId} from the wrong GA property ${elsewhere.propertyId}`,
      write: () => api.deleteFirebaseLink(elsewhere.propertyId, elsewhere.linkId),
    });
    if (!unlinked && !options.dryRun) return false;
  }

  const linked = await change(context, {
    what: `link the GA property ${propertyId} to the Firebase project ${projectId}`,
    write: () => writeWhenReady(() => api.createFirebaseLink(propertyId, projectId), {
      options,
      waits: isLinkNotReady,
      message: 'Waiting for GA to release the previous Firebase link',
      limitMs: GOOGLE_LIMIT_MS,
    }),
    known: (error) => (isLinkNotReady(error) ? `Google still holds the old Firebase link; ${finishWith('analytics')}` : undefined),
  });
  return Boolean(linked);
}

/**
 * Search every accessible account/property for a FirebaseLink pointing at
 * our project (skipping the target property, already known to be linkless).
 *
 * @returns {Object|null} - { propertyId, linkId } or null
 */
async function findExistingLink(api, isOurProject, targetPropertyId) {
  const accounts = await api.listAccounts();

  for (const account of accounts) {
    const properties = await api.listProperties(account.name.replace('accounts/', ''));

    for (const property of properties) {
      const propId = property.name.replace('properties/', '');
      if (propId === targetPropertyId) {
        continue;
      }

      const links = await api.listFirebaseLinks(propId);
      const ours = links.find((link) => isOurProject((link.project || '').replace('projects/', '')));
      if (ours) {
        console.log(`      ${chalk.dim('→')} Found: linked to property ${chalk.cyan(propId)} (${property.displayName})`);
        return { propertyId: propId, linkId: ours.name.split('/').pop() };
      }
    }
  }

  return null;
}

/**
 * Normalize the stream Firebase auto-creates when linking: rename "Web App"
 * to "{Brand} - Firebase" and set the URI when missing. Diff-gated; a
 * correct stream is untouched.
 *
 * @returns {Promise<Object|undefined>} The stream as GA listed it, nothing when there is none
 */
async function normalizeFirebaseStream(context, projectId) {
  const { analyticsApi: api, propertyId, brandConfig } = context;
  const streams = await api.listDataStreams(propertyId);
  const expectedName = `${brandConfig.brand.name} - Firebase`;

  const stream = streams.find((s) => {
    const uri = s.webStreamData?.defaultUri || '';
    return s.displayName === 'Web App'
      || s.displayName === expectedName
      || uri.includes('.firebaseapp.com')
      || uri.includes('.web.app');
  });
  if (!stream) return;

  const updates = {};
  const updateMaskFields = [];
  if (stream.displayName !== expectedName) {
    updates.displayName = expectedName;
    updateMaskFields.push('displayName');
  }
  if (!stream.webStreamData?.defaultUri) {
    updates.webStreamData = { defaultUri: `https://${projectId}.firebaseapp.com` };
    updateMaskFields.push('webStreamData.defaultUri');
  }
  if (updateMaskFields.length > 0) {
    await change(context, {
      what: `set the ${updateMaskFields.join(' and ')} of the stream Firebase made ("${expectedName}")`,
      write: () => api.updateDataStream(propertyId, stream.name.split('/').pop(), updates, updateMaskFields),
    });
  }

  return stream;
}
