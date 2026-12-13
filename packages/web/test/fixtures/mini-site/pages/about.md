---
layout: blueprint/index
permalink: /about
# Meta-only frontmatter with NO body: the layout's own composition is the
# page (the content-key guard is exercised in frontmatter-guard.test.js).
# A body would REPLACE that composition: no flag keeps both.
meta:
  title: "About - {{ resolved.config.brand.name }}"
---
