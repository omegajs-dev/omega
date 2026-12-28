// The test accounts in the website's dev palette: the seed's list to switch to with one click,
// "Reset to seed", and the wait for a backend that is still starting. The website has them
// alone: every other target signs in on the website, and so picks its account here.
// Development only, as dev-palette.js, which hands them to the core.

// Libraries
import { resolvedBrandHost } from '@omega.js/client/modules/brand-host.js';
import { devButton, devSection } from '__main_assets__/js/core/dev-palette-core.js';

// Deterministic seeded password (emulator-only accounts, public by design)
const TEST_PASSWORD = 'omega-test-password';

// How long the palette waits before asking the emulator for the roster again.
// Gentle on purpose: an emulator boot takes seconds, and this is a
// background poll on a surface nobody is staring at.
const ROSTER_RETRY_MS = 2000;

export const ACCOUNT_STYLES = `
.omega-devbar__starting {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.625rem;
  font-size: 0.78125rem;
  color: var(--omega-ink-muted, #6d6d6c);
  background: var(--omega-surface-2, #ececeb);
  border: 1px solid var(--omega-line, #e8e8e6);
  border-radius: 8px;
}
.omega-devbar__starting[hidden] { display: none; }
.omega-devbar__spinner {
  flex: none;
  width: 0.875rem;
  height: 0.875rem;
  border: 2px solid var(--omega-line-strong, #d8d8d5);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: omega-devbar-spin 700ms linear infinite;
}
@keyframes omega-devbar-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .omega-devbar__spinner { animation: none; }
}
.omega-devbar__note { font-size: 0.6875rem; color: var(--omega-ink-faint, #a1a19e); }
`;

/**
 * The brand's persona email domain, from the same `resolvedBrandHost` the seeder
 * runs. A BRAND fact, not an instance one: every instance shares the backend the
 * seeder ran against, so an admin instance that read its own url would ask for
 * an account nothing ever seeded.
 * @param {object} config - the page's resolved config.
 * @returns {string}
 */
function personaDomain(config) {
  return resolvedBrandHost(config) || window.location.hostname;
}

/**
 * Is this the email of a seeded persona? Only those may be reset: the reset
 * route deletes and recreates the account, so it refuses anything else anyway.
 * @param {string} email
 * @returns {boolean}
 */
function isPersona(email) {
  return (email || '').startsWith('_test.');
}

/**
 * What stands under "Switch account" on the website: the seed's accounts, then
 * "Reset to seed". What goes with them it adds to the panel by itself: the waiting state
 * under the head, a failed call beside who is signed in, and a note at the foot.
 * @param {object} omega - the page's runtime instance.
 * @param {HTMLElement} panel - the palette's, on the page, with all else in it.
 * @returns {Node[]}
 */
export function buildAccounts(omega, panel) {
  const doc = document;
  const domain = personaDomain(omega.config);

  // The waiting state: a dev page routinely loads before the emulator has booted,
  // so this shows for as long as the roster is unreachable. It MOVES, since a
  // waiting surface never shows bare text (docs/shared/theming.md).
  const starting = doc.createElement('div');
  starting.className = 'omega-devbar__starting';
  starting.hidden = true;
  starting.setAttribute('role', 'status');
  const spinner = doc.createElement('span');
  spinner.className = 'omega-devbar__spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const startingNote = doc.createElement('span');
  startingNote.textContent = 'Backend starting…';
  starting.append(spinner, startingNote);
  panel.querySelector('.omega-devbar__head').after(starting);

  const note = doc.createElement('p');
  note.className = 'omega-devbar__note';
  note.textContent = `Personas are seeded by the backend emulator (npm start at the brand root) against ${domain}; they all use the shared test password.`;
  panel.append(note);

  // A line of its own in the readout: with no emulator up the roster fetch fails first and
  // auth answers "Signed out" a moment later, which would land on top of the explanation.
  const failure = doc.createElement('span');
  panel.querySelector('.omega-devbar__who').append(failure);
  const report = (error) => {
    failure.textContent = `\n✕ ${error.message.replace(/\.$/, '')}. Is the backend emulator running? (npm start at the brand root)`;
  };

  // Sign in as a seeded account, its reset first when asked. The pressed control stays
  // busy until the page is gone, and is ready again after a failure.
  const signInAs = async (control, email, { reset }) => {
    control.dataset.busy = 'true';

    try {
      // The reset recreates the auth user, which kills this session: the same persona
      // signs straight back in
      if (reset) {
        await omega.request('/omega/test/reset-account', { method: 'POST' });
      }

      await omega.auth.signInWithEmailAndPassword(email, TEST_PASSWORD);
      window.location.reload();
    } catch (error) {
      control.dataset.busy = 'false';
      report(error);
    }
  };

  // Persona switcher: one dropdown, so the list can grow. The placeholder shows
  // when you are signed in as anybody but a persona. The list is the SEED's: it
  // arrives from the emulator below, and the palette keeps no copy of it.
  const personaSelect = doc.createElement('select');
  personaSelect.className = 'omega-devbar__select';
  personaSelect.setAttribute('aria-label', 'Switch account');
  const placeholder = doc.createElement('option');
  placeholder.value = '';
  placeholder.disabled = true;
  // Explicitly selected: the browser's initial-selection skips disabled
  // options, which would show the first PERSONA before auth has settled.
  placeholder.selected = true;
  placeholder.textContent = 'Switch account…';
  personaSelect.appendChild(placeholder);
  personaSelect.addEventListener('change', () => {
    const localpart = personaSelect.value;
    if (!localpart) {
      return;
    }

    signInAs(personaSelect, `${localpart}@${domain}`, { reset: false });
  });

  // The roster the dropdown offers, as the backend handed it over. Held onto
  // because the dropdown reads as STATE too: the option that matches the
  // signed-in persona is the selected one, and auth can settle before or after
  // the roster lands.
  let personas = [];

  // The address the panel shows, from the account it heard last
  let shownEmail = null;

  const syncSelection = () => {
    const localpart = (shownEmail || '').split('@')[0];
    personaSelect.value = personas.some((persona) => persona.localpart === localpart) ? localpart : '';
  };

  // The seed owns the list (`palette` in the backend's static and flows accounts),
  // with no fallback: a roster the emulator cannot answer leaves the placeholder.
  // `auth: false`: the roster is read before anybody signs in.
  const loadPersonas = async () => {
    try {
      const roster = await omega.request('/omega/test/roster', { auth: false });
      personas = roster?.personas || [];

      personas.forEach((persona) => {
        const option = doc.createElement('option');
        option.value = persona.localpart;
        option.textContent = persona.label;
        option.title = `${persona.localpart}@${domain}`;
        personaSelect.appendChild(option);
      });

      syncSelection();

      // An attempt that lands after one that did not clears what the waiting
      // state put on screen: the emulator is up, so both the indicator and the
      // "is it running?" explanation are stale.
      if (!starting.hidden) {
        starting.hidden = true;
        failure.textContent = '';
      }
    } catch (error) {
      report(error);
      starting.hidden = false;

      // Retry until the emulator answers, so the page fills itself in without a
      // reload. One attempt at a time, never an interval: a slow answer would
      // stack fetches. Through `window`, the seam the test harness owns.
      window.setTimeout(loadPersonas, ROSTER_RETRY_MS);
    }
  };

  // Reset to seed: ONE control on the account you are signed in as.
  // A journey mutates its persona; this puts it back to the shape the backend
  // seeded, user doc and purchase record alike, without an emulator reboot.
  // Only personas can be reset, so it stays hidden for anybody else.
  const resetButton = devButton(doc, 'Reset to seed');
  resetButton.hidden = true;
  resetButton.addEventListener('click', async () => {
    const { email } = await omega.auth.getUser();
    if (!email) {
      return;
    }

    signInAs(resetButton, email, { reset: true });
  });

  // The dropdown fills in when the emulator answers, which is the only place the list exists
  loadPersonas();

  // The dropdown reads as state, not just a menu: it shows the persona you are actually
  // signed in as, and falls back to the placeholder for anybody else (a real account,
  // signed out, a persona the seed does not offer)
  omega.auth.listen(({ user }) => {
    shownEmail = user.email;
    resetButton.hidden = !isPersona(shownEmail);
    syncSelection();
  });

  return [devSection(doc, 'personas', 'Switch account', personaSelect), resetButton];
}
