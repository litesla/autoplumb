import { readFile, writeFile, readdir, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SITE = 'https://autoplamb.netlify.app';
const PROJECT = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'autooo-26b7e';
const DATABASE = process.env.FIREBASE_FIRESTORE_DATABASE_ID || process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || '(default)';
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const HEADER = '<?xml version="1.0" encoding="UTF-8"?>';
const NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';
const CHUNK = 25000;

const escapeXml = (s) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const urlset = urls => HEADER + '\n<urlset xmlns="' + NS + '">\n' +
  urls.map(url => '  <url><loc>' + escapeXml(url) + '</loc></url>').join('\n') + '\n</urlset>\n';
const sitemapIndex = urls => HEADER + '\n<sitemapindex xmlns="' + NS + '">\n' +
  urls.map(url => '  <sitemap><loc>' + escapeXml(url) + '</loc></sitemap>').join('\n') + '\n</sitemapindex>\n';

const PUBLIC_FIELDS = ['name', 'price', 'category', 'description', 'image', 'image_url', 'stock', 'type', 'brand', 'article', 'created_at', 'createdAt', 'rating', 'reviewCount', 'reviews', 'specs'];
const FIELDS = ['__name__', ...PUBLIC_FIELDS];

async function loadProductDocuments(fetcher, fieldPaths) {
  const parent = 'projects/' + PROJECT + '/databases/' + DATABASE + '/documents';
  const response = await fetcher('https://firestore.googleapis.com/v1/' + parent + ':runQuery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'products' }],
      select: { fields: fieldPaths.map(fieldPath => ({ fieldPath })) },
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    } }),
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error('Firestore query failed (HTTP ' + response.status + '); leaving sitemap unchanged');
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.some(row => !row || row.error)) throw new Error('Unexpected Firestore response');
  const prefix = parent + '/products/';
  const docs = new Map();
  for (const row of rows) {
    if (!row.document) continue;
    const name = row.document.name;
    if (typeof name !== 'string' || !name.startsWith(prefix)) throw new Error('Unexpected product document path');
    const id = name.slice(prefix.length);
    if (!id || id.includes('/') || id === '.' || id === '..') throw new Error('Invalid product ID');
    docs.set(id, row.document.fields || {});
  }
  if (!docs.size) throw new Error('No products returned; keeping previous sitemap until catalog is checked');
  return docs;
}

export async function loadProductIds(fetcher = globalThis.fetch) {
  return [...(await loadProductDocuments(fetcher, ['__name__'])).keys()].sort();
}

function scalar(field) {
  if (!field || typeof field !== 'object') return undefined;
  if (typeof field.stringValue === 'string') return field.stringValue;
  if (typeof field.timestampValue === 'string') return field.timestampValue;
  if (typeof field.booleanValue === 'boolean') return field.booleanValue;
  const numeric = field.integerValue ?? field.doubleValue;
  if (numeric !== undefined && Number.isFinite(Number(numeric))) return Number(numeric);
  return undefined;
}

function imageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return '';
  const first = value.split(/,(?=\s*(?:https?:|data:|\/))/i)[0].trim();
  return /^(https?:\/\/|\/images\/|\/assets\/)/i.test(first) ? first : '';
}

export async function loadPublicProducts(fetcher = globalThis.fetch) {
  const docs = await loadProductDocuments(fetcher, FIELDS);
  return [...docs.keys()].sort().map(id => {
    const fields = docs.get(id);
    const data = Object.fromEntries(PUBLIC_FIELDS.filter(k => !['specs', 'image', 'image_url'].includes(k))
      .map(key => [key, scalar(fields[key])]).filter(([, val]) => val !== undefined));
    const specs = fields.specs;
    // Only the public photo flag is needed for listing; never copy arbitrary specs or internal fields.
    const manual = specs?.mapValue?.fields?.photoManual?.booleanValue === true ||
      (typeof specs?.stringValue === 'string' && /"photoManual"\s*:\s*true/.test(specs.stringValue));
    const image = imageUrl(scalar(fields.image_url)) || imageUrl(scalar(fields.image));
    return { ...data, id, image, image_url: image, ...(manual ? { specs: '{"photoManual":true}' } : {}) };
  });
}

export function makeCatalogSnapshot(products) {
  const json = JSON.stringify({ version: 1, items: products });
  if (Buffer.byteLength(json) > 40 * 1024 * 1024) throw new Error('Public catalog snapshot exceeds 40 MB');
  return json + '\n';
}

export function makeSitemaps(ids) {
  const urls = [SITE + '/', SITE + '/blog', ...[...new Set(ids)].sort().map(id => SITE + '/product/' + encodeURIComponent(id))];
  if (urls.some(url => url.length >= 2048)) throw new Error('URL exceeds sitemap protocol limit');
  const files = new Map();
  if (urls.length <= CHUNK) {
    files.set('sitemap.xml', urlset(urls));
  } else {
    const children = [];
    for (let i = 0; i < urls.length; i += CHUNK) {
      const file = 'sitemap-products-' + (children.length + 1) + '.xml';
      children.push(SITE + '/' + file);
      files.set(file, urlset(urls.slice(i, i + CHUNK)));
    }
    files.set('sitemap.xml', sitemapIndex(children));
  }
  for (const xml of files.values()) {
    if (Buffer.byteLength(xml) > 50 * 1024 * 1024) throw new Error('Sitemap exceeds 50 MB');
  }
  return files;
}

async function main() {
  const products = await loadPublicProducts();
  const ids = products.map(product => product.id);
  const files = makeSitemaps(ids);
  files.set('catalog-snapshot.json', makeCatalogSnapshot(products));
  for (const [name, xml] of files) {
    const path = resolve(PUBLIC, name);
    const old = await readFile(path, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (old !== xml) await writeFile(path, xml, 'utf8');
  }
  for (const name of await readdir(PUBLIC)) {
    if (/^sitemap-products-\d+\.xml$/.test(name) && !files.has(name)) await unlink(resolve(PUBLIC, name));
  }
  console.log('Generated sitemap for ' + ids.length + ' products, 2 site pages, ' + files.size + ' generated catalog/sitemap file(s).');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
