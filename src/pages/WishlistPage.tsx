import React from 'react';
import { useWishlist } from '../context/WishlistContext';
import { ProductCard } from '../components/ProductCard';
import { Heart, ShoppingBag, ArrowLeft } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';

export const WishlistPage: React.FC = () => {
  const { wishlist } = useWishlist();
  const navigate = useNavigate();

  return (
    <div className="min-h-[calc(100vh-52px)] bg-[#f5f6f8] dark:bg-[#111318] py-4 sm:py-10 pb-24 md:pb-14 transition-colors">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
          className="hidden md:inline-flex items-center gap-2 text-slate-500 dark:text-zinc-400 hover:text-blue-600 transition-colors mb-5 group cursor-pointer"
        >
          <ArrowLeft size={18} className="group-hover:-translate-x-1 transition-transform" />
          <span className="font-medium text-sm">Назад</span>
        </button>

        <div className="flex items-center justify-between gap-3 mb-5 sm:mb-8">
          <div>
            <h1 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
              Вибране
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mt-0.5">
              Збережені товари для майбутніх покупок
            </p>
          </div>
          <div className="bg-white dark:bg-[#181b22] px-3.5 py-2 rounded-xl border border-slate-200/80 dark:border-zinc-800 flex items-center gap-2 shrink-0">
            <Heart size={18} className="text-rose-500 fill-rose-500" />
            <span className="text-base font-display font-extrabold text-slate-900 dark:text-white tabular-nums">
              {wishlist.length}
            </span>
          </div>
        </div>

        {wishlist.length === 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 rounded-2xl p-8 sm:p-14 text-center"
          >
            <div className="w-16 h-16 bg-slate-100 dark:bg-zinc-800 rounded-2xl flex items-center justify-center mx-auto mb-4">
              <Heart size={28} className="text-slate-300 dark:text-zinc-600" />
            </div>
            <h2 className="text-lg sm:text-2xl font-display font-bold text-slate-900 dark:text-white mb-2">
              Ваш список бажань порожній
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mb-6 max-w-md mx-auto">
              Натискайте сердечко на картках товарів, щоб не загубити потрібні запчастини.
            </p>
            <Link
              to="/"
              className="min-h-[44px] inline-flex items-center gap-2 bg-blue-600 text-white px-6 py-3 rounded-xl font-bold text-sm hover:bg-blue-700 transition-all active:scale-95"
            >
              <ShoppingBag size={18} />
              <span>Перейти до каталогу</span>
            </Link>
          </motion.div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-5">
            <AnimatePresence mode="popLayout">
              {wishlist.map(product => (
                <motion.div
                  key={product.id}
                  layout
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.94 }}
                >
                  <ProductCard product={product} />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  );
};
