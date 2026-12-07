// About window renderer entry.
import omega from '@omega.js/desktop/renderer';

// The parent company under the product name, when the loader's company.credit
// says there is one to name.
function showParentCompany(config) {
  const company = config.company;
  if (!company.credit) return;

  const line = document.getElementById('about-company');

  if (company.url) {
    const link = document.createElement('a');
    link.href = company.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = company.name;
    line.append('by ', link);
  } else {
    line.textContent = `by ${company.name}`;
  }

  line.hidden = false;
}

omega.initialize()
  .then(() => {
    const { logger, config } = omega;

    showParentCompany(config);

    logger.log('About window initialized!');
  });
