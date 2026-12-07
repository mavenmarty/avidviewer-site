# Tools pages (avidviewer.app/tools/)

One Markdown file per tool. `node build.mjs` puts them on one page, in `order`, with a contents list.
Start each file with a meta comment:

    <!-- {"title": "EPGenius", "order": 10, "summary": "One line for the contents card.", "for": "All devices"} -->

Then `## ` headings for the tool's sections (they become `### ` on the page). Keep provider and network names out:
the page is public to every signed-in account. Files whose name starts with `_` or that aren't .md are skipped.
