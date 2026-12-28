import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Home, ShoppingCart, User, LayoutGrid, Heart, Send } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import { triggerHaptic } from '../lib/telegram';

interface BottomNavProps {
  onCartOpen: () => void;
  onCategoriesOpen: () => void;
  onTelegramOpen?: () => void;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  onCartOpen,
  onCategoriesOpen,
  onTelegramOpen
}) => {
  const location = useLocation();
  const { items } = useCart();
  const { wishlist } = useWishlist();

  const isActive = (path: string) => location.pathname === path;
  const cartCount = items.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <nav
      aria-label="Мобільна навігація"
      className="md:hidden fixed bottom-0 left-0 right-0 z-[100] bg-white/95 dark:bg-[#181b22]/95 backdrop-blur-lg border-t border-slate-200/70 dark:border-zinc-800/80 pb-[env(safe-area-inset-bottom,0px)]"
    >
      <div className="max-w-lg mx-auto px-2 h-14 flex items-center justify-around">
        <Link
          to="/"
          onClick={() => triggerHaptic('selection')}
          className={`relative flex flex-col items-center justify-center flex-1 min-h-[44px] transition-colors ${
            isActive('/') ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-zinc-400'
          }`}
        >
          {isActive('/') && (
            <span className="absolute top-0 w-6 h-0.5 rounded-full bg-blue-600 dark:bg-blue-400" />
          )}
          <Home size={20} strokeWidth={isActive('/') ? 2.2 : 1.75} />
          <span className="text-[10px] font-medium mt-0.5">Головна</span>
        </Link>

        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            onCategoriesOpen();
          }}
          className="flex flex-col items-center justify-center flex-1 min-h-[44px] text-slate-500 dark:text-zinc-400 active:text-slate-900 dark:active:text-white"
        >
          <LayoutGrid size={20} strokeWidth={1.75} />
          <span className="text-[10px] font-medium mt-0.5">Каталог</span>
        </button>

        <button
          type="button"
          data-mobile-cart
          onClick={() => {
            triggerHaptic('medium');
            onCartOpen();
          }}
          className="flex flex-col items-center justify-center flex-1 min-h-[44px] text-slate-500 dark:text-zinc-400 relative"
        >
          <div className="relative">
            <ShoppingCart size={20} strokeWidth={cartCount > 0 ? 2.1 : 1.75} className={cartCount > 0 ? 'text-blue-600 dark:text-blue-400' : ''} />
            {cartCount > 0 && (
              <span className="absolute -top-1.5 -right-2 bg-blue-600 text-white text-[9px] font-bold min-w-[16px] h-[16px] px-1 rounded-full flex items-center justify-center tabular-nums">
                {cartCount}
              </span>
            )}
          </div>
          <span className={`text-[10px] font-medium mt-0.5 ${cartCount > 0 ? 'text-blue-600 dark:text-blue-400 font-semibold' : ''}`}>
            Кошик
          </span>
        </button>

        <Link
          to="/wishlist"
          onClick={() => triggerHaptic('selection')}
          className={`relative flex flex-col items-center justify-center flex-1 min-h-[44px] transition-colors ${
            isActive('/wishlist') ? 'text-rose-500' : 'text-slate-500 dark:text-zinc-400'
          }`}
        >
          {isActive('/wishlist') && (
            <span className="absolute top-0 w-6 h-0.5 rounded-full bg-rose-500" />
          )}
          <div className="relative">
            <Heart size={20} strokeWidth={1.75} className={wishlist.length > 0 ? 'fill-rose-500 text-rose-500' : ''} />
            {wishlist.length > 0 && (
              <span className="absolute -top-1 -right-2 bg-rose-500 text-white text-[9px] font-bold min-w-[15px] h-[15px] px-1 rounded-full flex items-center justify-center tabular-nums">
                {wishlist.length}
              </span>
            )}
          </div>
          <span className="text-[10px] font-medium mt-0.5">Вибране</span>
        </Link>

        {onTelegramOpen ? (
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onTelegramOpen();
            }}
            className="flex flex-col items-center justify-center flex-1 min-h-[44px] text-sky-500"
          >
            <Send size={19} />
            <span className="text-[10px] font-medium mt-0.5">TG App</span>
          </button>
        ) : (
          <Link
            to="/profile"
            onClick={() => triggerHaptic('selection')}
            className={`relative flex flex-col items-center justify-center flex-1 min-h-[44px] transition-colors ${
              isActive('/profile') ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-zinc-400'
            }`}
          >
            {isActive('/profile') && (
              <span className="absolute top-0 w-6 h-0.5 rounded-full bg-blue-600 dark:bg-blue-400" />
            )}
            <User size={20} strokeWidth={isActive('/profile') ? 2.2 : 1.75} />
            <span className="text-[10px] font-medium mt-0.5">Профіль</span>
          </Link>
        )}
      </div>
    </nav>
  );
};
