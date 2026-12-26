// The DEV panel's page: the dev palette's shared core, alone in a view on top of the app's
// main window (lib/dev-palette.js). The bundle task makes it in a development build alone,
// with the brand's src/integrations/dev-palette in front, which registers its sections as a
// page of the website does.

import omega from '../../renderer.js';
import { createDevPalette } from '__main_assets__/js/core/dev-palette-core.js';

// The page is see-through around what the palette draws, and what it draws fills the view.
// Nothing slides: main gives the view its size at once. The panel starts below the window's
// title strip, where the window's drag region or its own buttons may take a click first.
// A notice of the client's shows at the foot of the open panel, and never over the tab.
const STYLES = `
html { font-size: 16px; }
html, body { background: transparent !important; overflow: hidden; }
.omega-titlebar { display: none !important; }
.omega-devbar-tab:hover { width: 2.75rem; }
.omega-devbar { box-sizing: border-box; width: 100vw; padding-top: 3.25rem; transition: none; }
body > .alert { top: auto !important; bottom: 1rem; }
body:not(:has(> .omega-devbar[data-open="true"])) > .alert { display: none; }
`;

// Main makes the view as large as what it shows, the tab or the panel
function tellMain(open) {
  omega.desktop.ipc.invoke('desktop:dev-palette:open', { open });
}

function followPanel() {
  const $panel = document.querySelector('.omega-devbar');

  new MutationObserver(() => tellMain($panel.dataset.open === 'true'))
    .observe($panel, { attributeFilter: ['data-open'] });
}

// It starts closed. Main may still show the page before it, loaded again with its panel open.
tellMain(false);

// No chat bubble of the brand's: it would sit on the tab
omega.initialize({ inbound: { chat: { providers: { chatsy: { enabled: false } } } } }).then(() => {
  createDevPalette(omega, { styles: STYLES });
  followPanel();
});
