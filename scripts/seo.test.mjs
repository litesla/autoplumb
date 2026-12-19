import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProductStructuredData, publicImageUrl } from '../src/lib/seo.ts';

const product = { id: 'test-123', name: 'Тестова деталь', price: 125.5, stock: 3, image: '/images/part.jpg' };

test('Product markup uses actual price, currency, URL and stock', () => {
  const data = buildProductStructuredData(product);
  assert.equal(data['@type'], 'Product');
  assert.equal(data.url, 'https://autoplamb.netlify.app/product/test-123');
  assert.equal(data.offers.price, 125.5);
  assert.equal(data.offers.priceCurrency, 'UAH');
  assert.equal(data.offers.availability, 'https://schema.org/InStock');
  assert.deepEqual(data.image, ['https://autoplamb.netlify.app/images/part.jpg']);
  assert.ok(!('aggregateRating' in data));
});
test('Unknown stock and unverifiable photos are omitted', () => {
  const data = buildProductStructuredData({ ...product, stock: undefined, image: undefined });
  assert.ok(!('availability' in data.offers));
  assert.ok(!('image' in data));
});
test('Zero stock is out of stock; invalid prices are omitted', () => {
  assert.equal(buildProductStructuredData({ ...product, stock: 0 }).offers.availability, 'https://schema.org/OutOfStock');
  for (const price of [0, -1, NaN, Infinity]) assert.equal(buildProductStructuredData({ ...product, price }), undefined);
});
test('Reject unsafe image URL schemes', () => {
  for (const url of ['data:image/png;base64,abc', 'javascript:alert(1)', '//other.test/photo.jpg', 'blob:abc']) assert.equal(publicImageUrl(url), undefined);
});
