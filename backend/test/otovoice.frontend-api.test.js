import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// api.js imports the browser axios instance (import.meta.env), so load only its pure helpers.
const src = readFileSync(new URL('../../frontend/src/otovoice/api.js', import.meta.url), 'utf8');
const helpers = src.slice(src.indexOf('export function asArray'), src.indexOf('export async function getOverview')).replaceAll('export ', '');
const base = (src.match(/const BASE = "([^"]+)"/) || [])[1];
const { asArray, asObject } = await import('data:text/javascript,' + encodeURIComponent(helpers + '\nexport { asArray, asObject };'));

test('otovoice frontend calls the /api/otovoice prefix', () => {
  assert.equal(base, '/api/otovoice');
});

test('asArray normalizes arrays, wrapped lists and non-JSON responses', () => {
  assert.deepEqual(asArray([1, 2]), [1, 2]);
  assert.deepEqual(asArray({ items: [1] }), [1]);
  assert.deepEqual(asArray({ data: [2] }), [2]);
  assert.deepEqual(asArray({ agents: [3] }, 'agents'), [3]);
  assert.deepEqual(asArray({ calls: [4] }, 'calls'), [4]);
  assert.deepEqual(asArray('<!doctype html>'), []);
  assert.deepEqual(asArray({ error: 'Integration not found' }), []);
  assert.deepEqual(asArray(null), []);
  assert.deepEqual(asArray(undefined), []);
});

test('asObject rejects arrays, strings and null', () => {
  assert.deepEqual(asObject({ a: 1 }), { a: 1 });
  assert.deepEqual(asObject('<!doctype html>'), {});
  assert.deepEqual(asObject([1]), {});
  assert.deepEqual(asObject(null), {});
});
