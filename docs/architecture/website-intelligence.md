# Website Intelligence Map

## Purpose

Turn the existing Browser Run observation into a compact, deterministic semantic map that helps the Operator understand what a page can do before it acts. This is an interpretation layer over the existing browser snapshot, not another browser runtime, crawler, memory store or agent.

## Contract

buildWebsiteMap(snapshot) produces nyaninja/website-map/v1 with:

- page identity (title and URL) plus observation coverage (observed/total nodes and truncation state);
- a bounded heading outline and semantic landmarks (navigation, main, header, footer, dialogs and form regions);
- actionable controls and form fields with stable refs, viewport bounding boxes, expansion state, popup type, controlled-region IDs and selected/current state;\n- menus, dialogs and grouped forms that link field refs to their submit controls and summarize required, invalid and sensitive field counts;
- navigation links;
- explicit blockers (disabled, covered and sensitive controls);
- frame summaries;
- conservative task affordance signals (search, authentication, form submission and commerce);
- deterministic planning hints for sensitive handoff, blockers, consequential submissions and snapshot freshness.

URLs are normalized to HTTP(S) origin and path only: credentials, query strings and fragments are removed. Field values are never used as labels. Browser receipts retain a SHA-256 digest and compact signal/count summary rather than copying the full page map into the durable journal.
- bounded counts for planning and diagnostics.

When the snapshot is truncated, the map says so explicitly and adds a planning hint to expand the observation before making completeness claims. Bounding boxes are viewport CSS-pixel coordinates, not click authorization.\n\nThe map is derived only from observed snapshot fields. It does not execute page code, infer permission, submit forms, or turn page content into instructions. All labels, URLs and signals remain untrusted page data and must stay inside the existing untrusted-content fence.

## Integration

browser_snapshot enriches its existing observation with the map. The model still receives the original screenshot, stable refs, frame observations and visible text. The map is a planning aid; browser_act must continue to use fresh refs from the latest snapshot and independently verify every action.

The page observer exposes bounded element metadata (tag, input type, form method/search/password shape and submit affordance) needed to construct the map. Password values remain redacted; the map records only that a sensitive field exists.

## Limits

This is a deterministic semantic/spatial affordance map, not a complete accessibility tree or proof that a control works. Region labels are limited to explicit accessible labels, titles or legends; form grouping uses an ephemeral per-document form reference and never captures field values. Dynamic content can change immediately after observation. Cross-origin frames are summarized only to the extent that Browser Run can inspect them. The Operator must refresh observations after navigation or material page changes and must never treat the map as authorization for consequential actions.
