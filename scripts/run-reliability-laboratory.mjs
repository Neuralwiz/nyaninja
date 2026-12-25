#!/usr/bin/env node
import { runReliabilityLaboratory } from '../src/core/reliability-laboratory.mjs';

const report = await runReliabilityLaboratory();
console.log(JSON.stringify(report, null, 2));
if (report.status !== 'passed') process.exit(1);
