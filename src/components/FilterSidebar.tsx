import React from 'react';
import { useShop } from '../context/ShopContext';
import { X, Filter, Check, RotateCcw } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

interface FilterSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  availableBrands: string[];
}

export const FilterControls: React.FC<{
  availableBrands: string[];
  isDesktop?: boolean;
}> = ({ availableBrands }) => {
  const {
    mode,
    selectedCategory,
    setSelectedCategory,
    priceRange,
    setPriceRange,
    selectedBrands,
    setSelectedBrands,
    availableCategories,
    resetFilters
  } = useShop();

  const [categorySearch, setCategorySearch] = React.useState('');

  const handlePricePreset = (min: number, max: number) => {
    setPriceRange([min, max]);
  };

  const toggleBrand = (brand: string) => {
    if (selectedBrands.includes(brand)) {
      setSelectedBrands(selectedBrands.filter(b => b !== brand));
    } else {
      setSelectedBrands([...selectedBrands, brand]);
    }
  };

  const hasActiveFilters =
    selectedBrands.length > 0 || priceRange[0] > 0 || priceRange[1] < 50000 || selectedCategory !== null;

  const filteredCategories = React.useMemo(() => {
    const q = categorySearch.trim().toLowerCase();
    if (!q) return availableCategories;
    return availableCategories.filter(c => c.name.toLowerCase().includes(q));
  }, [availableCategories, categorySearch]);

  return (
    <div className="space-y-6">
      {/* Category Navigation */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-bold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">
            Категорії ({mode === 'auto' ? 'Авто/МТЗ' : 'Сантехніка'})
          </h3>
          {selectedCategory && (
            <button
              type="button"
              onClick={() => setSelectedCategory(null)}
              className="text-xs text-blue-600 dark:text-blue-400 hover:underline font-semibold cursor-pointer"
            >
              Скинути
            </button>
          )}
        </div>

        {availableCategories.length > 8 && (
          <input
            type="text"
            value={categorySearch}
            onChange={(e) => setCategorySearch(e.target.value)}
            placeholder="Фільтр категорій..."
            className="w-full min-h-[38px] bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl px-3 py-1.5 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
          />
        )}

        <div className="space-y-1 max-h-72 overflow-y-auto pr-1">
          <button
            type="button"
            onClick={() => setSelectedCategory(null)}
            className={`w-full min-h-[40px] flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer text-left ${
              !selectedCategory
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800'
            }`}
          >
            <span>Всі товари</span>
            {!selectedCategory && <Check size={14} strokeWidth={2.5} />}
          </button>
          {filteredCategories.map(cat => {
            const isSelected = selectedCategory === cat.name;
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() => setSelectedCategory(cat.name)}
                className={`w-full min-h-[40px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer text-left ${
                  isSelected
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800'
                }`}
              >
                <span className="truncate">{cat.name}</span>
                <span className={`text-[10px] tabular-nums shrink-0 ${isSelected ? 'text-blue-100' : 'text-slate-400 dark:text-zinc-500'}`}>
                  {cat.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Price Filter */}
      <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-zinc-800">
        <h3 className="text-[11px] font-bold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">
          Ціна (грн)
        </h3>

        <div className="grid grid-cols-2 gap-1.5">
          {[
            { label: 'До 500 ₴', min: 0, max: 500 },
            { label: '500 – 1 500 ₴', min: 500, max: 1500 },
            { label: '1 500 – 5 000 ₴', min: 1500, max: 5000 },
            { label: 'Всі ціни', min: 0, max: 50000 }
          ].map(preset => {
            const active = priceRange[0] === preset.min && priceRange[1] === preset.max;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => handlePricePreset(preset.min, preset.max)}
                className={`min-h-[38px] py-1.5 px-2 rounded-xl text-xs font-semibold border transition-all text-center cursor-pointer tabular-nums ${
                  active
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-50 dark:bg-zinc-800/80 text-slate-700 dark:text-zinc-300 border-slate-200/80 dark:border-zinc-700 hover:border-slate-300'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">Від (грн)</label>
            <input
              type="number"
              value={priceRange[0]}
              onChange={(e) => setPriceRange([Math.max(0, Number(e.target.value)), priceRange[1]])}
              className="w-full min-h-[38px] bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl px-2.5 py-1.5 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">До (грн)</label>
            <input
              type="number"
              value={priceRange[1]}
              onChange={(e) => setPriceRange([priceRange[0], Math.max(0, Number(e.target.value))])}
              className="w-full min-h-[38px] bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl px-2.5 py-1.5 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 tabular-nums"
            />
          </div>
        </div>

        <input
          type="range"
          min="0"
          max="50000"
          step="100"
          value={priceRange[1]}
          onChange={(e) => setPriceRange([priceRange[0], Number(e.target.value)])}
          className="w-full h-2 bg-slate-200 dark:bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
        />
      </div>

      {/* Brands Filter */}
      {availableBrands.length > 0 && (
        <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-zinc-800">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] font-bold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">
              Бренди ({availableBrands.length})
            </h3>
            {selectedBrands.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedBrands([])}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline font-semibold cursor-pointer"
              >
                Очистити
              </button>
            )}
          </div>

          <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
            {availableBrands.map(brand => {
              const isChecked = selectedBrands.includes(brand);
              return (
                <button
                  key={brand}
                  type="button"
                  onClick={() => toggleBrand(brand)}
                  className="w-full min-h-[38px] flex items-center justify-between px-2.5 py-1.5 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-800/60 cursor-pointer transition-colors text-left"
                >
                  <span
                    className={`text-xs truncate pr-2 ${
                      isChecked ? 'font-bold text-blue-600 dark:text-blue-400' : 'font-medium text-slate-700 dark:text-zinc-300'
                    }`}
                  >
                    {brand}
                  </span>
                  <div
                    className={`w-4 h-4 rounded border flex items-center justify-center transition-all shrink-0 ${
                      isChecked
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-800'
                    }`}
                  >
                    {isChecked && <Check size={12} strokeWidth={3} />}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {hasActiveFilters && (
        <div className="pt-2">
          <button
            type="button"
            onClick={resetFilters}
            className="w-full min-h-[42px] flex items-center justify-center gap-1.5 py-2.5 px-3 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <RotateCcw size={13} />
            <span>Скинути всі фільтри</span>
          </button>
        </div>
      )}
    </div>
  );
};

export const DesktopFilterSidebar: React.FC<{ availableBrands: string[] }> = ({ availableBrands }) => {
  return (
    <aside className="hidden lg:block w-64 xl:w-72 shrink-0">
      <div className="sticky top-24 bg-white dark:bg-[#181b22] rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2 pb-3 border-b border-slate-100 dark:border-zinc-800">
          <Filter size={15} className="text-slate-500 dark:text-zinc-400" />
          <span className="font-display font-bold text-sm text-slate-900 dark:text-white">Фільтри</span>
        </div>
        <FilterControls availableBrands={availableBrands} isDesktop={true} />
      </div>
    </aside>
  );
};

export const FilterSidebar: React.FC<FilterSidebarProps> = ({ isOpen, onClose, availableBrands }) => {
  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="lg:hidden fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-[120]"
          />
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 280 }}
            className="lg:hidden fixed right-0 top-0 h-dvh w-full max-w-[330px] bg-white dark:bg-[#181b22] shadow-2xl z-[130] flex flex-col"
          >
            <div className="p-4 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 rounded-xl">
                  <Filter size={18} />
                </div>
                <span className="text-base font-display font-extrabold text-slate-900 dark:text-white">Фільтри</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-10 h-10 flex items-center justify-center text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-900 rounded-xl transition-colors cursor-pointer"
                aria-label="Закрити фільтри"
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-6">
              <FilterControls availableBrands={availableBrands} isDesktop={false} />
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900/50 pb-[max(1rem,env(safe-area-inset-bottom,1rem))]">
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[46px] py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-bold shadow-sm transition-all text-center cursor-pointer active:scale-98"
              >
                Показати результати
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
};
