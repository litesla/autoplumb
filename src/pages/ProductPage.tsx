import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { Product } from '../lib/utils';
import { getSanitizedProductGallery, getCuratedFallback } from '../services/productImageService';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import { ShoppingCart, ChevronLeft, ChevronRight, ArrowLeft, Package, ShieldCheck, Truck, Check, Heart } from 'lucide-react';
import { motion } from 'motion/react';
import { ProductCard } from '../components/ProductCard';
import { ProductReviews } from '../components/ProductReviews';
import { triggerHaptic } from '../lib/telegram';

const ProductPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { addItem } = useCart();
  const { isInWishlist, toggleWishlist } = useWishlist();
  const [product, setProduct] = useState<Product | null>(null);
  const [recommendedProducts, setRecommendedProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentImage, setCurrentImage] = useState(0);
  const [isAdded, setIsAdded] = useState(false);

  useEffect(() => {
    const fetchProduct = async () => {
      if (!id) return;
      try {
        const { data } = await supabase
          .from('products')
          .select('*')
          .eq('id', id)
          .single();

        if (data) {
          const productData = { ...data, image: data.image_url || data.image } as Product;
          setProduct(productData);
          fetchRecommended(productData.category, data.id);
        }
      } catch (error) {
        console.error('Error fetching product:', error);
      } finally {
        setLoading(false);
      }
    };

    const fetchRecommended = async (category: string, currentId: string) => {
      try {
        const { data } = await supabase
          .from('products')
          .select('*')
          .eq('category', category)
          .neq('id', currentId)
          .order('created_at', { ascending: false })
          .limit(12);

        if (data) {
          const productsData = data.map(doc => ({ ...doc, image: doc.image_url || doc.image } as Product));
          setRecommendedProducts(productsData);
        }
      } catch (error) {
        console.error('Error fetching recommended products:', error);
      }
    };

    fetchProduct();
    window.scrollTo(0, 0);
  }, [id]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#070b14] flex items-center justify-center">
        <div className="animate-spin rounded-full h-10 w-10 border-2 border-slate-300 border-t-blue-600" />
      </div>
    );
  }

  if (!product) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#070b14] flex flex-col items-center justify-center p-4 text-center">
        <h2 className="text-2xl font-display font-bold text-slate-900 dark:text-white mb-4">Товар не знайдено</h2>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="min-h-[44px] bg-blue-600 text-white px-6 py-2.5 rounded-xl font-bold hover:bg-blue-700 transition-colors cursor-pointer"
        >
          Повернутися на головну
        </button>
      </div>
    );
  }

  const images = getSanitizedProductGallery(product);
  const wishlisted = isInWishlist(product.id);

  const handleMainImageError = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const fallback = getCuratedFallback(
      product?.name || '',
      product?.type || 'auto',
      product?.category || '',
      product?.id || ''
    );
    if (e.currentTarget.src !== fallback) {
      e.currentTarget.src = fallback;
    } else {
      const nameLower = (product?.name || '').toLowerCase();
      const isWasher = nameLower.includes('шайб') || nameLower.includes('гравер') || nameLower.includes('гровер');
      e.currentTarget.src = isWasher
        ? '/images/washers_clean.jpg'
        : product?.type === 'plumbing'
        ? '/images/plumbing_valve_clean.jpg'
        : '/images/auto_bolts_clean.jpg';
    }
  };

  return (
    <div className="min-h-screen bg-[#f5f6f8] dark:bg-[#111318] flex flex-col transition-colors">
      <main className="flex-1 pt-4 sm:pt-8 pb-32 sm:pb-14">
        <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="min-h-[40px] inline-flex items-center gap-2 text-slate-500 dark:text-zinc-400 hover:text-blue-600 transition-colors mb-4 group cursor-pointer"
          >
            <ArrowLeft size={17} className="group-hover:-translate-x-1 transition-transform" />
            <span className="font-medium text-sm">Назад</span>
          </button>

          <div className="bg-white dark:bg-[#181b22] rounded-2xl overflow-hidden flex flex-col lg:flex-row">
            {/* Image Gallery */}
            <div className="lg:w-1/2 flex flex-col bg-[#f7f8fa] dark:bg-[#1f232c]">
              <div className="relative flex-1 flex items-center justify-center group min-h-[280px] sm:min-h-[380px] lg:min-h-[440px] p-5 sm:p-8">
                <motion.img
                  key={currentImage}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  src={images[currentImage]}
                  alt={product.name}
                  className="w-full h-full object-contain max-h-[340px] lg:max-h-[420px]"
                  referrerPolicy="no-referrer"
                  onError={handleMainImageError}
                />

                {images.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setCurrentImage(prev => (prev === 0 ? images.length - 1 : prev - 1))}
                      className="w-10 h-10 flex items-center justify-center absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 bg-white/90 dark:bg-zinc-900/90 backdrop-blur-md rounded-xl shadow-md hover:bg-white dark:hover:bg-zinc-800 transition-all active:scale-95 text-slate-900 dark:text-white cursor-pointer border border-slate-200/60 dark:border-zinc-700"
                      aria-label="Попереднє фото"
                    >
                      <ChevronLeft size={20} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentImage(prev => (prev === images.length - 1 ? 0 : prev + 1))}
                      className="w-10 h-10 flex items-center justify-center absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 bg-white/90 dark:bg-zinc-900/90 backdrop-blur-md rounded-xl shadow-md hover:bg-white dark:hover:bg-zinc-800 transition-all active:scale-95 text-slate-900 dark:text-white cursor-pointer border border-slate-200/60 dark:border-zinc-700"
                      aria-label="Наступне фото"
                    >
                      <ChevronRight size={20} />
                    </button>

                    <div className="sm:hidden absolute bottom-3 left-1/2 -translate-x-1/2 flex gap-1.5">
                      {images.map((_, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setCurrentImage(i)}
                          aria-label={`Фото ${i + 1}`}
                          className={`h-1.5 rounded-full transition-all duration-300 ${
                            currentImage === i ? 'bg-blue-600 w-5' : 'bg-slate-300 dark:bg-zinc-600 w-1.5'
                          }`}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>

              {images.length > 1 && (
                <div className="hidden sm:flex items-center justify-center gap-2.5 p-4 border-t border-slate-200/60 dark:border-zinc-800 bg-white/50 dark:bg-zinc-900/40">
                  {images.map((img, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setCurrentImage(i)}
                      className={`w-14 h-14 rounded-xl border-2 p-1 bg-white dark:bg-zinc-800 transition-all cursor-pointer overflow-hidden ${
                        currentImage === i
                          ? 'border-blue-600 ring-2 ring-blue-500/20 scale-105'
                          : 'border-slate-200 dark:border-zinc-700 opacity-70 hover:opacity-100'
                      }`}
                    >
                      <img src={img} alt={`Мініатюра ${i + 1}`} className="w-full h-full object-contain" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Product Details */}
            <div className="lg:w-1/2 p-5 sm:p-8 lg:p-10 flex flex-col">
              <div className="mb-5">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2.5">
                    <span className="px-2.5 py-1 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 text-[11px] font-bold uppercase tracking-wider rounded-lg">
                      {product.category}
                    </span>
                    {product.brand && (
                      <span className="text-xs font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wider">
                        {product.brand}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('selection');
                      toggleWishlist(product);
                    }}
                    aria-label={wishlisted ? 'Видалити з вибраного' : 'У вибране'}
                    className={`w-10 h-10 rounded-xl flex items-center justify-center border transition-colors cursor-pointer ${
                      wishlisted
                        ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-500'
                        : 'bg-slate-50 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-500 hover:text-rose-500'
                    }`}
                  >
                    <Heart size={18} className={wishlisted ? 'fill-rose-500 text-rose-500' : ''} />
                  </button>
                </div>

                <h1 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white leading-tight mb-3 text-balance">
                  {product.name}
                </h1>

                <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500 dark:text-zinc-400">
                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-bold">
                    <Check size={13} strokeWidth={2.5} />
                    <span>В наявності</span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-[11px]">Арт. {product.article || `AP-${product.id}`}</span>
                </div>
              </div>

              <div className="text-3xl sm:text-4xl font-display font-extrabold text-slate-900 dark:text-white mb-6 tabular-nums tracking-tight">
                {product.price.toLocaleString('uk-UA')}{' '}
                <span className="text-lg font-medium text-slate-500 dark:text-zinc-400">грн</span>
              </div>

              <div className="flex-1 mb-6">
                <h4 className="font-display font-bold text-slate-900 dark:text-white mb-2 flex items-center gap-2 text-sm">
                  <Package size={16} className="text-blue-600 dark:text-blue-400" />
                  <span>Опис товару</span>
                </h4>
                <div className="text-slate-600 dark:text-zinc-400 leading-relaxed whitespace-pre-line text-sm sm:text-base">
                  {product.description ||
                    'Оригінальна заводська деталь. Відповідає стандартам якості та надійності. Щоденна відправка по Україні.'}
                </div>
              </div>

              {/* Guarantees */}
              <div className="grid grid-cols-2 gap-3 mb-6">
                <div className="flex items-center gap-2.5 p-3 bg-slate-50 dark:bg-zinc-800/50 rounded-xl border border-slate-100 dark:border-zinc-800">
                  <ShieldCheck className="text-blue-600 dark:text-blue-400 shrink-0" size={20} />
                  <div className="text-xs">
                    <div className="font-bold text-slate-900 dark:text-white">Гарантія якості</div>
                    <div className="text-slate-500 dark:text-zinc-400 text-[11px]">14 днів на повернення</div>
                  </div>
                </div>
                <div className="flex items-center gap-2.5 p-3 bg-slate-50 dark:bg-zinc-800/50 rounded-xl border border-slate-100 dark:border-zinc-800">
                  <Truck className="text-blue-600 dark:text-blue-400 shrink-0" size={20} />
                  <div className="text-xs">
                    <div className="font-bold text-slate-900 dark:text-white">Швидка доставка</div>
                    <div className="text-slate-500 dark:text-zinc-400 text-[11px]">Нова Пошта 1–2 дні</div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('medium');
                    addItem(product);
                    setIsAdded(true);
                    setTimeout(() => setIsAdded(false), 1800);
                  }}
                  className={`flex-1 min-h-[48px] py-3.5 rounded-xl font-bold text-sm sm:text-base shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer ${
                    isAdded
                      ? 'bg-emerald-600 text-white'
                      : 'bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white'
                  }`}
                >
                  {isAdded ? (
                    <>
                      <Check size={18} />
                      <span>Додано до кошика!</span>
                    </>
                  ) : (
                    <>
                      <ShoppingCart size={18} />
                      <span>Додати до кошика</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    addItem(product);
                    navigate('/checkout');
                  }}
                  className="flex-1 min-h-[48px] bg-slate-900 hover:bg-slate-800 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-white py-3.5 rounded-xl font-bold text-sm sm:text-base active:scale-[0.98] transition-all cursor-pointer"
                >
                  Купити зараз
                </button>
              </div>
            </div>
          </div>

          {/* Mobile Sticky Buy Bar (sits cleanly above 56px BottomNav) */}
          <div className="sm:hidden fixed bottom-14 left-0 right-0 z-40 bg-white/95 dark:bg-[#181b22]/95 backdrop-blur-lg border-t border-slate-200/70 dark:border-zinc-800 px-3.5 py-2 flex items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">Ціна</div>
              <div className="text-lg font-display font-extrabold text-slate-900 dark:text-white leading-tight tabular-nums">
                {product.price.toLocaleString('uk-UA')} <span className="text-xs font-medium text-slate-500">грн</span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('medium');
                  addItem(product);
                  setIsAdded(true);
                  setTimeout(() => setIsAdded(false), 1800);
                }}
                className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  isAdded ? 'bg-emerald-600 text-white' : 'bg-blue-600 text-white active:scale-95'
                }`}
              >
                {isAdded ? <Check size={16} /> : <ShoppingCart size={16} />}
                <span>{isAdded ? 'Додано' : 'У кошик'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  addItem(product);
                  navigate('/checkout');
                }}
                className="min-h-[44px] px-4 py-2 bg-slate-900 dark:bg-zinc-800 text-white rounded-xl text-xs font-bold active:scale-95 transition-all cursor-pointer"
              >
                Купити
              </button>
            </div>
          </div>

          {/* Recommended Products */}
          {recommendedProducts.length > 0 && (
            <div className="mt-10 sm:mt-14">
              <div className="flex items-center justify-between mb-5">
                <h2 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
                  Схожі товари
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const el = document.getElementById('recommended-scroll');
                      if (el) el.scrollBy({ left: -320, behavior: 'smooth' });
                    }}
                    aria-label="Назад"
                    className="w-9 h-9 flex items-center justify-center bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-900 dark:text-white cursor-pointer"
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const el = document.getElementById('recommended-scroll');
                      if (el) el.scrollBy({ left: 320, behavior: 'smooth' });
                    }}
                    aria-label="Вперед"
                    className="w-9 h-9 flex items-center justify-center bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-900 dark:text-white cursor-pointer"
                  >
                    <ChevronRight size={18} />
                  </button>
                </div>
              </div>

              <div
                id="recommended-scroll"
                className="flex overflow-x-auto pb-4 gap-3 sm:gap-5 scrollbar-hide snap-x snap-mandatory"
              >
                {recommendedProducts.map(recProduct => (
                  <div key={recProduct.id} className="w-[212px] sm:w-[272px] shrink-0 snap-start">
                    <ProductCard product={recProduct} />
                  </div>
                ))}
              </div>
            </div>
          )}

          <ProductReviews productId={product.id.toString()} />
        </div>
      </main>
    </div>
  );
};

export default ProductPage;
