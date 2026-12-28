import test from 'node:test';
import assert from 'node:assert/strict';
import { safeParseOrderItems } from '../src/lib/utils.ts';
import {
  getSanitizedProductImage,
  isWatermarkedOrBadPhoto,
} from '../src/services/productImageService.ts';
import { createRateLimiter } from '../src/middleware/rateLimiter.ts';

test('safeParseOrderItems handles valid JSON, arrays, and corrupt/truncated strings safely', () => {
  const valid = [{ id: 1, name: 'Болт М10', price: 25, quantity: 2 }];
  assert.deepEqual(safeParseOrderItems(JSON.stringify(valid)), valid);
  assert.deepEqual(safeParseOrderItems(valid), valid);
  // Truncated JSON that previously threw SyntaxError
  assert.deepEqual(safeParseOrderItems('[{"id":1,"name":"Болт'), []);
  assert.deepEqual(safeParseOrderItems('{"not":"array"}'), []);
  assert.deepEqual(safeParseOrderItems(null), []);
  assert.deepEqual(safeParseOrderItems(undefined), []);
});

test('productImageService preserves real Prom/Rozetka/27.ua photos while rejecting watermarks and stock', () => {
  const promUrl = 'https://images.prom.ua/123456789_w640_h640_filtr-maslyanij.jpg';
  const rozetkaUrl = 'https://content.rozetka.com.ua/goods/images/big/12345.jpg';
  const watermarkedProm = 'https://images.prom.ua/watermark/12345.jpg';
  const stockUrl = 'https://image.shutterstock.com/z/stock-photo-123.jpg';

  assert.equal(isWatermarkedOrBadPhoto(promUrl), false);
  assert.equal(isWatermarkedOrBadPhoto(rozetkaUrl), false);
  assert.equal(isWatermarkedOrBadPhoto(watermarkedProm), true);
  assert.equal(isWatermarkedOrBadPhoto(stockUrl), true);

  assert.equal(
    getSanitizedProductImage({
      id: 'p-1',
      name: 'Фільтр масляний МТЗ',
      type: 'auto',
      category: 'Фільтри',
      image: promUrl,
    }),
    promUrl
  );

  // Blower motor with real external Prom CDN photo should NOT be falsely rejected
  assert.equal(
    getSanitizedProductImage({
      id: 'p-2',
      name: 'Моторчик пічки ВАЗ 2108',
      type: 'auto',
      category: 'Електрика',
      image: promUrl,
    }),
    promUrl
  );

  // Stock watermark URL must still fall back to curated local photo
  const sanitizedStock = getSanitizedProductImage({
    id: 'p-3',
    name: 'Болт М10',
    type: 'auto',
    category: 'Кріплення',
    image: stockUrl,
  });
  assert.ok(sanitizedStock.startsWith('/images/'));
});

test('createRateLimiter isolates distinct prefixes and trusts platform IP over spoofed X-Forwarded-For', async () => {
  const authLimiter = createRateLimiter({ windowMs: 60_000, max: 1, prefix: 'test-auth' });
  const aiLimiter = createRateLimiter({ windowMs: 60_000, max: 2, prefix: 'test-ai' });

  const runMiddleware = (mw, headers) =>
    new Promise((resolve) => {
      let statusCode = 200;
      let body = null;
      const resHeaders = {};
      const req = {
        path: '/api/test',
        headers,
        ip: '10.0.0.1',
        socket: { remoteAddress: '10.0.0.1' },
      };
      const res = {
        setHeader(k, v) {
          resHeaders[k] = v;
        },
        status(code) {
          statusCode = code;
          return this;
        },
        json(payload) {
          body = payload;
          resolve({ allowed: false, statusCode, body, resHeaders });
        },
      };
      mw(req, res, () => resolve({ allowed: true, statusCode, body, resHeaders }));
    });

  // First auth call succeeds; second from same x-nf-client-connection-ip with spoofed x-forwarded-for must be blocked
  const a1 = await runMiddleware(authLimiter, {
    'x-nf-client-connection-ip': '203.0.113.10',
    'x-forwarded-for': '1.1.1.1',
  });
  const a2 = await runMiddleware(authLimiter, {
    'x-nf-client-connection-ip': '203.0.113.10',
    'x-forwarded-for': '2.2.2.2',
  });
  assert.equal(a1.allowed, true);
  assert.equal(a2.allowed, false);
  assert.equal(a2.statusCode, 429);

  // Separate prefix (aiLimiter) for the same IP must still have its own independent quota
  const ai1 = await runMiddleware(aiLimiter, {
    'x-nf-client-connection-ip': '203.0.113.10',
  });
  const ai2 = await runMiddleware(aiLimiter, {
    'x-nf-client-connection-ip': '203.0.113.10',
  });
  const ai3 = await runMiddleware(aiLimiter, {
    'x-nf-client-connection-ip': '203.0.113.10',
  });
  assert.equal(ai1.allowed, true);
  assert.equal(ai2.allowed, true);
  assert.equal(ai3.allowed, false);
  assert.equal(ai3.statusCode, 429);
});
