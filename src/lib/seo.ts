export interface PageMetaOptions {
  title: string;
  description?: string;
  canonicalPath?: string;
  ogType?: 'website' | 'article' | 'product';
  ogImage?: string;
  noindex?: boolean;
}

const SITE_ORIGIN = 'https://autoplamb.netlify.app';
const DEFAULT_IMAGE = `${SITE_ORIGIN}/images/autoplamb-icon.png`;

const DEFAULT_TITLE = 'Autoplamb — автозапчастини МТЗ/ЮМЗ та сантехніка у Сквирі';
const DEFAULT_DESCRIPTION =
  'Autoplamb — магазин автозапчастин для авто й тракторів МТЗ та ЮМЗ, сантехніки у Сквирі, Київська область. Доставка Новою Поштою по Україні, оплата при отриманні.';

function upsertMeta(attr: 'name' | 'property', key: string, content: string) {
  if (typeof document === 'undefined' || !content) return;
  let el = document.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(url: string) {
  if (typeof document === 'undefined' || !url) return;
  let link = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', url);
}

export function updatePageMeta({
  title,
  description = DEFAULT_DESCRIPTION,
  canonicalPath,
  ogType = 'website',
  ogImage,
  noindex = false,
}: PageMetaOptions) {
  if (typeof document === 'undefined') return;

  document.title = title || DEFAULT_TITLE;
  upsertMeta('name', 'description', description);
  upsertMeta('name', 'robots', noindex ? 'noindex, nofollow' : 'index, follow');

  upsertMeta('property', 'og:type', ogType);
  upsertMeta('property', 'og:title', title || DEFAULT_TITLE);
  upsertMeta('property', 'og:description', description);
  upsertMeta('name', 'twitter:title', title || DEFAULT_TITLE);
  upsertMeta('name', 'twitter:description', description);

  if (typeof window !== 'undefined') {
    const path = canonicalPath ?? window.location.pathname;
    const fullUrl = `${SITE_ORIGIN}${path}`;
    upsertCanonical(fullUrl);
    upsertMeta('property', 'og:url', fullUrl);

    const image = publicImageUrl(ogImage) || DEFAULT_IMAGE;
    upsertMeta('property', 'og:image', image);
    upsertMeta('property', 'og:image:alt', image !== DEFAULT_IMAGE ? title : 'Логотип Autoplamb');
    upsertMeta('name', 'twitter:image', image);
    upsertMeta('name', 'twitter:card', image !== DEFAULT_IMAGE ? 'summary_large_image' : 'summary');
  }
}

/** Accept only crawlable HTTPS images, including local published assets. */
export function publicImageUrl(value?: string): string | undefined {
  if (!value || !/^(https:\/\/|\/(?!\/))/i.test(value)) return;
  try {
    const url = new URL(value, SITE_ORIGIN);
    if (url.protocol === 'https:') return url.href;
  } catch { /* Invalid image URL. */ }
}

export interface ProductSeoData {
  id: string | number;
  name: string;
  price: number;
  description?: string;
  article?: string;
  stock?: number;
  image?: string;
}

/** Only publish actual product information; never invent reviews or images. */
export function buildProductStructuredData(product: ProductSeoData) {
  if (typeof product.name !== 'string' || !product.name.trim() || !Number.isFinite(product.price) || product.price <= 0) return;
  const url = `${SITE_ORIGIN}/product/${encodeURIComponent(String(product.id))}`;
  const image = publicImageUrl(product.image);
  const knownStock = typeof product.stock === 'number' && Number.isFinite(product.stock) && product.stock >= 0;
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${url}#product`,
    name: product.name,
    url,
    ...(typeof product.description === 'string' && product.description.trim() ? { description: product.description.trim() } : {}),
    ...(product.article != null && String(product.article).trim() ? { sku: String(product.article).trim() } : {}),
    ...(image ? { image: [image] } : {}),
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'UAH',
      price: product.price,
      ...(knownStock ? { availability: product.stock! > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' } : {}),
      seller: { '@id': `${SITE_ORIGIN}/#store` },
    },
  };
}

export function setProductStructuredData(product?: ProductSeoData) {
  if (typeof document === 'undefined') return;
  document.getElementById('autoplamb-product-jsonld')?.remove();
  const data = product && buildProductStructuredData(product);
  if (!data) return;
  const script = document.createElement('script');
  script.id = 'autoplamb-product-jsonld';
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify(data);
  document.head.appendChild(script);
}
