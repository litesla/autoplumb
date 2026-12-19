import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadProductIds, makeSitemaps } from './generate-sitemap.mjs';

test('collects only product IDs and deduplicates', async () => {
  const ids = await loadProductIds(async (url, init) => {
    assert.equal(init.method, 'POST');
    const query = JSON.parse(init.body).structuredQuery;
    assert.deepEqual(query.select.fields, [{ fieldPath: '__name__' }]);
    const parent = url.split('/v1/')[1].split(':runQuery')[0];
    return { ok: true, json: async () => [
      { document: { name: parent + '/products/b' } },
      { document: { name: parent + '/products/a' } },
      { document: { name: parent + '/products/a' } }, { readTime: 'now' },
    ] };
  });
  assert.deepEqual(ids, ['a', 'b']);
});
test('does not replace a good sitemap on failure or empty catalog', async () => {
  await assert.rejects(loadProductIds(async () => ({ ok: false, status: 429 })));
  await assert.rejects(loadProductIds(async () => ({ ok: true, json: async () => [] })));
});
test('includes page URLs, safely encodes IDs, and deduplicates', () => {
  const xml = makeSitemaps(['a&b', 'a&b', 'x y']).get('sitemap.xml');
  assert.equal((xml.match(/<loc>/g) || []).length, 4);
  assert.match(xml, /\/product\/a%26b/);
  assert.match(xml, /\/product\/x%20y/);
  assert.match(xml, /\/blog<\/loc>/);
});
test('splits larger catalog into a sitemap index without losing entries', () => {
  const ids = Array.from({ length: 51000 }, (_, i) => 'id' + i);
  const result = makeSitemaps(ids);
  assert.equal(result.size, 4);
  assert.match(result.get('sitemap.xml'), /<sitemapindex/);
  const count = [...result].filter(([k]) => k !== 'sitemap.xml')
    .reduce((n, [, xml]) => n + (xml.match(/<loc>/g) || []).length, 0);
  assert.equal(count, ids.length + 2);
});
