import React, { useState, useEffect } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Hero } from '../components/Hero';
import { ProductCard } from '../components/ProductCard';
import { FilterSidebar, DesktopFilterSidebar } from '../components/FilterSidebar';
import { RecommendationCarousel } from '../components/RecommendationCarousel';
import { useShop } from '../context/ShopContext';
import { Product } from '../lib/utils';
import { SlidersHorizontal, Package, AlertTriangle, Settings, X } from 'lucide-react';
import { supabase, searchCatalogProducts } from '../lib/supabaseClient';
import { getFirestoreConsoleUrl } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { getSanitizedProductImage } from '../services/productImageService';
import { buildCategoryJsonLd, updatePageMeta, upsertJsonLd } from '../lib/seo';

const ITEMS_PER_PAGE = 24;

export const HomePage: React.FC = () => {
  const { mode: routeMode, category: routeCategory } = useParams<{ mode?: string; category?: string }>();
  const [searchParams] = useSearchParams();
  const { mode, setMode, searchQuery, setSearchQuery, selectedCategory, setSelectedCategory, priceRange, selectedBrands } = useShop();
  const { isAdmin } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [totalCount, setTotalCount] = useState(0);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<'popular' | 'price_asc' | 'price_desc' | 'newest'>('popular');

  const [topRecs, setTopRecs] = useState<Product[]>([]);

  // Sync SEO category URLs (/catalog/:mode/:category) and Google SearchAction (?q=...) into ShopContext
  useEffect(() => {
    if (routeMode === 'auto' || routeMode === 'plumbing') {
      setMode(routeMode);
    }
    if (routeCategory) {
      try {
        setSelectedCategory(decodeURIComponent(routeCategory));
      } catch {
        setSelectedCategory(routeCategory);
      }
    } else if (routeMode) {
      setSelectedCategory(null);
    }
    const qParam = searchParams.get('q');
    if (qParam !== null) {
      setSearchQuery(qParam);
    }
  }, [routeMode, routeCategory, searchParams, setMode, setSelectedCategory, setSearchQuery]);

  useEffect(() => {
    const title =
      mode === 'plumbing'
        ? selectedCategory
          ? `${selectedCategory} — купити в Autoplamb`
          : 'Сантехніка, змішувачі та опалення — Autoplamb'
        : selectedCategory
          ? `${selectedCategory} — купити запчастини в Autoplamb`
          : 'Autoplamb — Автозапчастини МТЗ/ЮМЗ та Сантехніка';

    const description = selectedCategory
      ? `Купити ${selectedCategory.toLowerCase()} в інтернет-магазині Autoplamb за вигідною ціною. Актуальна наявність, відправка Новою Поштою по Україні, оплата при отриманні.`
      : mode === 'plumbing'
        ? 'Надійна сантехніка, змішувачі, крани, труби та радіатори опалення в Autoplamb. Щоденна доставка Новою Поштою по Україні, оплата при отриманні.'
        : 'Інтернет-магазин автозапчастин для авто, тракторів МТЗ і ЮМЗ та сучасної сантехніки в Україні. Доставка Новою Поштою, оплата при отриманні, гарантія якості.';

    const canonicalPath = selectedCategory
      ? `/catalog/${mode}/${encodeURIComponent(selectedCategory)}`
      : routeMode
        ? `/catalog/${mode}`
        : '/';

    updatePageMeta({ title, description, canonicalPath });
    upsertJsonLd(
      'category',
      buildCategoryJsonLd({
        mode,
        category: selectedCategory,
        title,
        description,
        canonicalPath,
        products: products.slice(0, 12),
      })
    );

    return () => {
      upsertJsonLd('category', null);
    };
  }, [mode, selectedCategory, routeMode, products]);

  useEffect(() => {
    const loadDynamicRecs = async () => {
      try {
        let recQuery = supabase.from('products').select('*').order('stock', { ascending: false });
        if (mode) recQuery = recQuery.eq('type', mode);

        const { data: dbItems, error } = await recQuery.limit(12);
        if (!error && dbItems && dbItems.length > 0) {
          const mapped = dbItems.map(item => ({
            ...item,
            image: getSanitizedProductImage(item),
            type: item.type || 'auto'
          })) as Product[];
          setTopRecs(mapped);
        } else {
          setTopRecs([]);
        }
      } catch {
        setTopRecs([]);
      }
    };
    loadDynamicRecs();
  }, [mode]);

  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const fetchProducts = async (pageNumber: number, isInitial = false) => {
    if (isInitial) {
      setLoading(true);
      setFetchError(null);
    } else {
      setLoadingMore(true);
    }

    const activeSearch = debouncedSearch.trim();

    try {
      if (activeSearch) {
        const { data: matchedItems, totalCount: matchCount, error: searchErr } = await searchCatalogProducts(activeSearch, {
          preferredMode: mode,
          strictMode: Boolean(selectedCategory),
          category: selectedCategory,
          brands: selectedBrands,
          minPrice: priceRange ? priceRange[0] : undefined,
          maxPrice: priceRange ? priceRange[1] : undefined,
          sortBy: sortBy === 'popular' ? 'relevance' : sortBy,
          offset: pageNumber * ITEMS_PER_PAGE,
          limit: ITEMS_PER_PAGE,
        });

        if (searchErr) {
          if (isInitial) {
            setProducts([]);
            setTotalCount(0);
            setHasMore(false);
          }
          setFetchError(searchErr.message || 'Помилка пошуку товарів.');
          return;
        }

        const mappedData = matchedItems.map(item => {
          const rawImg = item.image_url || item.image || '';
          const cleanImg = getSanitizedProductImage({ ...item, image: rawImg });
          return {
            ...item,
            image: cleanImg,
            type: item.type || 'auto'
          };
        }) as Product[];

        if (isInitial) setProducts(mappedData);
        else setProducts(prev => [...prev, ...mappedData]);

        setHasMore((pageNumber + 1) * ITEMS_PER_PAGE < matchCount);
        setTotalCount(matchCount);
        return;
      }

      let dbCount: number | null = null;
      const { count: headCount, error: countError } = await supabase
        .from('products')
        .select('*', { count: 'exact', head: true });

      if (countError) {
        setProducts([]);
        setTotalCount(0);
        setHasMore(false);
        setFetchError(
          countError.message || 'База товарів тимчасово обмежена через денну квоту Firestore.'
        );
        setLoading(false);
        setLoadingMore(false);
        return;
      }
      dbCount = headCount;
      if (dbCount !== null) setTotalCount(dbCount);

      let query = supabase.from('products').select('*', { count: 'exact' });
      if (mode) {
        query = query.eq('type', mode);
      }
      if (selectedCategory) query = query.eq('category', selectedCategory);
      if (priceRange) query = query.gte('price', priceRange[0]).lte('price', priceRange[1]);
      if (selectedBrands && selectedBrands.length > 0) query = query.in('brand', selectedBrands);

      if (sortBy === 'price_asc') {
        query = query.order('price', { ascending: true });
      } else if (sortBy === 'price_desc') {
        query = query.order('price', { ascending: false });
      } else if (sortBy === 'newest') {
        query = query.order('created_at', { ascending: false });
      } else {
        query = query.order('stock', { ascending: false }).order('created_at', { ascending: false });
      }

      query = query.range(pageNumber * ITEMS_PER_PAGE, (pageNumber + 1) * ITEMS_PER_PAGE - 1);

      const { data, error, count } = await query;

      if (!activeSearch && (error || (isInitial && dbCount === 0))) {
        let rawQuery = supabase.from('products').select('*', { count: 'exact' });
        if (mode) rawQuery = rawQuery.eq('type', mode);
        rawQuery = rawQuery.order('stock', { ascending: false });
        const { data: rawData, error: rawError, count: rawCount } = await rawQuery.range(
          pageNumber * ITEMS_PER_PAGE,
          (pageNumber + 1) * ITEMS_PER_PAGE - 1
        );

        if (rawError) throw rawError;

        if (rawData && rawData.length > 0) {
          const mapped = rawData.map(item => {
            const rawImg = item.image_url || item.image || '';
            const cleanImg = getSanitizedProductImage({ ...item, image: rawImg });
            return { ...item, image: cleanImg, type: item.type || 'auto' };
          });
          if (isInitial) setProducts(mapped as Product[]);
          else setProducts(prev => [...prev, ...(mapped as Product[])]);
          setHasMore(rawData.length === ITEMS_PER_PAGE);
          if (rawCount !== null) setTotalCount(rawCount);
          return;
        }

        if (isInitial) {
          setProducts([]);
          setTotalCount(0);
          setHasMore(false);
        }
        return;
      }

      if (error) {
        if (isInitial) {
          setProducts([]);
          setTotalCount(0);
          setHasMore(false);
        }
        setFetchError(error.message || 'Помилка пошуку товарів.');
        return;
      }

      if (data) {
        const mappedData = data.map(item => {
          const rawImg = item.image_url || item.image || '';
          const cleanImg = getSanitizedProductImage({ ...item, image: rawImg });
          return {
            ...item,
            image: cleanImg,
            type: item.type || 'auto'
          };
        }) as Product[];

        if (isInitial) setProducts(mappedData);
        else setProducts(prev => [...prev, ...mappedData]);

        setHasMore(data.length === ITEMS_PER_PAGE);
        if (count !== null) setTotalCount(count);
      }
    } catch (error) {
      console.error('Error fetching products:', error);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    setPage(0);
    fetchProducts(0, true);
  }, [mode, debouncedSearch, selectedCategory, priceRange[0], priceRange[1], JSON.stringify(selectedBrands), sortBy]);

  const loadMore = () => {
    const nextPage = page + 1;
    setPage(nextPage);
    fetchProducts(nextPage);
  };

  const [availableBrands, setAvailableBrands] = useState<string[]>([]);

  useEffect(() => {
    const fetchBrands = async () => {
      const cleanBrand = (b?: string | null) => {
        const t = (b || '').trim();
        if (!t || t.length < 2) return '';
        if (/^[-—–._/\\]+$/.test(t)) return '';
        if (/^(?:немає|без бренду|null|undefined)$/i.test(t)) return '';
        return t;
      };

      const cacheKey = `autoplumb_brands_v2_${mode}`;
      try {
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setAvailableBrands(parsed.map(cleanBrand).filter(Boolean));
            return;
          }
        }
      } catch {}

      const { data } = await supabase
        .from('products')
        .select('brand')
        .eq('type', mode)
        .not('brand', 'is', null)
        .limit(150);
      if (data) {
        const brands = Array.from(new Set(data.map(d => cleanBrand(d.brand)))).filter(Boolean) as string[];
        setAvailableBrands(brands);
        try {
          if (brands.length > 0) localStorage.setItem(cacheKey, JSON.stringify(brands));
          else localStorage.removeItem(cacheKey);
        } catch {}
      }
    };
    if (totalCount === 0 && !loading) {
      setAvailableBrands([]);
      try {
        localStorage.removeItem(`autoplumb_brands_v2_${mode}`);
      } catch {}
      return;
    }
    fetchBrands();
  }, [mode, totalCount, loading]);

  useEffect(() => {
    const handleOpenFilters = () => setIsFilterOpen(true);
    window.addEventListener('open-catalog-filters', handleOpenFilters);
    return () => window.removeEventListener('open-catalog-filters', handleOpenFilters);
  }, []);

  const activeFiltersCount =
    selectedBrands.length +
    (selectedCategory ? 1 : 0) +
    (priceRange[0] > 0 || priceRange[1] < 50000 ? 1 : 0);

  return (
    <main>
      {!debouncedSearch && <Hero />}

      {/* Single clean featured row */}
      {topRecs.length > 0 && !searchQuery && !selectedCategory && (
        <RecommendationCarousel id="recommended-top-scroll" title="Хіти продажів" products={topRecs} />
      )}

      {/* Main Catalog */}
      <section id="products" className="py-5 sm:py-8 bg-[#f5f6f8] dark:bg-[#111318] transition-colors">
        <div className="container mx-auto px-3.5 sm:px-4 max-w-7xl">
          <div className="lg:flex lg:gap-7 lg:items-start">
            <DesktopFilterSidebar availableBrands={availableBrands} />

            <FilterSidebar
              isOpen={isFilterOpen}
              onClose={() => setIsFilterOpen(false)}
              availableBrands={availableBrands}
            />

            <div className="flex-1 min-w-0">
              {/* Quiet Catalog Header Row */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3.5 mb-4 gap-3">
                <div className="flex items-baseline gap-2.5 flex-wrap">
                  <h2 className="text-lg sm:text-2xl font-display font-bold text-slate-900 dark:text-white tracking-tight">
                    {debouncedSearch
                      ? `Пошук: «${debouncedSearch}»`
                      : selectedCategory || (mode === 'auto' ? 'Автозапчастини' : 'Сантехніка')}
                  </h2>
                  <span className="text-xs text-slate-400 dark:text-zinc-500 tabular-nums">
                    {totalCount.toLocaleString('uk-UA')}
                  </span>
                  {debouncedSearch && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white px-2 py-0.5 rounded-lg bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 cursor-pointer"
                    >
                      <X size={12} />
                      <span>Скинути</span>
                    </button>
                  )}
                </div>

                {/* Single Compact Sort + Filter Row */}
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                  <button
                    type="button"
                    data-filter-trigger
                    onClick={() => setIsFilterOpen(true)}
                    className="lg:hidden min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 rounded-xl text-slate-800 dark:text-zinc-200 font-semibold text-xs shrink-0 active:scale-95 transition-transform"
                  >
                    <SlidersHorizontal size={14} />
                    <span>Фільтри</span>
                    {activeFiltersCount > 0 && (
                      <span className="min-w-[17px] h-[17px] px-1 bg-blue-600 text-white text-[10px] font-bold rounded-full flex items-center justify-center tabular-nums">
                        {activeFiltersCount}
                      </span>
                    )}
                  </button>

                  <div className="inline-flex p-1 bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 rounded-xl text-xs font-medium shrink-0">
                    {[
                      { id: 'popular', label: debouncedSearch ? 'За релевантністю' : 'Популярні' },
                      { id: 'price_asc', label: 'Дешевші' },
                      { id: 'price_desc', label: 'Дорожчі' },
                      { id: 'newest', label: 'Новинки' }
                    ].map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSortBy(s.id as any)}
                        className={`min-h-[32px] px-2.5 sm:px-3 py-1 rounded-lg transition-colors whitespace-nowrap text-xs cursor-pointer ${
                          sortBy === s.id
                            ? 'bg-slate-900 dark:bg-[#2a2f3d] text-white font-semibold'
                            : 'text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Catalog Grid */}
              <div className="w-full">
                {fetchError ? (
                  <div className="bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 p-7 sm:p-9 rounded-2xl text-center max-w-xl mx-auto">
                    <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto mb-3" />
                    <h3 className="text-lg font-display font-bold text-slate-900 dark:text-white mb-2">
                      Каталог із бази тимчасово призупинено
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 leading-relaxed mb-5">
                      Усі ваші товари збережені в базі Firestore, але зараз перевищено денну квоту читань Free Tier. Фейкові демо-товари вимкнено — щойно ліміт оновиться, каталог завантажиться автоматично.
                    </p>
                    <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => fetchProducts(0, true)}
                        className="min-h-[42px] bg-slate-900 dark:bg-blue-600 text-white px-6 py-2 rounded-xl font-semibold text-sm cursor-pointer"
                      >
                        Спробувати ще раз
                      </button>
                      {isAdmin && (
                        <a
                          href={getFirestoreConsoleUrl()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[42px] inline-flex items-center justify-center bg-amber-500 hover:bg-amber-600 text-white px-5 py-2 rounded-xl font-semibold text-sm transition-colors"
                        >
                          Відкрити Firestore Console
                        </a>
                      )}
                    </div>
                  </div>
                ) : loading ? (
                  <div className="grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-4 gap-2.5 sm:gap-4">
                    {[1, 2, 3, 4, 5, 6, 7, 8].map(i => (
                      <div key={i} className="bg-white dark:bg-[#181b22] rounded-2xl p-3 animate-pulse">
                        <div className="aspect-square bg-slate-100 dark:bg-[#222631] rounded-xl mb-2.5" />
                        <div className="h-3.5 bg-slate-100 dark:bg-[#222631] rounded w-4/5 mb-1.5" />
                        <div className="h-3.5 bg-slate-100 dark:bg-[#222631] rounded w-3/5 mb-3" />
                        <div className="flex items-center justify-between">
                          <div className="h-4 bg-slate-100 dark:bg-[#222631] rounded w-16" />
                          <div className="h-9 bg-slate-100 dark:bg-[#222631] rounded-xl w-9" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-4 gap-2.5 sm:gap-4">
                      {products.map(product => (
                        <ProductCard key={product.id} product={product} />
                      ))}
                    </div>

                    {hasMore && (
                      <div className="mt-8 sm:mt-10 flex flex-col items-center gap-2">
                        <button
                          type="button"
                          onClick={loadMore}
                          disabled={loadingMore}
                          className="min-h-[46px] px-8 py-2.5 bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 hover:bg-slate-900 hover:text-white hover:border-slate-900 dark:hover:bg-white dark:hover:text-slate-900 text-slate-900 dark:text-white font-semibold text-sm rounded-xl transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer shadow-2xs"
                        >
                          {loadingMore && (
                            <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                          )}
                          <span>Показати ще</span>
                        </button>
                        <span className="text-[11px] text-slate-400 dark:text-zinc-500 tabular-nums">
                          Показано {products.length} з {totalCount.toLocaleString('uk-UA')}
                        </span>
                      </div>
                    )}
                  </>
                )}

                {!loading && !fetchError && products.length === 0 && (
                  <div className="text-center py-14 px-4 bg-white dark:bg-[#181b22] rounded-2xl">
                    <Package size={36} className="mx-auto text-slate-300 dark:text-zinc-600 mb-3" strokeWidth={1.5} />
                    <h3 className="text-base font-display font-bold text-slate-900 dark:text-white mb-1">
                      {!searchQuery && activeFiltersCount === 0
                        ? 'Каталог оновлюється'
                        : 'Товарів не знайдено'}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mb-5">
                      {!searchQuery && activeFiltersCount === 0
                        ? 'Скоро тут зʼявляться нові позиції після оновлення прайсу'
                        : 'Спробуйте змінити запит або скинути фільтри'}
                    </p>
                    <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                      {(searchQuery || activeFiltersCount > 0) && (
                        <button
                          type="button"
                          onClick={() => (window.location.href = '/')}
                          className="min-h-[42px] px-5 py-2 bg-slate-900 dark:bg-blue-600 text-white font-semibold text-xs rounded-xl cursor-pointer"
                        >
                          Скинути фільтри
                        </button>
                      )}
                      {isAdmin && (
                        <Link
                          to="/admin"
                          className="min-h-[42px] inline-flex items-center gap-2 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs rounded-xl transition-colors"
                        >
                          <Settings size={15} />
                          <span>Імпортувати товари в адмінці</span>
                        </Link>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
};
