---
layout: blueprint/blog/index
permalink: "/blog{% if pagination.pageNumber > 0 %}/page/{{ pagination.pageNumber | plus: 1 }}{% endif %}.html"

# Eleventy pagination over the posts collection — replaces jekyll-paginate-v2
# (per_page 6 and the page/:num.html path mirror Jekyll pagination
# config). Layouts consume it through the engine's Jekyll `paginator` compat.
# generatePageOnEmptyData keeps /blog alive (empty state) for post-less brands.
pagination:
  data: collections.posts
  size: 6
  generatePageOnEmptyData: true

# NO eleventyExcludeFromCollections here, unlike every other paginated default:
# /blog belongs in sitemap.xml, and Eleventy adds only page 0 of a paginated
# template to collections, so /blog/page/N stays out. The whole rule:
# @omega.js/manager/docs/web/index.md, the listing exemption.
---
