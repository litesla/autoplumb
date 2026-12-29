export interface PageMetaOptions {
  title: string;
  description?: string;
  canonicalPath?: string;
  ogType?: 'website' | 'article' | 'product';
  ogImage?: string;
  noindex?: boolean;
  priceAmount?: number;
  priceCurrency?: string;
}

export const SITE_ORIGIN = 'https://autoplamb.netlify.app';
const DEFAULT_TITLE = 'Autoplamb — Автозапчастини МТЗ/ЮМЗ та Сантехніка';
const DEFAULT_DESCRIPTION =
  'Інтернет-магазин автозапчастин для авто, тракторів МТЗ і ЮМЗ та сучасної сантехніки в Україні. Доставка Новою Поштою, оплата при отриманні, гарантія якості.';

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

function removeMeta(attr: 'name' | 'property', key: string) {
  if (typeof document === 'undefined') return;
  const el = document.querySelector(`meta[${attr}="${key}"]`);
  if (el) el.remove();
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

export function getPublicOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin;
    if (!/localhost|127\.0\.0\.1/i.test(origin)) {
      return origin;
    }
  }
  return SITE_ORIGIN;
}

export function upsertJsonLd(id: string, schema: Record<string, any> | null) {
  if (typeof document === 'undefined') return;
  const selector = `script[type="application/ld+json"][data-seo-id="${id}"]`;
  const existing = document.querySelector(selector);
  if (!schema) {
    if (existing) existing.remove();
    return;
  }
  let script = existing as HTMLScriptElement | null;
  if (!script) {
    script = document.createElement('script');
    script.type = 'application/ld+json';
    script.setAttribute('data-seo-id', id);
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(schema);
}

export function updatePageMeta({
  title,
  description = DEFAULT_DESCRIPTION,
  canonicalPath,
  ogType = 'website',
  ogImage,
  noindex = false,
  priceAmount,
  priceCurrency = 'UAH',
}: PageMetaOptions) {
  if (typeof document === 'undefined') return;

  const finalTitle = title || DEFAULT_TITLE;
  const finalDesc = description || DEFAULT_DESCRIPTION;

  document.title = finalTitle;
  upsertMeta('name', 'description', finalDesc);
  upsertMeta(
    'name',
    'robots',
    noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large, max-snippet:-1'
  );

  upsertMeta('property', 'og:type', ogType);
  upsertMeta('property', 'og:title', finalTitle);
  upsertMeta('property', 'og:description', finalDesc);
  upsertMeta('name', 'twitter:title', finalTitle);
  upsertMeta('name', 'twitter:description', finalDesc);

  if (ogType === 'product' && typeof priceAmount === 'number' && Number.isFinite(priceAmount) && priceAmount > 0) {
    upsertMeta('property', 'product:price:amount', String(priceAmount));
    upsertMeta('property', 'product:price:currency', priceCurrency);
  } else {
    removeMeta('property', 'product:price:amount');
    removeMeta('property', 'product:price:currency');
  }

  if (typeof window !== 'undefined') {
    const origin = getPublicOrigin();
    const path = canonicalPath ?? window.location.pathname;
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const fullUrl = `${origin}${normalizedPath}`;
    upsertCanonical(fullUrl);
    upsertMeta('property', 'og:url', fullUrl);

    if (ogImage) {
      const absImg = ogImage.startsWith('http')
        ? ogImage
        : ogImage.startsWith('/')
          ? `${origin}${ogImage}`
          : '';
      if (absImg) {
        upsertMeta('property', 'og:image', absImg);
        upsertMeta('name', 'twitter:image', absImg);
      }
    }
  }
}

export function buildCategoryJsonLd(params: {
  mode: 'auto' | 'plumbing';
  category?: string | null;
  title: string;
  description: string;
  canonicalPath: string;
  products?: Array<{ id: string | number; name: string; price?: number; image?: string }>;
}) {
  const origin = getPublicOrigin();
  const pageUrl = `${origin}${params.canonicalPath}`;
  const modeLabel = params.mode === 'plumbing' ? 'Сантехніка' : 'Автозапчастини';
  const modeUrl = `${origin}/catalog/${params.mode}`;

  const breadcrumbs: Array<Record<string, any>> = [
    { '@type': 'ListItem', position: 1, name: 'Головна', item: `${origin}/` },
    { '@type': 'ListItem', position: 2, name: modeLabel, item: modeUrl },
  ];
  if (params.category) {
    breadcrumbs.push({
      '@type': 'ListItem',
      position: 3,
      name: params.category,
      item: pageUrl,
    });
  }

  const graph: Array<Record<string, any>> = [
    {
      '@type': 'CollectionPage',
      '@id': `${pageUrl}#collection`,
      url: pageUrl,
      name: params.title,
      description: params.description,
      inLanguage: 'uk-UA',
      isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbs,
    },
  ];

  if (params.products && params.products.length > 0) {
    graph.push({
      '@type': 'ItemList',
      itemListElement: params.products.slice(0, 12).map((p, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        url: `${origin}/product/${encodeURIComponent(String(p.id))}`,
        name: p.name,
      })),
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

export function buildProductJsonLd(params: {
  id: string | number;
  name: string;
  description: string;
  price: number;
  stock: number;
  type: 'auto' | 'plumbing';
  category?: string;
  brand?: string;
  article?: string;
  images: string[];
}) {
  const origin = getPublicOrigin();
  const productUrl = `${origin}/product/${encodeURIComponent(String(params.id))}`;
  const modeLabel = params.type === 'plumbing' ? 'Сантехніка' : 'Автозапчастини';
  const modeUrl = `${origin}/catalog/${params.type}`;

  const absoluteImages = params.images
    .filter((img) => img && !img.startsWith('data:'))
    .map((img) => (img.startsWith('http') ? img : `${origin}${img.startsWith('/') ? '' : '/'}${img}`));

  const breadcrumbs: Array<Record<string, any>> = [
    { '@type': 'ListItem', position: 1, name: 'Головна', item: `${origin}/` },
    { '@type': 'ListItem', position: 2, name: modeLabel, item: modeUrl },
  ];
  if (params.category) {
    breadcrumbs.push({
      '@type': 'ListItem',
      position: 3,
      name: params.category,
      item: `${origin}/catalog/${params.type}/${encodeURIComponent(params.category)}`,
    });
  }
  breadcrumbs.push({
    '@type': 'ListItem',
    position: breadcrumbs.length + 1,
    name: params.name,
    item: productUrl,
  });

  const productNode: Record<string, any> = {
    '@type': 'Product',
    '@id': `${productUrl}#product`,
    name: params.name,
    description: params.description,
    sku: params.article || String(params.id),
    url: productUrl,
    category: params.category || modeLabel,
    ...(absoluteImages.length > 0 ? { image: absoluteImages } : {}),
    ...(params.brand
      ? {
          brand: {
            '@type': 'Brand',
            name: params.brand,
          },
        }
      : {}),
    offers: {
      '@type': 'Offer',
      url: productUrl,
      priceCurrency: 'UAH',
      price: Number.isFinite(params.price) ? Number(params.price).toFixed(2) : '0.00',
      availability:
        params.stock > 0
          ? 'https://schema.org/InStock'
          : 'https://schema.org/PreOrder',
      itemCondition: 'https://schema.org/NewCondition',
      seller: {
        '@type': 'Organization',
        name: 'Autoplamb',
        url: `${SITE_ORIGIN}/`,
      },
    },
  };

  return {
    '@context': 'https://schema.org',
    '@graph': [
      productNode,
      {
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbs,
      },
    ],
  };
}
