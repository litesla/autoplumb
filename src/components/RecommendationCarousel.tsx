import React, { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, ShoppingCart, Check } from 'lucide-react';
import { Product, triggerFlyToCart } from '../lib/utils';
import { useCart } from '../context/CartContext';
import { getSanitizedProductImage, getCuratedFallback } from '../services/productImageService';
import { triggerHaptic } from '../lib/telegram';

interface RecommendationCarouselProps {
  id: string;
  title: string;
  subtitle?: string;
  products: Product[];
}

export const RecommendationCarousel: React.FC<RecommendationCarouselProps> = ({
  id,
  title,
  products
}) => {
  const navigate = useNavigate();
  const { addItem } = useCart();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [addedId, setAddedId] = useState<string | number | null>(null);

  const scroll = (direction: 'left' | 'right') => {
    triggerHaptic('light');
    if (!scrollContainerRef.current) return;
    scrollContainerRef.current.scrollBy({
      left: direction === 'left' ? -300 : 300,
      behavior: 'smooth'
    });
  };

  const handleAddToCart = (product: Product, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    triggerHaptic('medium');
    const cleanImg = getSanitizedProductImage(product);
    triggerFlyToCart(cleanImg, e);
    addItem({ ...product, image: cleanImg });
    setAddedId(product.id);
    setTimeout(() => setAddedId(null), 1300);
  };

  return (
    <section className="py-4 sm:py-7 bg-[#f5f6f8] dark:bg-[#111318]">
      <div className="container mx-auto px-3.5 sm:px-4 max-w-7xl">
        <div className="flex items-center justify-between mb-3 sm:mb-4">
          <h3 className="text-base sm:text-xl font-display font-bold text-slate-900 dark:text-white tracking-tight">
            {title}
          </h3>

          <div className="hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => scroll('left')}
              aria-label="Попередні"
              className="w-8 h-8 flex items-center justify-center rounded-xl bg-white dark:bg-[#181b22] text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] cursor-pointer"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              onClick={() => scroll('right')}
              aria-label="Наступні"
              className="w-8 h-8 flex items-center justify-center rounded-xl bg-white dark:bg-[#181b22] text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] cursor-pointer"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        <div
          id={id}
          ref={scrollContainerRef}
          className="flex overflow-x-auto gap-2.5 sm:gap-4 pb-1 scrollbar-hide snap-x snap-mandatory scroll-smooth"
        >
          {products.map((product) => {
            const cleanImg = getSanitizedProductImage(product);
            const isAdded = addedId === product.id;

            return (
              <article
                key={product.id}
                onClick={() => navigate(`/product/${product.id}`)}
                className="group shrink-0 w-[166px] sm:w-[228px] snap-start bg-white dark:bg-[#181b22] border border-slate-200/75 dark:border-zinc-800/80 rounded-2xl p-2.5 sm:p-3.5 flex flex-col cursor-pointer transition-all duration-200 active:scale-[0.985] md:active:scale-100 md:hover:-translate-y-0.5 md:hover:shadow-[0_10px_28px_-10px_rgba(15,23,42,0.12)]"
              >
                <div className="aspect-square bg-[#f7f8fa] dark:bg-[#1f232c] rounded-xl p-2.5 flex items-center justify-center overflow-hidden mb-2.5">
                  <img
                    src={cleanImg}
                    alt={product.name}
                    className="w-full h-full object-contain md:group-hover:scale-105 transition-transform duration-300"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      const fb = getCuratedFallback(product.name, product.type, product.category, product.id);
                      if (e.currentTarget.src !== fb) e.currentTarget.src = fb;
                    }}
                  />
                </div>

                {(product.brand || product.category) && (
                  <div className="text-[11px] text-slate-400 dark:text-zinc-500 truncate mb-0.5">
                    {product.brand || product.category}
                  </div>
                )}

                <h4 className="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-zinc-200 line-clamp-2 leading-[1.35] min-h-[2.2rem] mb-2">
                  {product.name}
                </h4>

                <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                  <span className="text-sm sm:text-base font-display font-bold text-slate-900 dark:text-white tabular-nums">
                    {product.price.toLocaleString('uk-UA')} ₴
                  </span>

                  <button
                    type="button"
                    onClick={(e) => handleAddToCart(product, e)}
                    aria-label="У кошик"
                    className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors cursor-pointer shrink-0 active:scale-95 ${
                      isAdded
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 hover:bg-slate-900 hover:text-white dark:bg-[#222631] dark:text-zinc-200 dark:hover:bg-white dark:hover:text-slate-900 text-slate-700'
                    }`}
                  >
                    {isAdded ? <Check size={16} /> : <ShoppingCart size={16} />}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
};
