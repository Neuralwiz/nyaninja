# Product experience engineering

## Purpose

NyaNinja creates and improves complete web products through the existing Operator and Mission Core. Product design is a capability in the same project lifecycle as repository understanding, code changes, build execution, browser inspection and repair. It is not a second website builder, template engine, agent, job queue or project journal.

## Operating loop

1. Discover the actual workspace, project metadata, declared commands and integrity using `workspace_analyze_project`.
2. Discover source-level product evidence using `workspace_analyze_product_experience`: page and route hints across HTML, JSX and TSX source, stylesheets, visual assets, reusable CSS tokens, responsive rules, typography, semantics, forms, explicit accessible-name hints and label associations, image alternatives, focus states and reduced-motion support. The same inspection now also returns static design facts (`designSource`) and discovered frontend tools (`frontendTools`). Those facts are not a visual style, template or aesthetic score. Unresolved source colours stay unknown.
3. Form a task-specific product brief from the user's goal, audience, content and constraints. The model chooses the visual direction; deterministic discovery does not prescribe a framework, template, palette, page structure or component library.
4. Inspect the relevant source and existing project conventions before editing. Implement real navigation, state, forms and requested product flows rather than a static mockup.
5. Run `project_build` against the exact durable workspace snapshot. The existing build adapter captures a content-addressed artifact and opens the signed artifact in the existing Browser Run.
6. Browser Run records runtime errors, resource failures, screenshot evidence, DOM semantics and responsive layout observations at representative phone, tablet and desktop widths plus a bounded set of widths immediately below and above breakpoints discovered from the rendered artifact's accessible CSS media rules. It records the discovered thresholds, tested widths and inaccessible stylesheet count; it does not pretend inaccessible or dynamically generated rules were inspected.
7. On a website or web-app turn, the same `project_build` then runs the Product Reality Loop probe against that exact artifact: real create, reload persistence, complete, filter, navigate and delete actions, plus phone and desktop overflow. Failed claims are isolated to source, the judge is self-attacked, and `productReality` returns to the same Operator. See [Product Reality Loop](product-reality-loop.md).
8. The same agent turn receives the exact artifact digest, screenshot, design audit, layered `designQuality`, grounded observations, `designIdentity` and product-reality receipt. It should review visible design quality, resolve concrete issues, repair unproven flows and rebuild after meaningful changes. A local source repair is preferred when a grounded observation isolates the failing element.

## Evidence semantics

- Product source inspection is deterministic and SHA-256-bound. It is source evidence, not proof of rendered behavior.
- Browser viewport observations report `no_overflow_observed`, `issues_found` or `inconclusive`. `no_overflow_observed` is emitted only when every required viewport sample explicitly reports no horizontal overflow; missing/unknown measurements remain `inconclusive`. A separate `responsiveCoverage` value (`observed`, `partial` or `unavailable`) reports whether CSS breakpoint discovery was complete, including inaccessible stylesheets and untested discovered thresholds. A lack of horizontal overflow is not a general responsive-design pass.
- The accessibility scan reports `no_obvious_issues`, `issues_found` or `inconclusive`. It is a bounded semantic heuristic, not WCAG conformance or an accessibility certification.
- Visual quality remains a model-reviewed judgment grounded in the screenshot and project brief. The system does not manufacture a numeric aesthetic score.
- `designQuality` keeps static source analysis, rendered browser measurement, functional verification, accessibility heuristics and aesthetic review as independent layers. A passing layer cannot promote another. Contrast that could not be measured against a solid background stays unknown and is not treated as a pass.
- Design identity is a projection over the existing project, not a second design store. Unknown fields stay unknown. A later revision preserves the previous identity unless the owner asked to change it.
- Reusable design techniques may enter the existing Skill Engine only after independent browser evidence. Finished layouts, unverified model claims and aesthetic scores cannot crystallize a skill.
- Browser rendering is not proof that every route or interaction works. Task-specific flows require real browser interaction evidence; missing evidence remains `not_run` or `inconclusive`. `project_build.productReality` is that interaction evidence for the current note-like product probe. A screenshot-only or build-only mutation cannot pass it.
- Build, artifact, browser, asset, gameplay and deployment states remain separate. A screenshot or successful build alone never means the product is complete.

## Deliberate boundaries and next integrations

The existing project-owned R2 asset store now has explicit `game` and `product` scopes. Product visuals and fonts use the same content-addressed objects, metadata/CAS, workspace hydration and source/build/browser audit, but carry no fabricated game-object binding. `project_asset_upload` stores small supplied product assets (36 KiB decoded payload maximum; larger artwork should use generation); `project_visual_asset_generate` is locked to product scope and generates original raster UI, icon or background assets under the existing durable project asset budget (the current compatibility setting is `GAME_ASSET_BUDGET_USD`; each generation reserves spend before the provider call and reconciles reported usage). Uploading existing bytes is not a paid generation call. Scope is immutable across CAS updates, so a game asset cannot silently become a product asset or vice versa. Game animation bindings and sequence verification remain game-only; the existing game edit tool explicitly refuses product-scoped assets rather than downgrading their scope. Product-specific image editing/variant workflows and broader vector/media formats remain future work.

The viewport audit now combines three representative widths with at most three breakpoint thresholds discovered from the exact rendered artifact's accessible CSSOM, sampling one pixel on each side of each selected threshold. It supports pixel and root-relative `rem`/`em` width conditions, bounds the total probe count, and records the exact widths and any stylesheets the browser could not inspect. This is stronger evidence around real layout transitions, not exhaustive device coverage: container queries, inaccessible cross-origin stylesheets, browser differences, routes and interactions still require their own evidence. The probes are observations of the built artifact, not assumptions inferred from a preferred framework or a fixed breakpoint catalogue.

No source-level count, heuristic or model statement may override actual build/browser evidence or the project's existing security and approval policies.

## Recovered design knowledge

Inspected 2026-12-25 against NyaNinja `9a847af7b2243bb71e72d51c21915ccba9e69953`, Planka `99eb54cdfbaf9853d67f9ad0ec07db67e5f61513` and Ninja `74e0d348326542cc99519e1c717c904483ec071c`.

| Source | Kept | Rejected |
|---|---|---|
| Planka `designgrind.ts`, `design-prov.ts`, `tests/design/` | Static facts, isolation of A/B candidates, unmeasured stays unmeasured | Numeric aesthetic total, mandatory section counts, pixel goldens |
| Planka `designbas.ts`, `tokens.css`, `foton.ts`, `shopify-verktyg.ts` | Token, type, spacing and contrast principles | Fixed photo catalog, SVG prohibition, global mobile overrides, Shopify theme generator |
| Ninja `build-design-measure.mjs`, `build-browser-quality.mjs` | Rendered geometry, unmeasured contrast, WCAG target size | Canned industry profiles and Ninja-product-only audit scripts |
| Ninja `reality-loop.mjs`, `build-filewise.mjs` | Already adapted into Product Reality Loop and isolated source repair | A second reality-loop runtime |
| Ninja `src/shopify-design.mjs` | Not present at the inspected SHA | Not recovered |

NyaUI, `web-design-audit.mjs`, Browser Run at 390/1440 and Adaptive Product Intelligence remain the construction and verification path. Laboratory still uses Browser Run for rendered proof; Chromium, axe-core and Lighthouse are discovered when a project declares them and are not preinstalled in the current Laboratory image.
