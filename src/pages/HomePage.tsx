import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Hero } from '../components/Hero';
import { ProductCard } from '../components/ProductCard';
import { FilterSidebar, DesktopFilterSidebar } from '../components/FilterSidebar';
import { RecommendationCarousel } from '../components/RecommendationCarousel';
import { useShop } from '../context/ShopContext';
import { Product, getExpandedSearchTerms, getSearchKeywords } from '../lib/utils';
import { SlidersHorizontal, Package, AlertTriangle, Settings } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { getFirestoreConsoleUrl } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { getSanitizedProductImage } from '../services/productImageService';
import { updatePageMeta } from '../lib/seo';

const ITEMS_PER_PAGE = 24;

export const HomePage: React.FC = () => {
  const { mode, setMode, searchQuery, selectedCategory, setSelectedCategory, priceRange, selectedBrands, availableBrands, resetFilters } = useShop();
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
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(searchQuery);

  const [topRecs, setTopRecs] = useState<Product[]>([]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchQuery(searchQuery), searchQuery ? 220 : 0);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Keep URL query params synchronized for shareable/bookmarkable category & section views
  useEffect(() => {
    if (typeof window === 'undefined' || window.location.pathname !== '/') return;
    try {
      const url = new URL(window.location.href);
      if (mode === 'plumbing') url.searchParams.set('mode', 'plumbing');
      else url.searchParams.delete('mode');
      if (selectedCategory) url.searchParams.set('category', selectedCategory);
      else url.searchParams.delete('category');
      const nextUrl = url.pathname + (url.search ? url.search : '');
      if (nextUrl !== window.location.pathname + window.location.search) {
        window.history.replaceState(null, '', nextUrl);
      }
    } catch {}
  }, [mode, selectedCategory]);

  // Respond to browser back/forward navigation on query params
  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname !== '/') return;
      const params = new URLSearchParams(window.location.search);
      const urlMode = params.get('mode');
      if (urlMode === 'auto' || urlMode === 'plumbing') setMode(urlMode);
      setSelectedCategory(params.get('category')?.trim() || null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [setMode, setSelectedCategory]);

  useEffect(() => {
    const title =
      mode === 'plumbing'
        ? selectedCategory
          ? `${selectedCategory} — сантехніка у Сквирі | Autoplamb`
          : 'Сантехніка, змішувачі та опалення у Сквирі — Autoplamb'
        : selectedCategory
          ? `${selectedCategory} — автозапчастини у Сквирі | Autoplamb`
          : 'Autoplamb — автозапчастини МТЗ/ЮМЗ та сантехніка у Сквирі';
    const description =
      mode === 'plumbing'
        ? 'Сантехніка, змішувачі, крани, насоси та радіатори опалення у Сквирі. Autoplamb — доставка Новою Поштою по Україні.'
        : 'Autoplamb — магазин автозапчастин для авто й тракторів МТЗ та ЮМЗ, сантехніки у Сквирі, Київська область. Доставка Новою Поштою по Україні, оплата при отриманні.';
    updatePageMeta({ title, description, canonicalPath: '/' });
  }, [mode, selectedCategory]);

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

  const fetchProducts = async (pageNumber: number, isInitial = false) => {
    if (isInitial) {
      setLoading(true);
      setFetchError(null);
    } else {
      setLoadingMore(true);
    }

    try {
      let query = supabase.from('products').select('*', { count: 'exact' });
      if (mode) query = query.eq('type', mode);
      if (selectedCategory) query = query.eq('category', selectedCategory);
      if (priceRange) query = query.gte('price', priceRange[0]).lte('price', priceRange[1]);
      if (selectedBrands && selectedBrands.length > 0) query = query.in('brand', selectedBrands);

      if (debouncedSearchQuery) {
        const words = getSearchKeywords(debouncedSearchQuery);
        if (words.length > 0) {
          words.forEach(word => {
            const expanded = getExpandedSearchTerms(word);
            if (expanded.length > 0) {
              const orConditions = expanded
                .map(term => `name.ilike.%${term}%,description.ilike.%${term}%,brand.ilike.%${term}%,article.ilike.%${term}%`)
                .join(',');
              query = query.or(orConditions);
            }
          });
        } else {
          const expanded = getExpandedSearchTerms(debouncedSearchQuery);
          if (expanded.length > 0) {
            const orConditions = expanded
              .map(term => `name.ilike.%${term}%,description.ilike.%${term}%,brand.ilike.%${term}%,article.ilike.%${term}%`)
              .join(',');
            query = query.or(orConditions);
          }
        }
      }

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

      if (error) throw error;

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

        setHasMore(count !== null ? (pageNumber + 1) * ITEMS_PER_PAGE < count : data.length === ITEMS_PER_PAGE);
        if (count !== null) setTotalCount(count);
      }
    } catch (error) {
      console.error('Error fetching products:', error);
      setFetchError((error as { message?: string })?.message || 'Не вдалося завантажити каталог. Спробуйте пізніше.');
      if (isInitial) { setProducts([]); setTotalCount(0); setHasMore(false); }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    setPage(0);
    fetchProducts(0, true);
  }, [mode, debouncedSearchQuery, selectedCategory, priceRange[0], priceRange[1], JSON.stringify(selectedBrands), sortBy]);

  const loadMore = () => {
    const nextPage = page + 1;
    setPage(nextPage);
    fetchProducts(nextPage);
  };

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
      <Hero />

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
                <div className="flex items-baseline gap-2.5">
                  <h2 className="text-lg sm:text-2xl font-display font-bold text-slate-900 dark:text-white tracking-tight">
                    {selectedCategory || (mode === 'auto' ? 'Автозапчастини' : 'Сантехніка')}
                  </h2>
                  <span className="text-xs text-slate-400 dark:text-zinc-500 tabular-nums">
                    {totalCount.toLocaleString('uk-UA')}
                  </span>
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
                      { id: 'popular', label: 'Популярні' },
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
                          onClick={resetFilters}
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
