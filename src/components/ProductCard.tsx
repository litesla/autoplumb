import React, { useState } from 'react';
import { ShoppingCart, Check, Package, Heart } from 'lucide-react';
import { Product, triggerFlyToCart } from '../lib/utils';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import { useNavigate } from 'react-router-dom';
import { getSanitizedProductImage, getCuratedFallback } from '../services/productImageService';
import { triggerHaptic } from '../lib/telegram';

interface ProductCardProps {
  product: Product;
  showButtons?: boolean;
}

export const ProductCard: React.FC<ProductCardProps> = ({ product }) => {
  const { addItem } = useCart();
  const { isInWishlist, toggleWishlist } = useWishlist();
  const navigate = useNavigate();
  const initialImage = getSanitizedProductImage(product);
  const [currentImg, setCurrentImg] = useState(initialImage);
  const [hasFailed, setHasFailed] = useState(false);
  const [isAdded, setIsAdded] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);

  const wishlisted = isInWishlist(product.id);

  React.useEffect(() => {
    setCurrentImg(getSanitizedProductImage(product));
    setHasFailed(false);
    setImgLoaded(false);
  }, [product.id, product.image, product.image_url]);

  const handleCardClick = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest('button')) {
      triggerHaptic('light');
      navigate(`/product/${product.id}`);
    }
  };

  const handleAddToCart = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    triggerHaptic('medium');
    triggerFlyToCart(currentImg, e);
    addItem({ ...product, image: currentImg });
    setIsAdded(true);
    setTimeout(() => setIsAdded(false), 1400);
  };

  const handleToggleWishlist = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    triggerHaptic('selection');
    toggleWishlist({ ...product, image: currentImg });
  };

  const handleImageError = () => {
    const nameLower = (product.name || '').toLowerCase();
    const isWasher = nameLower.includes('шайб') || nameLower.includes('гравер') || nameLower.includes('гровер');
    const localSafe = isWasher
      ? '/images/washers_clean.jpg'
      : product.type === 'plumbing'
      ? '/images/plumbing_valve_clean.jpg'
      : '/images/auto_bolts_clean.jpg';

    if (!hasFailed) {
      setHasFailed(true);
      const fallback = getCuratedFallback(product.name, product.type, product.category, product.id);
      if (fallback && fallback !== currentImg) {
        setCurrentImg(fallback);
      } else {
        setCurrentImg(localSafe);
      }
    } else if (currentImg !== localSafe) {
      setCurrentImg(localSafe);
    }
  };

  return (
    <article
      onClick={handleCardClick}
      className="group bg-white dark:bg-[#181b22] rounded-2xl p-2.5 sm:p-3.5 h-full flex flex-col cursor-pointer transition-shadow duration-200 hover:shadow-[0_8px_24px_-8px_rgba(15,23,42,0.09)] relative"
    >
      {/* Photo Stage */}
      <div className="aspect-square bg-[#f7f8fa] dark:bg-[#1f232c] rounded-xl relative overflow-hidden flex items-center justify-center p-3 mb-2.5">
        {currentImg ? (
          <img
            src={currentImg}
            alt={product.name}
            className={`w-full h-full object-contain transition-all duration-300 group-hover:scale-105 ${
              imgLoaded ? 'opacity-100 scale-100' : 'opacity-0 scale-95'
            }`}
            loading="lazy"
            referrerPolicy="no-referrer"
            onLoad={() => setImgLoaded(true)}
            onError={handleImageError}
          />
        ) : (
          <Package size={30} strokeWidth={1.5} className="text-slate-300 dark:text-zinc-600" />
        )}

        <button
          type="button"
          onClick={handleToggleWishlist}
          aria-label={wishlisted ? 'Видалити з вибраного' : 'У вибране'}
          className={`absolute top-1.5 right-1.5 w-8 h-8 rounded-lg flex items-center justify-center transition-all cursor-pointer ${
            wishlisted
              ? 'text-rose-500 bg-white/90 dark:bg-[#181b22]/90 opacity-100'
              : 'text-slate-400 hover:text-rose-500 bg-white/75 dark:bg-[#181b22]/75 md:opacity-0 md:group-hover:opacity-100'
          }`}
        >
          <Heart size={15} className={wishlisted ? 'fill-rose-500 text-rose-500' : ''} />
        </button>
      </div>

      {/* Product Info */}
      <div className="flex flex-col flex-1 justify-between gap-2">
        <div>
          <h3 className="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-zinc-200 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors line-clamp-2 leading-snug min-h-[2.2rem]">
            {product.name}
          </h3>
          {(product.brand || product.article) && (
            <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-zinc-500 mt-1 truncate">
              {product.brand && <span className="truncate">{product.brand}</span>}
              {product.brand && product.article && <span>·</span>}
              {product.article && <span className="font-mono text-[10px] truncate">{product.article}</span>}
            </div>
          )}
        </div>

        {/* Calm Price & Cart Row */}
        <div className="flex items-center justify-between gap-2 pt-1 mt-auto">
          <div className="text-sm sm:text-base font-display font-bold text-slate-900 dark:text-white tabular-nums">
            {product.price.toLocaleString('uk-UA')} ₴
          </div>

          <button
            type="button"
            onClick={handleAddToCart}
            aria-label="Додати в кошик"
            className={`min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-xl flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              isAdded
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 hover:bg-slate-900 hover:text-white dark:bg-[#222631] dark:text-zinc-200 dark:hover:bg-white dark:hover:text-slate-900 text-slate-800'
            }`}
          >
            {isAdded ? <Check size={15} /> : <ShoppingCart size={15} />}
            <span className="hidden sm:inline">{isAdded ? 'Додано' : 'Купити'}</span>
          </button>
        </div>
      </div>
    </article>
  );
};
