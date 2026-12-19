export interface PageMetaOptions {
  title: string;
  description?: string;
  canonicalPath?: string;
  ogType?: 'website' | 'article' | 'product';
  ogImage?: string;
  noindex?: boolean;
}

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
    const fullUrl = `${window.location.origin}${path}`;
    upsertCanonical(fullUrl);
    upsertMeta('property', 'og:url', fullUrl);

    if (ogImage) {
      const absImg = ogImage.startsWith('http')
        ? ogImage
        : ogImage.startsWith('/')
          ? `${window.location.origin}${ogImage}`
          : '';
      if (absImg) {
        upsertMeta('property', 'og:image', absImg);
        upsertMeta('name', 'twitter:image', absImg);
      }
    }
  }
}
