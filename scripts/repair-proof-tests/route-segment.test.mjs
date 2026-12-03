import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRouteSegment } from '../../src/repair/fixtures/route-segment.mjs';

test('route segment normalization preserves ordinary slugs', () => {
  assert.equal(normalizeRouteSegment('Hello World'), 'hello-world');
  assert.equal(normalizeRouteSegment(' Mixed   CASE '), 'mixed-case');
});

test('route segment validation rejects empty and whitespace-only values', () => {
  assert.throws(() => normalizeRouteSegment(''), { message: 'INVALID_ROUTE_SEGMENT' });
  assert.throws(() => normalizeRouteSegment('   '), { message: 'INVALID_ROUTE_SEGMENT' });
});

test('route segment validation rejects dot traversal segments', () => {
  assert.throws(() => normalizeRouteSegment('.'), { message: 'INVALID_ROUTE_SEGMENT' });
  assert.throws(() => normalizeRouteSegment('..'), { message: 'INVALID_ROUTE_SEGMENT' });
});

test('route segment validation rejects slash and backslash separators', () => {
  assert.throws(() => normalizeRouteSegment('../admin'), { message: 'INVALID_ROUTE_SEGMENT' });
  assert.throws(() => normalizeRouteSegment('admin/settings'), { message: 'INVALID_ROUTE_SEGMENT' });
  assert.throws(() => normalizeRouteSegment('admin' + String.fromCharCode(92) + 'settings'), { message: 'INVALID_ROUTE_SEGMENT' });
});

test('route segment validation does not over-reject safe dot-prefixed names', () => {
  assert.equal(normalizeRouteSegment('.name'), '.name');
  assert.equal(normalizeRouteSegment('..name'), '..name');
});
