# Architecture decisions

## One Operator, capability modules
NyaNinja has one authoritative task/project lifecycle. Research, coding, design, browser work, games, assets and evolution are coordinated capabilities—not competing agents with separate truths or journals.

## Enforcement below the model
The model proposes. Policy authorizes. An execution adapter performs only authorized operations and records what happened. Prompt instructions are not a security boundary.

## Source-bound evidence
Receipts bind source and candidate SHA-256 digests, exact argv, exit codes, execution state and evidence references. Missing evidence is `not_run`, never success. Test, build, runtime, browser and deployment evidence remain distinct.

## Frozen evolution baselines
A candidate starts from a recorded baseline. Candidate write paths are technically allowlisted. Tests, contracts, security policies and workflow gates are protected. Evaluation rules are frozen during an experiment.

## Incremental implementation
Build and test one vertical slice at a time. Avoid placeholder directories, duplicate registries, parallel job engines and broad dependencies until a demonstrated requirement justifies them.
