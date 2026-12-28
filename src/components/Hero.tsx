import React, { useState, useEffect } from 'react';
import { useShop } from '../context/ShopContext';
import { useCart } from '../context/CartContext';
import { supabase } from '../lib/supabaseClient';
import { triggerFlyToCart, Product } from '../lib/utils';
import {
  ShoppingCart,
  Truck,
  ShieldCheck,
  CreditCard,
  Headphones,
  Check,
  ChevronRight,
  ChevronLeft,
  ArrowDownRight
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { getSanitizedProductImage, getCuratedFallback } from '../services/productImageService';
import heroAutoStudio from '../assets/images/hero_auto_studio_1795890424612.jpg';
import heroPlumbingStudio from '../assets/images/hero_plumbing_studio_1795890424567.jpg';

const getFirstProductImage = (imgStr?: string, product?: any) => {
  if (product) return getSanitizedProductImage(product);
  if (!imgStr) return '';
  const parts = imgStr.split(/,(?=\s*(?:https?:|data:))/i);
  return parts[0]?.trim() || '';
};

export const Hero: React.FC = () => {
  const { mode, selectedCategory, setSelectedCategory, availableCategories } = useShop();
  const { addItem } = useCart();

  const [slideIndex, setSlideIndex] = useState(0);
  const [featuredProducts, setFeaturedProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [addedSlideId, setAddedSlideId] = useState<string | number | null>(null);

  useEffect(() => {
    const fetchFeatured = async () => {
      setLoading(true);
      try {
        const { data, error } = await supabase.from('products').select('*').eq('type', mode).limit(4);
        if (!error && data && data.length > 0) {
          setFeaturedProducts(
            data.map(p => ({ ...p, image: getSanitizedProductImage(p) })) as Product[]
          );
        } else {
          setFeaturedProducts([]);
        }
      } catch {
        setFeaturedProducts([]);
      } finally {
        setLoading(false);
        setSlideIndex(0);
      }
    };

    fetchFeatured();
  }, [mode]);

  useEffect(() => {
    if (featuredProducts.length <= 1) return;
    const interval = setInterval(() => {
      setSlideIndex(prev => (prev + 1) % featuredProducts.length);
    }, 6500);
    return () => clearInterval(interval);
  }, [featuredProducts]);

  const handleBuyNow = (product: Product, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleanImg = getFirstProductImage(product.image, product);
    triggerFlyToCart(cleanImg, e);
    addItem({ ...product, image: cleanImg });
    setAddedSlideId(product.id);
    setTimeout(() => setAddedSlideId(null), 1400);
  };

  const currentSlide = featuredProducts[slideIndex] || null;
  const heroBg = mode === 'auto' ? heroAutoStudio : heroPlumbingStudio;

  const quickCategories = React.useMemo(() => {
    const topReal = availableCategories.slice(0, 8).map(c => c.name);
    if (topReal.length > 0) return ['Всі', ...topReal];
    return mode === 'auto'
      ? ['Всі', 'Автомобільне кріплення', 'Деталі кузова', 'Двигун і ГРМ', 'Гальмівна система', 'Автоелектрика', 'Запчастини для агротехніки']
      : ['Всі', 'Вентиляція та димоходи', 'Латунні фітинги', 'Поліпропіленові труби й фітинги', 'Побутова електрика'];
  }, [availableCategories, mode]);

  return (
    <section className="w-full bg-[#f5f6f8] dark:bg-[#111318]">
      {/* MOBILE: Compact editorial showcase + category strip + Товар дня */}
      <div className="md:hidden px-3.5 pt-3 pb-2 space-y-3">
        {/* Studio Editorial Banner */}
        <div className="relative h-[166px] rounded-2xl overflow-hidden bg-[#12151c] border border-slate-200/20 dark:border-zinc-800/80 shadow-sm">
          <img
            src={heroBg}
            alt={mode === 'auto' ? 'Автозапчастини та деталі МТЗ' : 'Сантехніка та латунна арматура'}
            fetchPriority="high"
            decoding="async"
            className="absolute inset-0 w-full h-full object-cover object-right opacity-85"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0d1016]/95 via-[#0d1016]/75 to-[#0d1016]/15" />

          <div className="relative h-full p-4 flex flex-col justify-between max-w-[74%]">
            <div>
              <p className="text-[19px] font-display font-extrabold text-white leading-[1.18] tracking-tight" role="heading" aria-level={2}>
                {mode === 'auto' ? 'Запчастини для авто, МТЗ та ЮМЗ' : 'Сантехніка та системи опалення'}
              </p>
              <p className="text-[11px] text-zinc-300 mt-1.5 leading-snug">
                Власний склад деталей · Нова Пошта 1–2 дні
              </p>
            </div>

            <div>
              <button
                type="button"
                onClick={() => document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' })}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 bg-white text-slate-900 rounded-xl text-xs font-bold active:scale-95 transition-transform"
              >
                <span>До каталогу</span>
                <ArrowDownRight size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Clean single-line quick category rail (zero pills) */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {quickCategories.map((cat) => {
            const active = (cat === 'Всі' && !selectedCategory) || selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat === 'Всі' ? null : cat);
                  document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
                }}
                className={`shrink-0 whitespace-nowrap min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                  active
                    ? 'bg-slate-900 dark:bg-white border-slate-900 dark:border-white text-white dark:text-slate-900 font-semibold'
                    : 'bg-white dark:bg-[#181b22] border-slate-200/80 dark:border-zinc-800 text-slate-700 dark:text-zinc-300'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>

        {/* Single quiet Товар дня strip (only rendered when DB items exist) */}
        {(loading || currentSlide) && (
          <div className="bg-white dark:bg-[#181b22] border border-slate-200/75 dark:border-zinc-800/80 rounded-2xl p-2.5 flex items-center gap-3">
            <Link
              to={currentSlide ? `/product/${currentSlide.id}` : '/'}
              className="w-16 h-16 shrink-0 bg-[#f7f8fa] dark:bg-[#1f232c] rounded-xl flex items-center justify-center p-1.5"
            >
              {loading || !currentSlide ? (
                <div className="w-4 h-4 border-2 border-slate-300 border-t-slate-600 rounded-full animate-spin" />
              ) : (
                <img
                  src={getFirstProductImage(currentSlide.image, currentSlide)}
                  alt={currentSlide.name}
                  className="w-full h-full object-contain"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const fallback = getCuratedFallback(
                      currentSlide.name,
                      currentSlide.type,
                      currentSlide.category,
                      currentSlide.id
                    );
                    if (e.currentTarget.src !== fallback) e.currentTarget.src = fallback;
                  }}
                />
              )}
            </Link>

            {currentSlide ? (
              <Link to={`/product/${currentSlide.id}`} className="flex-1 min-w-0">
                <div className="text-[11px] text-slate-400 dark:text-zinc-500">
                  Товар дня {currentSlide.brand ? `· ${currentSlide.brand}` : ''}
                </div>
                <div className="text-xs font-medium text-slate-900 dark:text-zinc-100 line-clamp-1 mt-0.5">
                  {currentSlide.name}
                </div>
                <div className="text-sm font-display font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {currentSlide.price.toLocaleString('uk-UA')} ₴
                </div>
              </Link>
            ) : (
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="h-3 w-20 bg-slate-100 dark:bg-zinc-800 rounded animate-pulse" />
                <div className="h-3.5 w-40 bg-slate-100 dark:bg-zinc-800 rounded animate-pulse" />
              </div>
            )}

            <button
              type="button"
              onClick={(e) => currentSlide && handleBuyNow(currentSlide, e)}
              disabled={loading || !currentSlide}
              aria-label="Додати товар дня у кошик"
              className={`w-11 h-11 shrink-0 rounded-xl flex items-center justify-center transition-colors disabled:opacity-40 ${
                currentSlide && addedSlideId === currentSlide.id
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-900 dark:bg-blue-600 text-white active:scale-95'
              }`}
            >
              {currentSlide && addedSlideId === currentSlide.id ? <Check size={17} /> : <ShoppingCart size={17} />}
            </button>
          </div>
        )}
      </div>

      {/* DESKTOP: Editorial studio showcase + right Товар дня spotlight */}
      <div className="hidden md:block pt-5 pb-3">
        <div className="container mx-auto px-4 max-w-7xl space-y-4">
          <div className="grid grid-cols-12 gap-5 items-stretch">
            {/* Editorial Visual Showcase (expands full-width if Товар дня is unavailable) */}
            <div className={`${loading || currentSlide ? 'col-span-7 lg:col-span-8' : 'col-span-12'} relative rounded-2xl overflow-hidden bg-[#11151d] border border-slate-200/40 dark:border-zinc-800/80 min-h-[296px] flex flex-col justify-between p-7 lg:p-9`}>
              <img
                src={heroBg}
                alt={mode === 'auto' ? 'Автозапчастини та деталі МТЗ' : 'Сантехніка та латунна арматура'}
                className="absolute inset-0 w-full h-full object-cover object-right opacity-90"
              />
              <div className="absolute inset-0 bg-gradient-to-r from-[#0d1016]/95 via-[#0d1016]/75 to-[#0d1016]/20" />

              <div className="relative max-w-lg space-y-3">
                <h1 className="text-3xl lg:text-4xl font-display font-extrabold text-white tracking-tight leading-[1.14] text-balance">
                  {mode === 'auto'
                    ? 'Запчастини для авто, МТЗ та ЮМЗ'
                    : 'Сантехніка та системи опалення'}
                </h1>
                <p className="text-sm lg:text-base text-zinc-300 leading-relaxed">
                  Власний склад деталей у наявності. Щоденна відправка Новою Поштою по Україні.
                </p>
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' })}
                    className="inline-flex items-center gap-2 min-h-[42px] px-5 py-2.5 bg-white hover:bg-blue-50 text-slate-900 rounded-xl text-sm font-bold transition-colors cursor-pointer"
                  >
                    <span>Перейти до каталогу</span>
                    <ArrowDownRight size={16} />
                  </button>
                </div>
              </div>

              {/* Quiet trust credentials */}
              <div className="relative pt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-zinc-300">
                <span className="inline-flex items-center gap-1.5">
                  <Truck size={14} className="text-zinc-400" />
                  <span>Нова Пошта 1–2 дні</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CreditCard size={14} className="text-zinc-400" />
                  <span>Оплата при отриманні</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-zinc-400" />
                  <span>Гарантія 14 днів</span>
                </span>
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Headphones size={14} className="text-zinc-400" />
                  <span>+380 68 918 0637</span>
                </span>
              </div>
            </div>

            {/* Editorial Visual Showcase expands cleanly if Товар дня is unavailable, or shows right card when available */}
            {(loading || currentSlide) && (
              <div className="col-span-5 lg:col-span-4 bg-white dark:bg-[#181b22] border border-slate-200/75 dark:border-zinc-800/80 rounded-2xl p-5 flex flex-col justify-between">
                <div className="flex items-center justify-between pb-3">
                  <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">Товар дня</span>
                  {featuredProducts.length > 1 && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setSlideIndex(prev => (prev === 0 ? featuredProducts.length - 1 : prev - 1))
                        }
                        aria-label="Попередній"
                        className="w-8 h-8 flex items-center justify-center rounded-lg bg-[#f5f6f8] dark:bg-[#262b36] text-slate-600 dark:text-zinc-300 hover:bg-slate-200/70 dark:hover:bg-[#2d3340] cursor-pointer"
                      >
                        <ChevronLeft size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSlideIndex(prev => (prev + 1) % featuredProducts.length)}
                        aria-label="Наступний"
                        className="w-8 h-8 flex items-center justify-center rounded-lg bg-[#f5f6f8] dark:bg-[#262b36] text-slate-600 dark:text-zinc-300 hover:bg-slate-200/70 dark:hover:bg-[#2d3340] cursor-pointer"
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>

                <Link
                  to={currentSlide ? `/product/${currentSlide.id}` : '/'}
                  className="flex-1 min-h-[156px] bg-[#f7f8fa] dark:bg-[#1f232c] rounded-xl flex items-center justify-center p-4 mb-3.5 group"
                >
                  {loading || !currentSlide ? (
                    <div className="w-5 h-5 border-2 border-slate-300 border-t-slate-600 rounded-full animate-spin" />
                  ) : (
                    <img
                      src={getFirstProductImage(currentSlide.image, currentSlide)}
                      alt={currentSlide.name}
                      className="w-full h-36 object-contain group-hover:scale-105 transition-transform duration-300"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        const fallback = getCuratedFallback(
                          currentSlide.name,
                          currentSlide.type,
                          currentSlide.category,
                          currentSlide.id
                        );
                        if (e.currentTarget.src !== fallback) e.currentTarget.src = fallback;
                      }}
                    />
                  )}
                </Link>

                {currentSlide ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <Link
                        to={`/product/${currentSlide.id}`}
                        className="text-sm font-medium text-slate-900 dark:text-zinc-100 line-clamp-1 hover:text-blue-600"
                      >
                        {currentSlide.name}
                      </Link>
                      <div className="text-lg font-display font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                        {currentSlide.price.toLocaleString('uk-UA')} ₴
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => handleBuyNow(currentSlide, e)}
                      disabled={loading}
                      className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                        addedSlideId === currentSlide.id
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-900 hover:bg-blue-600 dark:bg-white dark:text-slate-900 dark:hover:bg-blue-500 dark:hover:text-white text-white'
                      }`}
                    >
                      {addedSlideId === currentSlide.id ? <Check size={14} /> : <ShoppingCart size={14} />}
                      <span>{addedSlideId === currentSlide.id ? 'Додано' : 'У кошик'}</span>
                    </button>
                  </div>
                ) : (
                  <div className="h-10 bg-slate-100 dark:bg-zinc-800 rounded-xl animate-pulse" />
                )}
              </div>
            )}
          </div>

          {/* Quick Categories Row */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pt-1">
            {quickCategories.map((cat) => {
              const active = (cat === 'Всі' && !selectedCategory) || selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(cat === 'Всі' ? null : cat);
                    document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                    active
                      ? 'bg-slate-900 dark:bg-white border-slate-900 dark:border-white text-white dark:text-slate-900 font-semibold'
                      : 'bg-white dark:bg-[#181b22] border-slate-200/75 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:border-slate-300 dark:hover:border-zinc-700'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
};
