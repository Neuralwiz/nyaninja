#!/usr/bin/env node
import { runProjectSingularExperiment } from '../src/core/singular-experiment.mjs';

const experiment = runProjectSingularExperiment();
process.stdout.write(JSON.stringify(experiment, null, 2) + '\n');
if (experiment.benchmark.summary.verifiedSuccess !== experiment.benchmark.summary.taskCount) process.exit(1);
if (experiment.hephaestus.selected !== 'isolated_candidate_world') process.exit(1);
if (experiment.capability.status !== 'acquired') process.exit(1);
