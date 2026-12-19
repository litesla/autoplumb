import React from 'react';
import { X, Minus, Plus, ShoppingBag, Trash2, ArrowRight } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { motion, AnimatePresence } from 'motion/react';
import { getCuratedFallback, getSanitizedProductImage } from '../services/productImageService';

export const CartDrawer: React.FC<{ isOpen: boolean; onClose: () => void; onCheckout: () => void }> = ({
  isOpen,
  onClose,
  onCheckout
}) => {
  const { items, removeItem, updateQuantity, total } = useCart();
  const totalCount = items.reduce((acc, item) => acc + item.quantity, 0);

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-sm z-[120]"
          />
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 280 }}
            className="fixed right-0 top-0 h-full w-full max-w-md bg-white dark:bg-[#181b22] shadow-2xl z-[130] flex flex-col"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                  <ShoppingBag size={19} />
                </div>
                <div>
                  <h2 className="text-lg font-display font-extrabold text-slate-900 dark:text-white leading-tight">
                    Кошик
                  </h2>
                  {totalCount > 0 && (
                    <span className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                      {totalCount} {totalCount === 1 ? 'товар' : totalCount < 5 ? 'товари' : 'товарів'}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-10 h-10 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-900 rounded-xl transition-colors hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer"
                aria-label="Закрити кошик"
              >
                <X size={20} />
              </button>
            </div>

            {/* Items */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {items.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-400 dark:text-zinc-500 space-y-5 text-center py-12">
                  <div className="w-20 h-20 bg-slate-100 dark:bg-zinc-900 rounded-2xl flex items-center justify-center">
                    <ShoppingBag size={36} className="opacity-40" />
                  </div>
                  <div>
                    <h3 className="text-lg font-display font-bold text-slate-900 dark:text-white mb-1.5">
                      Ваш кошик порожній
                    </h3>
                    <p className="text-sm max-w-[220px] mx-auto">
                      Додайте автозапчастини або сантехніку до замовлення
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    className="min-h-[44px] px-6 py-2.5 bg-blue-600 text-white rounded-xl font-bold text-sm hover:bg-blue-700 transition-colors cursor-pointer"
                  >
                    Перейти до каталогу
                  </button>
                </div>
              ) : (
                items.map(item => (
                  <div
                    key={item.id}
                    className="flex gap-3.5 p-3 rounded-2xl bg-slate-50/70 dark:bg-zinc-900/70 border border-slate-100 dark:border-zinc-800/80"
                  >
                    <div className="w-20 h-20 bg-white dark:bg-zinc-900 rounded-xl overflow-hidden shrink-0 border border-slate-200/70 dark:border-zinc-800">
                      <img
                        src={
                          getSanitizedProductImage({
                            id: item.id,
                            name: item.name,
                            image: item.image,
                          })
                        }
                        alt={item.name}
                        className="w-full h-full object-contain p-1.5"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const fallback = getCuratedFallback(item.name, 'auto', '', item.id);
                          if (e.currentTarget.src !== fallback) e.currentTarget.src = fallback;
                        }}
                      />
                    </div>
                    <div className="flex-1 min-w-0 flex flex-col justify-between">
                      <div>
                        <h4 className="font-display font-bold text-sm text-slate-900 dark:text-white line-clamp-2 leading-snug">
                          {item.name}
                        </h4>
                        <div className="text-sm font-extrabold text-blue-600 dark:text-blue-400 mt-1 tabular-nums">
                          {(item.price * item.quantity).toLocaleString('uk-UA')} грн
                          {item.quantity > 1 && (
                            <span className="text-[11px] font-medium text-slate-400 ml-1.5">
                              ({item.price.toLocaleString('uk-UA')} ₴/шт)
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2">
                        <div className="inline-flex items-center bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                          <button
                            type="button"
                            onClick={() => updateQuantity(item.id, item.quantity - 1)}
                            aria-label="Зменшити кількість"
                            className="w-9 h-9 flex items-center justify-center hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors text-slate-700 dark:text-white cursor-pointer"
                          >
                            <Minus size={14} />
                          </button>
                          <span className="w-8 text-center text-xs font-bold text-slate-900 dark:text-white tabular-nums">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateQuantity(item.id, item.quantity + 1)}
                            aria-label="Збільшити кількість"
                            className="w-9 h-9 flex items-center justify-center hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors text-slate-700 dark:text-white cursor-pointer"
                          >
                            <Plus size={14} />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => removeItem(item.id)}
                          aria-label="Видалити товар"
                          className="w-9 h-9 flex items-center justify-center text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-xl transition-colors cursor-pointer"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Footer */}
            {items.length > 0 && (
              <div className="p-5 border-t border-slate-100 dark:border-zinc-800 bg-slate-50/80 dark:bg-zinc-900/70 pb-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                  <span>Доставка Новою Поштою</span>
                  <span className="font-semibold text-slate-700 dark:text-zinc-300">1–2 дні по Україні</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-700 dark:text-zinc-300">Разом до сплати:</span>
                  <span className="text-2xl font-display font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {total.toLocaleString('uk-UA')}{' '}
                    <span className="text-sm font-medium text-slate-500">грн</span>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onCheckout}
                  className="w-full min-h-[48px] bg-blue-600 hover:bg-blue-700 text-white py-3.5 px-5 rounded-xl font-bold text-sm shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99]"
                >
                  <span>Оформити замовлення</span>
                  <ArrowRight size={17} />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full min-h-[44px] py-2.5 rounded-xl font-semibold text-sm text-slate-600 dark:text-zinc-400 hover:bg-slate-200/60 dark:hover:bg-zinc-800 transition-colors md:hidden"
                >
                  Продовжити покупки
                </button>
              </div>
            )}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
};
