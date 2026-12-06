# Product experience engineering

## Purpose

NyaNinja creates and improves complete web products through the existing Operator and Mission Core. Product design is a capability in the same project lifecycle as repository understanding, code changes, build execution, browser inspection and repair. It is not a second website builder, template engine, agent, job queue or project journal.

## Operating loop

1. Discover the actual workspace, project metadata, declared commands and integrity using `workspace_analyze_project`.
2. Discover source-level product evidence using `workspace_analyze_product_experience`: page and route hints, stylesheets, visual assets, reusable CSS tokens, responsive rules, typography, semantics, forms, accessible-name hints, image alternatives, focus states and reduced-motion support.
3. Form a task-specific product brief from the user's goal, audience, content and constraints. The model chooses the visual direction; deterministic discovery does not prescribe a framework, template, palette, page structure or component library.
4. Inspect the relevant source and existing project conventions before editing. Implement real navigation, state, forms and requested product flows rather than a static mockup.
5. Run `project_build` against the exact durable workspace snapshot. The existing build adapter captures a content-addressed artifact and opens the signed artifact in the existing Browser Run.
6. Browser Run records runtime errors, resource failures, screenshot evidence, DOM semantics and responsive layout observations at representative phone, tablet and desktop viewports.
7. The same agent turn receives the exact artifact digest, screenshot and diagnostics. It should review visible design quality, resolve concrete issues, test task-specific interactions and rebuild after meaningful changes.

## Evidence semantics

- Product source inspection is deterministic and SHA-256-bound. It is source evidence, not proof of rendered behavior.
- Browser viewport observations report `no_overflow_observed`, `issues_found` or `inconclusive`. A lack of horizontal overflow is not a general responsive-design pass.
- The accessibility scan reports `no_obvious_issues`, `issues_found` or `inconclusive`. It is a bounded semantic heuristic, not WCAG conformance or an accessibility certification.
- Visual quality remains a model-reviewed judgment grounded in the screenshot and project brief. The system does not manufacture a numeric aesthetic score.
- Browser rendering is not proof that every route or interaction works. Task-specific flows require real browser interaction evidence; missing evidence remains `not_run` or `inconclusive`.
- Build, artifact, browser, asset, gameplay and deployment states remain separate. A screenshot or successful build alone never means the product is complete.

## Deliberate boundaries and next integrations

The current binary project-asset store and generation tools were originally game-oriented. Web-product work must not invent game-object bindings or disguise game asset receipts as general web asset proof. A generic product-asset contract should reuse the existing project-owned content-addressed storage and authorization boundary, while keeping game-specific animation and object bindings optional and explicit.

The current viewport audit uses representative standard viewports. It does not infer every device, browser, route or interaction from source metadata. Future improvements should derive additional probes from observed CSS breakpoints, route inventory and user journeys, and persist the resulting evidence through the existing project journal and proof protocol.

No source-level count, heuristic or model statement may override actual build/browser evidence or the project's existing security and approval policies.
