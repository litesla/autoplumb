import React, { useState } from 'react';
import { ShoppingCart, Check, Package, Heart } from 'lucide-react';
import { Product, triggerFlyToCart } from '../lib/utils';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import { useNavigate, Link } from 'react-router-dom';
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
  const imgRef = React.useRef<HTMLImageElement>(null);
  const prevImgRef = React.useRef(initialImage);

  const wishlisted = isInWishlist(product.id);
  const isOutOfStock = typeof product.stock === 'number' && Number.isFinite(product.stock) && product.stock <= 0;
  const productUrl = `/product/${encodeURIComponent(String(product.id))}`;

  React.useEffect(() => {
    const nextImg = getSanitizedProductImage(product);
    if (nextImg !== prevImgRef.current) {
      prevImgRef.current = nextImg;
      setCurrentImg(nextImg);
      setHasFailed(false);
      setImgLoaded(false);
    }
  }, [product.id, product.image, product.image_url]);

  React.useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [currentImg]);

  const handleCardClick = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest('button, a')) {
      triggerHaptic('light');
      navigate(productUrl);
    }
  };

  const handleAddToCart = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isOutOfStock) return;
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
      className="group bg-white dark:bg-[#181b22] border border-slate-200/75 dark:border-zinc-800/80 rounded-2xl p-2.5 sm:p-3.5 h-full flex flex-col cursor-pointer transition-all duration-200 active:scale-[0.985] md:active:scale-100 md:hover:-translate-y-0.5 md:hover:shadow-[0_10px_28px_-10px_rgba(15,23,42,0.12)] relative"
    >
      {/* Photo Stage */}
      <div className="aspect-square bg-[#f7f8fa] dark:bg-[#1f232c] rounded-xl relative overflow-hidden flex items-center justify-center p-2.5 sm:p-3 mb-2.5">
        <Link
          to={productUrl}
          onClick={() => triggerHaptic('light')}
          aria-label={product.name}
          className="w-full h-full flex items-center justify-center"
        >
          {currentImg ? (
            <img
              ref={imgRef}
              src={currentImg}
              alt={product.name}
              className={`w-full h-full object-contain transition-all duration-300 md:group-hover:scale-105 ${
                imgLoaded ? 'opacity-100 scale-100' : 'opacity-0 scale-95'
              }`}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onLoad={() => setImgLoaded(true)}
              onError={handleImageError}
            />
          ) : (
            <Package size={30} strokeWidth={1.5} className="text-slate-300 dark:text-zinc-600" />
          )}
        </Link>

        <button
          type="button"
          onClick={handleToggleWishlist}
          aria-label={wishlisted ? 'Видалити з вибраного' : 'У вибране'}
          className={`absolute top-1.5 right-1.5 w-9 h-9 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
            wishlisted
              ? 'text-rose-500 bg-white/95 dark:bg-[#181b22]/95 opacity-100 shadow-2xs'
              : 'text-slate-400 hover:text-rose-500 bg-white/80 dark:bg-[#181b22]/80 md:opacity-0 md:group-hover:opacity-100'
          }`}
        >
          <Heart size={16} className={wishlisted ? 'fill-rose-500 text-rose-500' : ''} />
        </button>
      </div>

      {/* Product Info */}
      <div className="flex flex-col flex-1 justify-between gap-2">
        <div>
          {(() => {
            const cleanBrand = (product.brand || '').trim();
            const validBrand = cleanBrand && !/^[-—–._/\\]+$/.test(cleanBrand) ? cleanBrand : '';
            const primaryMeta = validBrand || (product.category || '').trim();
            if (!primaryMeta && !product.article) return null;
            return (
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-zinc-500 mb-1 truncate">
                {primaryMeta && <span className="truncate">{primaryMeta}</span>}
                {product.article && (
                  <>
                    {primaryMeta && <span aria-hidden="true" className="hidden sm:inline">·</span>}
                    <span className="hidden sm:inline font-mono text-[10px] truncate">{product.article}</span>
                  </>
                )}
              </div>
            );
          })()}
          <h3 className="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-zinc-200 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors line-clamp-2 leading-[1.35] min-h-[2.2rem]">
            <Link to={productUrl} onClick={() => triggerHaptic('light')} className="hover:underline decoration-blue-500/40">
              {product.name}
            </Link>
          </h3>
        </div>

        {/* Calm Price & Cart Row */}
        <div className="flex items-center justify-between gap-2 pt-1 mt-auto">
          <div className="text-sm sm:text-base font-display font-bold text-slate-900 dark:text-white tabular-nums">
            {product.price.toLocaleString('uk-UA')} ₴
          </div>

          <button
            type="button"
            disabled={isOutOfStock}
            onClick={handleAddToCart}
            aria-label={isOutOfStock ? 'Немає в наявності' : 'Додати в кошик'}
            className={`min-h-[38px] min-w-[38px] sm:min-h-[40px] px-2.5 sm:px-3.5 rounded-xl flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors shrink-0 ${
              isOutOfStock
                ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800/70 dark:text-zinc-500 cursor-not-allowed'
                : isAdded
                ? 'bg-emerald-600 text-white cursor-pointer active:scale-95'
                : 'bg-slate-100 hover:bg-slate-900 hover:text-white dark:bg-[#222631] dark:text-zinc-200 dark:hover:bg-white dark:hover:text-slate-900 text-slate-800 cursor-pointer active:scale-95'
            }`}
          >
            {isOutOfStock ? (
              <span className="text-[11px]">Немає</span>
            ) : (
              <>
                {isAdded ? <Check size={16} /> : <ShoppingCart size={16} />}
                <span className="hidden sm:inline">{isAdded ? 'Додано' : 'Купити'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
};
