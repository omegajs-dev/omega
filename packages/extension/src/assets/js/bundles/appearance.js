/**
 * The look of an extension's page. The page template loads this file in the head, before the
 * stylesheets, so the page is marked light or dark before anything is drawn. It is a file of
 * its own because an extension may run no script written inside a page.
 */
import { followAppearance } from '@omega.js/client/modules/appearance.js';

// The brand's `theme.appearance`, which the build printed on <html>, read before the mark replaces it
const named = document.documentElement.getAttribute('data-bs-theme');

followAppearance(window, () => named);
