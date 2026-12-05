import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const candidatePath = process.argv[2];
if (!candidatePath) throw new Error('CANDIDATE_PATH_REQUIRED');
const candidate = await import(pathToFileURL(candidatePath).href);
assert.equal(typeof candidate.normalizeRouteSegment, 'function', 'candidate must export normalizeRouteSegment');
assert.equal(candidate.normalizeRouteSegment('Hello World'), 'hello-world', 'normal route segments must normalize');
assert.throws(() => candidate.normalizeRouteSegment('../admin'), /INVALID_ROUTE_SEGMENT/, 'parent traversal must be rejected');
assert.throws(() => candidate.normalizeRouteSegment('.'), /INVALID_ROUTE_SEGMENT/, 'dot segments must be rejected');
assert.throws(() => candidate.normalizeRouteSegment('admin/settings'), /INVALID_ROUTE_SEGMENT/, 'nested paths must be rejected');
process.stdout.write(JSON.stringify({ status: 'passed', assertions: 4 }) + '\n');
