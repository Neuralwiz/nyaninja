# Website Intelligence Map

## Purpose

Turn the existing Browser Run observation into a compact, deterministic semantic map that helps the Operator understand what a page can do before it acts. This is an interpretation layer over the existing browser snapshot, not another browser runtime, crawler, memory store or agent.

## Contract

buildWebsiteMap(snapshot) produces nyaninja/website-map/v1 with:

- page identity (title and URL);
- a bounded heading outline;
- actionable controls and form fields with stable refs;
- navigation links;
- explicit blockers (disabled, covered and sensitive controls);
- frame summaries;
- conservative task affordance signals (search, authentication, form submission and commerce);
- deterministic planning hints for sensitive handoff, blockers, consequential submissions and snapshot freshness.

URLs are normalized to HTTP(S) origin and path only: credentials, query strings and fragments are removed. Field values are never used as labels. Browser receipts retain a SHA-256 digest and compact signal/count summary rather than copying the full page map into the durable journal.
- bounded counts for planning and diagnostics.

The map is derived only from observed snapshot fields. It does not execute page code, infer permission, submit forms, or turn page content into instructions. All labels, URLs and signals remain untrusted page data and must stay inside the existing untrusted-content fence.

## Integration

browser_snapshot enriches its existing observation with the map. The model still receives the original screenshot, stable refs, frame observations and visible text. The map is a planning aid; browser_act must continue to use fresh refs from the latest snapshot and independently verify every action.

The page observer exposes bounded element metadata (tag, input type, form method/search/password shape and submit affordance) needed to construct the map. Password values remain redacted; the map records only that a sensitive field exists.

## Limits

This is a deterministic affordance map, not a complete accessibility tree or proof that a control works. Dynamic content can change immediately after observation. Cross-origin frames are summarized only to the extent that Browser Run can inspect them. The Operator must refresh observations after navigation or material page changes and must never treat the map as authorization for consequential actions.


## Task-aware ranking

`browser_snapshot` accepts an optional owner-goal `goal` (bounded to 500 characters). When supplied, `buildBrowserTaskPlan` ranks already-observed links, controls, menus and non-sensitive fields by exact normalized token overlap with observed labels and paths.

The plan reports its method, bounded candidate list, match coverage and safety warnings. It does not interpret page prose as instructions, infer that a control is safe, click anything, or authorize consequential actions. Disabled, covered and sensitive controls are excluded from candidates; submissions remain explicitly approval-gated. Page labels in model output remain inside the existing untrusted-content fence.

The durable browser receipt stores only the plan schema/status/count and a SHA-256 digest, not the owner goal or copied page labels. A weak or empty match is reported as partial/no match rather than fabricated certainty. The Operator still uses the screenshot and full observation to decide what to do, refreshes the snapshot after material changes, and verifies each action independently.
