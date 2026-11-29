import React from 'react';
import { useCompare } from '../context/CompareContext';
import { useCart } from '../context/CartContext';
import { ArrowLeft, X, ShoppingBag, Scale, Trash2 } from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { getSanitizedProductImage, getCuratedFallback } from '../services/productImageService';
import { triggerHaptic } from '../lib/telegram';

const getFirstProductImage = (imgStr?: string, product?: any) => {
  if (product) return getSanitizedProductImage(product);
  if (!imgStr) return '';
  const parts = imgStr.split(/,(?=\s*(?:https?:|data:))/i);
  return parts[0]?.trim() || '';
};

export const ComparePage: React.FC = () => {
  const { compareList, removeFromCompare, clearCompare } = useCompare();
  const { addItem } = useCart();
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
              Порівняння
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mt-0.5">
              Порівняйте характеристики та ціну
            </p>
          </div>
          {compareList.length > 0 && (
            <button
              type="button"
              onClick={clearCompare}
              className="min-h-[40px] flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#181b22] border border-slate-200 dark:border-zinc-800 rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-300 hover:text-rose-500 transition-all active:scale-95 shrink-0 cursor-pointer"
            >
              <Trash2 size={15} />
              <span>Очистити</span>
            </button>
          )}
        </div>

        {compareList.length === 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 rounded-2xl p-8 sm:p-14 text-center"
          >
            <div className="w-16 h-16 bg-slate-100 dark:bg-zinc-800 rounded-2xl flex items-center justify-center mx-auto mb-4">
              <Scale size={28} className="text-slate-300 dark:text-zinc-600" />
            </div>
            <h2 className="text-lg sm:text-2xl font-display font-bold text-slate-900 dark:text-white mb-2">
              Список порівняння порожній
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mb-6 max-w-md mx-auto">
              Додавайте товари до порівняння, щоб швидко порівняти ціну та характеристики.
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
          <div className="bg-white dark:bg-[#181b22] rounded-2xl border border-slate-200/80 dark:border-zinc-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 p-3 sm:p-6 text-left bg-slate-50 dark:bg-[#1f232c] border-b border-r border-slate-100 dark:border-zinc-800 min-w-[115px] sm:min-w-[190px] align-bottom">
                      <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-400">
                        Параметр
                      </span>
                    </th>
                    {compareList.map(product => (
                      <th
                        key={product.id}
                        className="p-3 sm:p-6 border-b border-slate-100 dark:border-zinc-800 min-w-[168px] sm:min-w-[260px] relative align-top"
                      >
                        <button
                          type="button"
                          onClick={() => removeFromCompare(product.id)}
                          aria-label="Видалити з порівняння"
                          className="absolute top-2.5 right-2.5 w-8 h-8 flex items-center justify-center bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-300 rounded-lg hover:bg-rose-500 hover:text-white transition-all active:scale-90 cursor-pointer"
                        >
                          <X size={15} />
                        </button>
                        <div className="text-left">
                          <Link to={`/product/${product.id}`} className="block group/item">
                            <div className="aspect-square bg-slate-50 dark:bg-[#111318] rounded-xl mb-3 overflow-hidden border border-slate-100 dark:border-zinc-800">
                              <img
                                src={getFirstProductImage(product.image, product)}
                                alt={product.name}
                                className="w-full h-full object-contain p-2 group-hover/item:scale-105 transition-transform duration-300"
                                referrerPolicy="no-referrer"
                                onError={e => {
                                  const fallback = getCuratedFallback(
                                    product.name,
                                    product.type,
                                    product.category,
                                    product.id
                                  );
                                  if (e.currentTarget.src !== fallback) {
                                    e.currentTarget.src = fallback;
                                  }
                                }}
                              />
                            </div>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 mb-0.5 truncate">
                              {product.brand || product.category}
                            </div>
                            <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white mb-2 line-clamp-2 min-h-[2.2rem] group-hover/item:text-blue-600 transition-colors">
                              {product.name}
                            </h3>
                          </Link>
                          <div className="text-base sm:text-xl font-display font-extrabold text-blue-600 dark:text-blue-400 mb-3 tabular-nums">
                            {product.price.toLocaleString('uk-UA')} грн
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic('medium');
                              addItem(product);
                            }}
                            className="w-full min-h-[40px] bg-slate-900 dark:bg-blue-600 text-white py-2 px-3 rounded-xl font-bold text-xs hover:bg-blue-600 transition-all active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <ShoppingBag size={14} />
                            <span>В кошик</span>
                          </button>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="text-xs sm:text-sm">
                  <tr>
                    <td className="sticky left-0 z-10 p-3 sm:p-5 font-bold text-slate-800 dark:text-zinc-200 bg-slate-50 dark:bg-[#1f232c] border-b border-r border-slate-100 dark:border-zinc-800">
                      Категорія
                    </td>
                    {compareList.map(product => (
                      <td key={product.id} className="p-3 sm:p-5 text-slate-600 dark:text-zinc-300 border-b border-slate-100 dark:border-zinc-800">
                        {product.category}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="sticky left-0 z-10 p-3 sm:p-5 font-bold text-slate-800 dark:text-zinc-200 bg-slate-50 dark:bg-[#1f232c] border-b border-r border-slate-100 dark:border-zinc-800">
                      Бренд
                    </td>
                    {compareList.map(product => (
                      <td key={product.id} className="p-3 sm:p-5 text-slate-600 dark:text-zinc-300 border-b border-slate-100 dark:border-zinc-800">
                        {product.brand || '—'}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="sticky left-0 z-10 p-3 sm:p-5 font-bold text-slate-800 dark:text-zinc-200 bg-slate-50 dark:bg-[#1f232c] border-b border-r border-slate-100 dark:border-zinc-800">
                      Розділ
                    </td>
                    {compareList.map(product => (
                      <td key={product.id} className="p-3 sm:p-5 text-slate-600 dark:text-zinc-300 border-b border-slate-100 dark:border-zinc-800">
                        {product.type === 'auto' ? 'Автотовари' : 'Сантехніка'}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="sticky left-0 z-10 p-3 sm:p-5 font-bold text-slate-800 dark:text-zinc-200 bg-slate-50 dark:bg-[#1f232c] border-r border-slate-100 dark:border-zinc-800 align-top">
                      Опис
                    </td>
                    {compareList.map(product => (
                      <td key={product.id} className="p-3 sm:p-5 text-slate-500 dark:text-zinc-400 text-xs leading-relaxed align-top">
                        <div className="line-clamp-5">{product.description || '—'}</div>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
