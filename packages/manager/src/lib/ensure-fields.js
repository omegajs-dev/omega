/**
 * The custom fields of a mailing list, the one loop of every provider that holds a list:
 * each field @omega.js/backend names is on it with the right type. A field the backend
 * does not name is never touched.
 *
 * No provider changes the type of a field, so one of the wrong type is deleted and made
 * again, inside the one change. A refused field holds back the segments that ask for it.
 */
const chalk = require('chalk').default;

const { change } = require('./change.js');

/**
 * Make each wanted field the list lacks, and make each one of the wrong type again.
 * @param {object} context - Handler context
 * @param {object} spec
 * @param {object[]} spec.wanted - The backend's fields, each `type` in the provider's own word
 * @param {Function} spec.live - () => the fields the list holds, read once more after a change
 * @param {Function} spec.sameAs - (field, held) => whether `held` is the wanted `field`
 * @param {Function} spec.typeOf - (held) => its type, in the provider's own word
 * @param {Function} spec.remove - (held) => the call that deletes it
 * @param {Function} spec.create - (field) => the call that makes it
 * @returns {Promise<object|undefined>} `state.refusedFields`, and warned for a field taken and not listed
 */
async function ensureFields(context, { wanted, live, sameAs, typeOf, remove, create }) {
  const listed = await live();
  const differing = wanted
    .map((field) => ({ field, held: listed.find((one) => sameAs(field, one)) }))
    .filter(({ field, held }) => !held || typeOf(held) !== field.type);

  if (differing.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${wanted.length} custom fields exist`);
    return;
  }

  const made = [];
  const refusedFields = [];
  for (const { field, held } of differing) {
    const label = `${field.display} (${field.name})`;

    const done = await change(context, {
      what: held
        ? `make the custom field ${label} again as ${field.type} (it is ${typeOf(held)})`
        : `create the custom field ${label} as ${field.type}`,
      write: async () => {
        if (held) await remove(held);
        return create(field);
      },
    });
    if (done) made.push(field);
    else if (!context.options?.dryRun) refusedFields.push(field.name);
  }

  const state = refusedFields.length > 0 ? { state: { refusedFields } } : {};
  if (made.length === 0) return state;

  const after = await live();
  const lost = made.filter((field) => !after.some((one) => sameAs(field, one)));
  if (lost.length === 0) return state;

  const reason = `${lost.length} field(s) failed to persist: ${lost.map(({ display }) => display).join(', ')}`;
  console.log(`      ${chalk.yellow('⚠')} ${reason}`);
  return { status: 'warned', reason, ...state };
}

/**
 * The segments the list can take now. One that asks for a field refused earlier in this run
 * waits for it, with a line of its own: made or changed without the field, it is refused too.
 *
 * @param {object} context - Handler context, its `serviceData` holding what ensureFields handed on
 * @param {object[]} segments - The backend's segments that need work
 * @returns {object[]} Those that wait for no field
 */
function segmentsToWrite({ serviceData }, segments) {
  const { refusedFields = [] } = serviceData;

  return segments.filter(({ display, name, conditions }) => {
    const awaited = refusedFields.filter((field) => conditions.some((condition) => condition.field === field));
    if (awaited.length === 0) return true;

    console.log(`      ${chalk.dim(`⊘ ${display} (${name}) waits for the refused field ${awaited.join(', ')}`)}`);
    return false;
  });
}

module.exports = { ensureFields, segmentsToWrite };
