/**
 * The page half of the admin calendar suites: the page's own three parts wired
 * as `index.js` wires them, over campaigns handed in where the page would
 * subscribe to Firestore, and the editor filled and saved as an admin does.
 */
import '../../../themes/bootstrap/_theme.js';
import CalendarCore from '../../../core/js/pages/admin/calendar/calendar-core.js';
import CalendarRenderer from '../../../core/js/pages/admin/calendar/calendar-renderer.js';
import CalendarEvents from '../../../core/js/pages/admin/calendar/calendar-events.js';

let events = null;

/** Stand the calendar up over these campaigns and draw it. */
export function boot(campaigns = []) {
  const core = new CalendarCore();
  const renderer = new CalendarRenderer(core);
  events = new CalendarEvents(core);

  core.setRenderer(renderer);
  core.setEventsManager(events);
  campaigns.forEach((campaign) => core.campaigns.set(campaign.id, campaign));
  renderer.render();
}

/**
 * Open the editor on a new campaign, fill it, tick one provider box and save.
 * @param {Object<string, string>} filled - field name to what is typed in it
 * @param {string} box - the id of the box to tick
 */
export function saveCampaign({ date, time, ...filled }, box) {
  events.openCreateModal(date, time);

  const $form = document.getElementById('campaign-editor-form');
  Object.entries(filled).forEach(([name, value]) => { $form.querySelector(`[name="${name}"]`).value = value; });
  document.getElementById(box).click();
  document.getElementById('btn-save-campaign').click();
}
