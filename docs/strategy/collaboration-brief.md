# NyaNinja — technical collaboration brief

**A research and engineering collaboration proposal**  
**Focus:** autonomous engineering for real software projects, beginning with games  
**Project:** [Neuralwiz/nyaninja](https://github.com/Neuralwiz/nyaninja)

## The question we are investigating

Can an AI engineering system do more than generate plausible code—can it understand an unfamiliar project, inspect its real runtime behaviour, diagnose a reproducible problem, create a bounded change and prove independently that the exact result is better?

NyaNinja is being developed to investigate that question as one integrated Operator with controlled tools, persistent project context, isolated execution and source-bound evidence.

We are not claiming that this general capability has already been achieved. The purpose of collaboration is to test it rigorously on real projects and improve it where it fails.

## Why start with games?

Games expose several difficult engineering dimensions at once:

- source code, assets and build configuration must work together;
- runtime behaviour can differ from what source inspection suggests;
- player input, timing, collisions, progression and feedback matter;
- visual and experiential quality cannot be reduced to a successful compile;
- regressions can appear in systems that were not directly edited.

A successful, repeatable game-engineering loop would provide a demanding proving ground for broader autonomous software engineering.

## What exists today

The repository contains a Worker-backed Operator and project workspace, Browser Run and runtime-observation capabilities, game-specific gameplay/evaluation components, a Playwright proof workflow, a sandboxed model-generated self-repair proof for a narrow non-game defect, and a growing Mission/evidence lifecycle.

These components have different maturity levels. The current browser proof validates a controlled fixture and its evaluator path; the model-generated self-repair proof validates a separate narrow repair scenario. Their full combination on a model-repaired game and unfamiliar external projects is still an open engineering goal.

See the [current repository](https://github.com/Neuralwiz/nyaninja), [benchmark protocol](../experiments/autonomous-game-engineering-benchmark.md) and [mission/collaboration charter](mission-and-collaboration-charter.md).

## A concrete first collaboration

We propose one bounded technical evaluation with a game studio, engine/tooling team, research group or experienced independent engineer.

**Partner contributes**
- one game project or isolated reproduction target they are authorized to share;
- a short description of the intended behaviour and constraints;
- optionally, hidden acceptance checks or a reviewer who can assess gameplay quality;
- a technical contact for one scope and results review.

**NyaNinja work**
1. Pin and inspect the agreed source revision.
2. Report discovered structure, supported execution paths and limitations.
3. Establish and reproduce a baseline issue where possible.
4. Attempt a bounded candidate change only within the agreed permissions.
5. Run the exact candidate and independent checks.
6. Deliver a reviewable evidence package, including failures and unknowns.

**Joint review**
- Was the issue real and relevant?
- Did the system discover it without being told where it was?
- Was the change genuinely generated and applied by the stated system?
- Did the exact runtime behave better?
- Were regressions and unsupported cases checked?
- What should be improved in the next experiment?

A useful first result may be a clear failure analysis rather than a successful repair. Both are valuable if the evidence is honest.

## Safeguards and boundaries

- No repository is inspected or executed without explicit permission and agreed scope.
- Source revision, execution environment and retention period are agreed before work.
- Private source, credentials, personal data and partner findings are not published.
- No changes are made to a partner's default branch; candidate work stays isolated and reviewable.
- Manual interventions, model versions, retries and limitations are disclosed.
- No partner endorsement, performance claim or public case study is implied without written approval.
- Code ownership, licensing, confidentiality, publication and any commercial terms are agreed before contributions or sensitive disclosure. This brief itself grants no rights and creates no exclusivity.

## What we are looking for

We are interested in people who can challenge the system constructively: game engineers, technical directors, engine specialists, AI/systems researchers, applied research groups and independent reviewers.

The first ask is intentionally small:

**Help us choose one meaningful, permissioned game-engineering challenge and independently judge the evidence.**

If that experiment is useful, we can decide together whether a deeper technical, research or strategic collaboration makes sense.

## Contact and next step

Open a technical discussion through the [NyaNinja repository](https://github.com/Neuralwiz/nyaninja). A first conversation should focus on one project, one challenge, the permitted test environment and what would count as convincing evidence.
