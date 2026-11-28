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
  ChevronLeft
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { getSanitizedProductImage, getCuratedFallback } from '../services/productImageService';

const getFirstProductImage = (imgStr?: string, product?: any) => {
  if (product) return getSanitizedProductImage(product);
  if (!imgStr) return '';
  const parts = imgStr.split(/,(?=\s*(?:https?:|data:))/i);
  return parts[0]?.trim() || '';
};

export const Hero: React.FC = () => {
  const { mode, selectedCategory, setSelectedCategory } = useShop();
  const { addItem } = useCart();

  const [slideIndex, setSlideIndex] = useState(0);
  const [featuredProducts, setFeaturedProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [addedSlideId, setAddedSlideId] = useState<string | number | null>(null);

  const fallbackAuto: Product[] = [
    {
      id: 'fallback-auto-1',
      name: 'Акумулятор Premium Gold 12V 60Ah',
      price: 3450,
      category: 'Акумулятори',
      description: 'Надійний пуск у будь-який мороз.',
      image: '/images/car_battery_clean.jpg',
      stock: 12,
      type: 'auto',
      brand: 'Premium Gold',
      article: 'PG-60AH'
    },
    {
      id: 'fallback-auto-2',
      name: 'Тяга навіски та зчеплення МТЗ посилена',
      price: 1290,
      category: 'Трактори МТЗ',
      description: 'Кована сталь, посилене зʼєднання.',
      image: '/images/tractor_hitch_clean.jpg',
      stock: 25,
      type: 'auto',
      brand: 'МТЗ',
      article: 'MTZ-014'
    }
  ];

  const fallbackPlumb: Product[] = [
    {
      id: 'fallback-plumb-1',
      name: 'Змішувач для кухні Flexible Aqua хромований',
      price: 1890,
      category: 'Змішувачі',
      description: 'Гнучкий вилив, керамічний картридж.',
      image: '/images/plumbing_faucet_clean.jpg',
      stock: 15,
      type: 'plumbing',
      brand: 'AquaFit',
      article: 'AQ-7201'
    },
    {
      id: 'fallback-plumb-2',
      name: 'Радіатор алюмінієвий секційний 500/100',
      price: 2450,
      category: 'Опалення',
      description: 'Висока тепловіддача та надійність.',
      image: '/images/heating_radiator_clean.jpg',
      stock: 8,
      type: 'plumbing',
      brand: 'Valtec',
      article: 'VT-404'
    }
  ];

  useEffect(() => {
    const fetchFeatured = async () => {
      setLoading(true);
      try {
        const { data } = await supabase.from('products').select('*').eq('type', mode).limit(4);
        if (data && data.length > 0) {
          setFeaturedProducts(
            data.map(p => ({ ...p, image: getSanitizedProductImage(p) })) as Product[]
          );
        } else {
          setFeaturedProducts(mode === 'auto' ? fallbackAuto : fallbackPlumb);
        }
      } catch {
        setFeaturedProducts(mode === 'auto' ? fallbackAuto : fallbackPlumb);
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

  const currentSlide = featuredProducts[slideIndex] || (mode === 'auto' ? fallbackAuto[0] : fallbackPlumb[0]);

  const quickCategories =
    mode === 'auto'
      ? ['Всі', 'Трактори МТЗ', 'Запчастини ЮМЗ', 'Акумулятори', 'Автохімія та оливи', 'Фільтри', 'Електрообладнання']
      : ['Всі', 'Змішувачі', 'Опалення', 'Радіатори', 'Труби та фітинги', 'Водонагрівачі', 'Каналізація'];

  return (
    <section className="w-full bg-[#f5f6f8] dark:bg-[#111318]">
      {/* MOBILE: Zero-bloat category bar + compact featured strip */}
      <div className="md:hidden px-3.5 pt-3 pb-2 space-y-3">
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
                className={`shrink-0 min-h-[36px] px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors ${
                  active
                    ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-semibold'
                    : 'bg-white dark:bg-[#181b22] text-slate-700 dark:text-zinc-300'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>

        {/* Single quiet featured item strip on mobile */}
        <div className="bg-white dark:bg-[#181b22] rounded-2xl p-3 flex items-center gap-3">
          <Link
            to={currentSlide.id.toString().startsWith('fallback-') ? '/' : `/product/${currentSlide.id}`}
            className="w-16 h-16 shrink-0 bg-[#f7f8fa] dark:bg-[#1f232c] rounded-xl flex items-center justify-center p-1.5"
          >
            {loading ? (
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

          <Link
            to={currentSlide.id.toString().startsWith('fallback-') ? '/' : `/product/${currentSlide.id}`}
            className="flex-1 min-w-0"
          >
            <div className="text-[11px] text-slate-400 dark:text-zinc-500">Товар дня</div>
            <div className="text-xs font-medium text-slate-900 dark:text-zinc-100 line-clamp-1">
              {currentSlide.name}
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {currentSlide.price.toLocaleString('uk-UA')} ₴
            </div>
          </Link>

          <button
            type="button"
            onClick={(e) => handleBuyNow(currentSlide, e)}
            disabled={loading}
            aria-label="Додати товар дня у кошик"
            className={`w-10 h-10 shrink-0 rounded-xl flex items-center justify-center transition-colors ${
              addedSlideId === currentSlide.id
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 dark:bg-[#262b36] text-slate-800 dark:text-zinc-100'
            }`}
          >
            {addedSlideId === currentSlide.id ? <Check size={16} /> : <ShoppingCart size={16} />}
          </button>
        </div>
      </div>

      {/* DESKTOP: Calm, airy editorial storefront banner */}
      <div className="hidden md:block bg-white dark:bg-[#181b22] border-b border-slate-200/70 dark:border-zinc-800/80">
        <div className="container mx-auto px-4 py-8 lg:py-10 max-w-7xl">
          <div className="grid grid-cols-12 gap-8 items-center">
            <div className="col-span-7 space-y-5">
              <div className="space-y-2.5">
                <h1 className="text-3xl lg:text-4xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight leading-[1.15] text-balance">
                  {mode === 'auto'
                    ? 'Запчастини для авто, МТЗ та ЮМЗ'
                    : 'Сантехніка та системи опалення'}
                </h1>
                <p className="text-sm lg:text-base text-slate-500 dark:text-zinc-400 max-w-xl">
                  Понад 11 000 позицій у наявності на складі. Щоденна відправка Новою Поштою по Україні.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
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
                      className={`px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-semibold'
                          : 'bg-[#f5f6f8] dark:bg-[#222631] text-slate-700 dark:text-zinc-300 hover:bg-slate-200/70 dark:hover:bg-[#2a2f3d]'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>

              {/* Quiet single-row trust credentials without heavy boxes */}
              <div className="pt-2 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-500 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <Truck size={14} className="text-slate-400" />
                  <span>Нова Пошта 1–2 дні</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CreditCard size={14} className="text-slate-400" />
                  <span>Оплата при отриманні</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-slate-400" />
                  <span>Гарантія 14 днів</span>
                </span>
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Headphones size={14} className="text-slate-400" />
                  <span>+380 68 918 0637</span>
                </span>
              </div>
            </div>

            {/* Clean Right Spotlight */}
            <div className="col-span-5 flex justify-end">
              <div className="w-full max-w-md bg-[#f7f8fa] dark:bg-[#1f232c] rounded-2xl p-4 sm:p-5">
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
                        className="w-7 h-7 flex items-center justify-center rounded-lg bg-white dark:bg-[#262b36] text-slate-600 dark:text-zinc-300 cursor-pointer"
                      >
                        <ChevronLeft size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSlideIndex(prev => (prev + 1) % featuredProducts.length)}
                        aria-label="Наступний"
                        className="w-7 h-7 flex items-center justify-center rounded-lg bg-white dark:bg-[#262b36] text-slate-600 dark:text-zinc-300 cursor-pointer"
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>

                <Link
                  to={currentSlide.id.toString().startsWith('fallback-') ? '/' : `/product/${currentSlide.id}`}
                  className="block h-44 bg-white dark:bg-[#181b22] rounded-xl flex items-center justify-center p-4 mb-3.5"
                >
                  {loading ? (
                    <div className="w-5 h-5 border-2 border-slate-300 border-t-slate-600 rounded-full animate-spin" />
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

                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      to={currentSlide.id.toString().startsWith('fallback-') ? '/' : `/product/${currentSlide.id}`}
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
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
