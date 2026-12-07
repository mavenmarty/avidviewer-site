# Tools pages (avidviewer.app/tools/)

One Markdown file per tool. `node build.mjs` puts them on one page, in `order`, with a contents list.
Start each file with a meta comment:

    <!-- {"title": "EPGenius", "order": 10, "summary": "One line for the contents card.", "for": "All devices",
         "benefit": "What it adds to Avid Viewer, one sentence (shown on the card; the build warns without it)."} -->

Start the body with a short intro, then a `## With Avid Viewer` section saying concretely what the tool improves in
Avid Viewer (before/after where it helps). Then `## ` headings for the tool's sections (they become `### ` on the page). Keep provider and network names out:
the page is public to every signed-in account. Files whose name starts with `_` or that aren't .md are skipped.
