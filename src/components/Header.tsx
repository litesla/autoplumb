import React, { useState, useRef, useEffect, useImperativeHandle, forwardRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  ShoppingCart,
  User,
  Menu,
  ChevronDown,
  Phone,
  MessageSquare,
  LogOut,
  Settings,
  X,
  ArrowRight,
  Heart,
  Moon,
  Sun,
  Truck,
  Clock,
  Car,
  Droplets,
  Check,
  SlidersHorizontal,
  ArrowLeft
} from 'lucide-react';
import { useShop } from '../context/ShopContext';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { useAuth } from '../context/AuthContext';
import { Product } from '../lib/utils';
import { searchCatalogProducts } from '../lib/supabaseClient';
import { getSanitizedProductImage, getCuratedFallback } from '../services/productImageService';
import { BrandLogo } from './BrandLogo';

const getFirstProductImage = (imgStr?: string, product?: any) => {
  if (product) return getSanitizedProductImage(product);
  if (!imgStr) return '';
  const parts = imgStr.split(/,(?=\s*(?:https?:|data:))/i);
  return parts[0]?.trim() || '';
};

const AUTO_CATEGORIES = [
  'Всі товари',
  'Трактори МТЗ',
  'Запчастини ЮМЗ',
  'Акумулятори',
  'Автохімія та оливи',
  'Фільтри',
  'Автоелектроніка',
  'Автоінструменти',
  'Автоаксесуари'
];

const PLUMB_CATEGORIES = [
  'Всі товари',
  'Змішувачі',
  'Опалення',
  'Радіатори',
  'Труби та фітинги',
  'Водонагрівачі',
  'Каналізація',
  'Крани та арматура'
];

export const Header = forwardRef<
  { openSearch: () => void; openMobileMenu: () => void },
  { onCartOpen: () => void; onFilterOpen?: () => void }
>(({ onCartOpen }, ref) => {
  const { mode, setMode, searchQuery, setSearchQuery, selectedCategory, setSelectedCategory } = useShop();
  const { items, total } = useCart();
  const { wishlist } = useWishlist();
  const { user, isAdmin, logout } = useAuth();
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const [searchSuggestions, setSearchSuggestions] = useState<Product[]>([]);
  const [searchTotalCount, setSearchTotalCount] = useState(0);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const [isDark, setIsDark] = useState(() => {
    try {
      const saved = window.localStorage.getItem('theme');
      if (saved) return saved === 'dark';
    } catch {}
    try {
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });
  const headerRef = useRef<HTMLDivElement>(null);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const isSubpage = location.pathname !== '/';

  const getMobilePageTitle = () => {
    const p = location.pathname;
    if (p.startsWith('/product/')) return 'Товар';
    if (p.startsWith('/checkout')) return 'Оформлення';
    if (p.startsWith('/profile')) return 'Профіль';
    if (p.startsWith('/wishlist')) return 'Вибране';
    if (p.startsWith('/compare')) return 'Порівняння';
    if (p.startsWith('/order-tracking')) return 'Замовлення';
    if (p.startsWith('/blog/')) return 'Стаття';
    if (p.startsWith('/blog')) return 'Блог';
    if (p.startsWith('/auth')) return 'Вхід';
    if (p.startsWith('/legal')) return 'Інформація';
    return 'Autoplamb';
  };

  const handleMobileBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };

  const [phoneCopied, setPhoneCopied] = useState<string | null>(null);

  const currentCategories = (mode === 'auto' ? AUTO_CATEGORIES : PLUMB_CATEGORIES).filter(cat =>
    cat.toLowerCase().includes(categorySearch.trim().toLowerCase())
  );

  const handlePhoneClick = (_e: React.MouseEvent<HTMLAnchorElement>, _rawNum: string, operator: string) => {
    const formattedNum = '+380 68 918 0637';
    navigator.clipboard
      .writeText(formattedNum)
      .then(() => {
        setPhoneCopied(operator);
        setTimeout(() => setPhoneCopied(null), 2000);
      })
      .catch(() => {});
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setShowSuggestions(false);
    setIsMobileSearchOpen(false);
    navigate('/');
    if (window.location.pathname === '/') {
      document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestionIndex(prev => (prev < searchSuggestions.length - 1 ? prev + 1 : prev));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestionIndex(prev => (prev > -1 ? prev - 1 : -1));
    } else if (e.key === 'Enter') {
      if (activeSuggestionIndex >= 0 && searchSuggestions[activeSuggestionIndex]) {
        e.preventDefault();
        const selected = searchSuggestions[activeSuggestionIndex];
        navigate(`/product/${selected.id}`);
        setShowSuggestions(false);
      }
    } else if (e.key === 'Escape') {
      setShowSuggestions(false);
    }
  };

  useImperativeHandle(ref, () => ({
    openSearch: () => {
      setIsMobileSearchOpen(true);
      setTimeout(() => mobileSearchInputRef.current?.focus(), 100);
    },
    openMobileMenu: () => {
      setIsMobileMenuOpen(true);
    }
  }));

  const toggleTheme = () => {
    const newDark = !isDark;
    setIsDark(newDark);
    try {
      window.localStorage.setItem('theme', newDark ? 'dark' : 'light');
    } catch {}
  };

  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  useEffect(() => {
    let cancelled = false;
    const fetchSuggestions = async () => {
      const trimmed = searchQuery.trim();
      if (trimmed.length > 1) {
        const { data, totalCount, error } = await searchCatalogProducts(trimmed, {
          preferredMode: mode,
          limit: 8,
        });
        if (cancelled || error) return;

        const mapped = data.map((item) => ({
          ...item,
          image: item.image_url || item.image,
          type: item.type || 'auto',
        })) as Product[];

        setSearchSuggestions(mapped);
        setSearchTotalCount(totalCount);
        setShowSuggestions(true);
        setActiveSuggestionIndex(-1);
      } else {
        setSearchSuggestions([]);
        setSearchTotalCount(0);
        setShowSuggestions(false);
      }
    };

    const timer = setTimeout(fetchSuggestions, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, mode]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) {
        setActiveDropdown(null);
        setShowSuggestions(false);
      }
    };
    const handleSlashShortcut = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleSlashShortcut);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleSlashShortcut);
    };
  }, []);

  const handleLogout = async () => {
    await logout();
    setActiveDropdown(null);
  };

  const toggleDropdown = (name: string) => {
    setActiveDropdown(activeDropdown === name ? null : name);
  };

  const handleCategoryClick = (cat: string) => {
    setSelectedCategory(cat === 'Всі товари' ? null : cat);
    setActiveDropdown(null);
    navigate('/');
    setTimeout(() => {
      document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
    }, 80);
  };

  const totalCartItems = items.reduce((acc, i) => acc + i.quantity, 0);

  return (
    <>
      {/* Desktop Top Strip */}
      <div className="hidden lg:block bg-[#181b22] text-zinc-400 text-xs py-2 border-b border-zinc-800/80">
        <div className="container mx-auto px-4 max-w-7xl flex items-center justify-between">
          <div className="flex items-center gap-6">
            <span className="flex items-center gap-1.5">
              <Clock size={13} className="text-zinc-400" />
              <span>Пн–Сб 08:30 – 19:00</span>
            </span>
            <span className="flex items-center gap-1.5">
              <Truck size={13} className="text-zinc-400" />
              <span>Відправка Новою Поштою щодня</span>
            </span>
          </div>
          <div className="flex items-center gap-6">
            <Link to="/order-tracking/search" className="hover:text-white transition-colors">
              Відстежити замовлення
            </Link>
            <Link to="/blog" className="hover:text-white transition-colors">
              Блог
            </Link>
            <a
              href="tel:+380689180637"
              className="font-semibold text-white hover:text-blue-400 transition-colors flex items-center gap-1.5 tabular-nums"
            >
              <Phone size={12} />
              <span>+380 68 918 0637</span>
            </a>
          </div>
        </div>
      </div>

      {/* Main Sticky Header (52px on Mobile, 64px on Desktop) */}
      <header
        ref={headerRef}
        className="sticky top-0 z-[110] w-full bg-white/95 dark:bg-[#181b22]/95 backdrop-blur-lg border-b border-slate-200/70 dark:border-zinc-800/80 transition-colors"
      >
        <div className="container mx-auto px-3.5 sm:px-4 max-w-7xl h-[52px] md:h-16 flex items-center justify-between gap-2 sm:gap-4">
          {/* Mobile Subpage Back + Title */}
          {isSubpage ? (
            <div className="md:hidden flex items-center gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                onClick={handleMobileBack}
                aria-label="Назад"
                className="w-10 h-10 -ml-1.5 flex items-center justify-center rounded-xl text-slate-800 dark:text-zinc-100 hover:bg-slate-100 dark:hover:bg-[#222631] active:scale-95 transition-all shrink-0 cursor-pointer"
              >
                <ArrowLeft size={20} />
              </button>
              <span className="font-display font-bold text-base text-slate-900 dark:text-white truncate">
                {getMobilePageTitle()}
              </span>
            </div>
          ) : null}

          {/* Official Autoplamb Wordmark Logo (always desktop; mobile only on home) */}
          <Link
            to="/"
            onClick={() => {
              setSelectedCategory(null);
              setSearchQuery('');
            }}
            aria-label="Autoplamb — На головну"
            className={`${isSubpage ? 'hidden md:inline-flex' : 'inline-flex'} items-center shrink-0`}
          >
            <BrandLogo variant="full" imgClassName="h-[22px] sm:h-[26px] md:h-[28px] w-auto" />
          </Link>

          {/* Desktop Department Switch */}
          <div className="hidden md:flex items-center p-1 bg-slate-100 dark:bg-[#222631] rounded-xl shrink-0">
            <button
              type="button"
              onClick={() => {
                setMode('auto');
                setSelectedCategory(null);
              }}
              className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                mode === 'auto'
                  ? 'bg-white dark:bg-[#2d3240] text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Car size={14} />
              <span>Авто та МТЗ</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('plumbing');
                setSelectedCategory(null);
              }}
              className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                mode === 'plumbing'
                  ? 'bg-white dark:bg-[#2d3240] text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Droplets size={14} />
              <span>Сантехніка</span>
            </button>
          </div>

          {/* Desktop Nav */}
          <nav className="hidden md:flex items-center gap-1">
            <div className="relative">
              <button
                type="button"
                onClick={() => toggleDropdown('categories')}
                className="flex items-center gap-1.5 text-sm font-medium py-2 px-3 rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] transition-colors cursor-pointer"
              >
                <span>Категорії</span>
                <ChevronDown size={14} className={`transition-transform duration-150 ${activeDropdown === 'categories' ? 'rotate-180' : ''}`} />
              </button>
              <AnimatePresence>
                {activeDropdown === 'categories' && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ duration: 0.14 }}
                    className="absolute top-full left-0 mt-2 w-72 bg-white dark:bg-[#1e222b] rounded-2xl shadow-xl border border-slate-200/80 dark:border-zinc-800 overflow-hidden z-50"
                  >
                    <div className="p-3 border-b border-slate-100 dark:border-zinc-800">
                      <input
                        type="text"
                        value={categorySearch}
                        onChange={(e) => setCategorySearch(e.target.value)}
                        placeholder="Пошук категорії..."
                        className="w-full bg-slate-100 dark:bg-[#14171e] rounded-lg py-2 px-3 text-xs font-medium text-slate-900 dark:text-white focus:outline-none"
                      />
                    </div>
                    <div className="p-2 max-h-[340px] overflow-y-auto scrollbar-hide space-y-0.5">
                      {currentCategories.map((cat) => {
                        const isCatSelected = (cat === 'Всі товари' && !selectedCategory) || selectedCategory === cat;
                        return (
                          <button
                            key={cat}
                            onClick={() => handleCategoryClick(cat)}
                            className={`w-full text-left px-3 py-2 text-sm font-medium rounded-xl transition-colors flex items-center justify-between cursor-pointer ${
                              isCatSelected
                                ? 'bg-slate-900 dark:bg-blue-600 text-white'
                                : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#262b36]'
                            }`}
                          >
                            <span>{cat}</span>
                            {isCatSelected && <Check size={14} />}
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => toggleDropdown('contacts')}
                className="flex items-center gap-1.5 text-sm font-medium py-2 px-3 rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] transition-colors cursor-pointer"
              >
                <span>Контакти</span>
                <ChevronDown size={14} className={`transition-transform duration-150 ${activeDropdown === 'contacts' ? 'rotate-180' : ''}`} />
              </button>
              <AnimatePresence>
                {activeDropdown === 'contacts' && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ duration: 0.14 }}
                    className="absolute top-full left-0 mt-2 w-68 bg-white dark:bg-[#1e222b] rounded-2xl shadow-xl border border-slate-200/80 dark:border-zinc-800 p-3 space-y-1.5 z-50"
                  >
                    {['Київстар', 'Vodafone', 'Lifecell'].map((op) => (
                      <a
                        key={op}
                        href="tel:+380689180637"
                        onClick={(e) => handlePhoneClick(e, '+380689180637', op)}
                        className="flex items-center gap-3 p-2 hover:bg-slate-100 dark:hover:bg-[#262b36] rounded-xl transition-colors"
                      >
                        <Phone size={15} className="text-slate-500" />
                        <div className="flex-1">
                          <div className="text-xs font-semibold text-slate-900 dark:text-white">{op}</div>
                          <div className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">+380 68 918 0637</div>
                        </div>
                        {phoneCopied === op && (
                          <span className="text-[10px] font-semibold text-emerald-600">Скопійовано</span>
                        )}
                      </a>
                    ))}
                    <div className="pt-2 border-t border-slate-100 dark:border-zinc-800">
                      <button
                        type="button"
                        onClick={() => {
                          window.dispatchEvent(new CustomEvent('open-customer-chat'));
                          setActiveDropdown(null);
                        }}
                        className="w-full flex items-center justify-center gap-2 py-2.5 bg-slate-900 dark:bg-blue-600 text-white rounded-xl text-xs font-semibold cursor-pointer"
                      >
                        <MessageSquare size={15} />
                        <span>Онлайн-чат</span>
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <Link
              to="/blog"
              className="text-sm font-medium py-2 px-3 rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] transition-colors"
            >
              Блог
            </Link>
          </nav>

          {/* Desktop Search */}
          <div className="flex-1 max-w-md lg:max-w-lg mx-2 hidden md:block">
            <form onSubmit={handleSearchSubmit} className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => setShowSuggestions(true)}
                onKeyDown={handleKeyDown}
                placeholder="Пошук запчастин або сантехніки..."
                className="w-full bg-slate-100 dark:bg-[#222631] rounded-xl py-2 pl-10 pr-9 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Очистити"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X size={15} />
                </button>
              )}

              <AnimatePresence>
                {showSuggestions && searchQuery.length > 1 && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-[#1e222b] rounded-2xl shadow-xl border border-slate-200/80 dark:border-zinc-800 overflow-hidden z-[60]"
                  >
                    <div className="p-2 max-h-[60vh] overflow-y-auto">
                      {searchSuggestions.length > 0 ? (
                        searchSuggestions.map((product, index) => (
                          <Link
                            key={product.id}
                            to={`/product/${product.id}`}
                            onClick={() => setShowSuggestions(false)}
                            onMouseEnter={() => setActiveSuggestionIndex(index)}
                            className={`w-full flex items-center gap-3 p-2.5 rounded-xl transition-colors text-left ${
                              activeSuggestionIndex === index
                                ? 'bg-slate-100 dark:bg-[#262b36]'
                                : 'hover:bg-slate-50 dark:hover:bg-[#262b36]/70'
                            }`}
                          >
                            <div className="w-11 h-11 bg-[#f7f8fa] dark:bg-[#14171e] rounded-lg overflow-hidden shrink-0">
                              <img
                                src={getFirstProductImage(product.image, product)}
                                alt={product.name}
                                className="w-full h-full object-contain p-1"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  const fallback = getCuratedFallback(product.name, product.type, product.category, product.id);
                                  if (e.currentTarget.src !== fallback) e.currentTarget.src = fallback;
                                }}
                              />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                                {product.name}
                              </div>
                              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                                <span className="font-semibold text-slate-800 dark:text-zinc-200 tabular-nums shrink-0">
                                  {product.price.toLocaleString('uk-UA')} ₴
                                </span>
                                {product.category && (
                                  <span className="truncate text-[11px] text-slate-400 dark:text-zinc-500">
                                    · {product.category}
                                  </span>
                                )}
                              </div>
                            </div>
                            <ArrowRight size={14} className="text-slate-400 shrink-0" />
                          </Link>
                        ))
                      ) : (
                        <div className="p-6 text-center text-sm text-slate-500">Нічого не знайдено</div>
                      )}
                    </div>
                    {searchTotalCount > searchSuggestions.length && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowSuggestions(false);
                          navigate('/');
                          setTimeout(() => {
                            document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
                          }, 60);
                        }}
                        className="w-full py-2.5 px-4 border-t border-slate-100 dark:border-zinc-800 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-[#262b36] transition-colors cursor-pointer"
                      >
                        Показати всі результати ({searchTotalCount.toLocaleString('uk-UA')})
                      </button>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </form>
          </div>

          {/* Right Actions */}
          <div className="flex items-center gap-1 sm:gap-2">
            {/* Mobile Subpage Search & Cart Quick Actions */}
            {isSubpage && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileSearchOpen(true);
                    setTimeout(() => mobileSearchInputRef.current?.focus(), 100);
                  }}
                  aria-label="Пошук"
                  className="md:hidden w-10 h-10 flex items-center justify-center rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] cursor-pointer"
                >
                  <Search size={18} strokeWidth={1.9} />
                </button>
                <button
                  type="button"
                  onClick={onCartOpen}
                  aria-label="Кошик"
                  className="md:hidden relative w-10 h-10 flex items-center justify-center rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] cursor-pointer"
                >
                  <ShoppingCart size={18} strokeWidth={1.9} />
                  {totalCartItems > 0 && (
                    <span className="absolute top-1 right-1 bg-blue-600 text-white text-[9px] font-bold min-w-[16px] h-[16px] px-1 rounded-full flex items-center justify-center tabular-nums">
                      {totalCartItems}
                    </span>
                  )}
                </button>
              </>
            )}

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? 'Світла тема' : 'Темна тема'}
              className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] cursor-pointer"
            >
              {isDark ? <Sun size={18} strokeWidth={1.9} /> : <Moon size={18} strokeWidth={1.9} />}
            </button>

            {/* Mobile Quick Account (only on homepage header; subpages have BottomNav/Profile/Cart) */}
            {!isSubpage && (
              <Link
                to={user ? '/profile' : '/auth'}
                aria-label={user ? 'Профіль' : 'Увійти'}
                className="md:hidden w-10 h-10 flex items-center justify-center rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631]"
              >
                {user ? (
                  <span className="w-7 h-7 rounded-lg bg-slate-900 dark:bg-blue-600 text-white font-display font-bold text-[11px] flex items-center justify-center">
                    {(user.displayName?.[0] || user.email?.[0] || 'U').toUpperCase()}
                  </span>
                ) : (
                  <User size={18} strokeWidth={1.9} />
                )}
              </Link>
            )}

            {/* Wishlist (Desktop) */}
            <Link
              to="/wishlist"
              aria-label="Вибране"
              className="hidden md:flex w-10 h-10 items-center justify-center rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631] relative"
            >
              <Heart size={18} strokeWidth={1.9} className={wishlist.length > 0 ? 'fill-rose-500 text-rose-500' : ''} />
              {wishlist.length > 0 && (
                <span className="absolute top-1.5 right-1.5 bg-rose-500 text-white text-[9px] font-bold min-w-[15px] h-[15px] px-1 rounded-full flex items-center justify-center tabular-nums">
                  {wishlist.length}
                </span>
              )}
            </Link>

            {/* Account (Desktop) */}
            <div className="relative hidden md:block">
              {user ? (
                <button
                  type="button"
                  onClick={() => toggleDropdown('user')}
                  aria-label="Профіль"
                  className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-blue-600 text-white font-display font-bold text-xs flex items-center justify-center cursor-pointer"
                >
                  {(user.displayName?.[0] || user.email?.[0] || 'U').toUpperCase()}
                </button>
              ) : (
                <Link
                  to="/auth"
                  aria-label="Увійти"
                  className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631]"
                >
                  <User size={18} strokeWidth={1.9} />
                </Link>
              )}

              <AnimatePresence>
                {activeDropdown === 'user' && user && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    className="absolute right-0 top-full mt-2 w-52 bg-white dark:bg-[#1e222b] rounded-2xl shadow-xl border border-slate-200/80 dark:border-zinc-800 p-2 z-50"
                  >
                    <div className="px-3 py-2 border-b border-slate-100 dark:border-zinc-800 mb-1">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                        {user.displayName || user.email}
                      </div>
                    </div>
                    <Link
                      to="/profile"
                      onClick={() => setActiveDropdown(null)}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#262b36] rounded-xl text-sm font-medium"
                    >
                      <User size={15} />
                      <span>Мій профіль</span>
                    </Link>
                    {isAdmin && (
                      <Link
                        to="/admin"
                        onClick={() => setActiveDropdown(null)}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-blue-600 dark:text-blue-400 hover:bg-slate-100 dark:hover:bg-[#262b36] rounded-xl text-sm font-medium"
                      >
                        <Settings size={15} />
                        <span>Адмін-панель</span>
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-xl text-sm font-medium cursor-pointer"
                    >
                      <LogOut size={15} />
                      <span>Вийти</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Cart CTA (Desktop) */}
            <button
              id="header-cart-btn"
              type="button"
              onClick={onCartOpen}
              className="hidden md:flex items-center gap-2 px-3.5 h-10 bg-slate-900 hover:bg-blue-600 dark:bg-blue-600 dark:hover:bg-blue-500 text-white rounded-xl transition-colors cursor-pointer"
              aria-label="Кошик покупок"
            >
              <ShoppingCart size={17} />
              <span className="text-xs font-semibold tabular-nums">
                {totalCartItems > 0 ? `${total.toLocaleString('uk-UA')} ₴` : 'Кошик'}
              </span>
            </button>

            {/* Mobile Menu */}
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(true)}
              aria-label="Меню"
              className="md:hidden w-11 h-11 flex items-center justify-center rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631]"
            >
              <Menu size={20} strokeWidth={1.9} />
            </button>
          </div>
        </div>
      </header>

      {/* Clean Mobile Top Department + Unified Search & Filter Strip (HomePage only) */}
      {!isSubpage && (
        <div className="md:hidden bg-white dark:bg-[#181b22] border-b border-slate-200/60 dark:border-zinc-800/70 px-3.5 py-2.5 space-y-2">
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#111318] rounded-xl">
          <button
            type="button"
            onClick={() => {
              setMode('auto');
              setSelectedCategory(null);
            }}
            className={`min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all ${
              mode === 'auto'
                ? 'bg-white dark:bg-[#262b36] text-slate-900 dark:text-white shadow-2xs'
                : 'text-slate-500 dark:text-zinc-400'
            }`}
          >
            <Car size={14} />
            <span>Авто та МТЗ</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('plumbing');
              setSelectedCategory(null);
            }}
            className={`min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all ${
              mode === 'plumbing'
                ? 'bg-white dark:bg-[#262b36] text-slate-900 dark:text-white shadow-2xs'
                : 'text-slate-500 dark:text-zinc-400'
            }`}
          >
            <Droplets size={14} />
            <span>Сантехніка</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <form onSubmit={handleSearchSubmit} className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => setIsMobileSearchOpen(true)}
              placeholder="Пошук запчастини чи артикулу..."
              className="w-full min-h-[44px] bg-slate-100 dark:bg-[#111318] rounded-xl py-2 pl-10 pr-9 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Очистити"
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-slate-400"
              >
                <X size={15} />
              </button>
            )}
          </form>

          <button
            type="button"
            onClick={() => {
              navigate('/');
              setTimeout(() => {
                window.dispatchEvent(new CustomEvent('open-catalog-filters'));
              }, 60);
            }}
            aria-label="Фільтри каталогу"
            className="w-11 h-11 shrink-0 flex items-center justify-center bg-slate-100 dark:bg-[#111318] hover:bg-slate-200 dark:hover:bg-[#222631] text-slate-700 dark:text-zinc-200 rounded-xl transition-colors"
          >
            <SlidersHorizontal size={18} />
          </button>
        </div>
      </div>
      )}

      {/* Mobile Drawer */}
      {createPortal(
        <AnimatePresence>
          {isMobileMenuOpen && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsMobileMenuOpen(false)}
                className="fixed inset-0 bg-black/45 backdrop-blur-xs z-[140] md:hidden"
              />
              <motion.div
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ type: 'spring', damping: 30, stiffness: 280 }}
                className="fixed left-0 top-0 h-full w-full max-w-[310px] bg-white dark:bg-[#181b22] shadow-2xl z-[150] md:hidden flex flex-col"
              >
                <div className="px-4 h-14 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
                  <BrandLogo variant="full" imgClassName="h-[22px] w-auto" />
                  <button
                    type="button"
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-500"
                    aria-label="Закрити меню"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-5">
                  <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#111318] rounded-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('auto');
                        setSelectedCategory(null);
                      }}
                      className={`min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all ${
                        mode === 'auto'
                          ? 'bg-white dark:bg-[#262b36] text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-zinc-400'
                      }`}
                    >
                      <Car size={13} />
                      <span>Авто та МТЗ</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('plumbing');
                        setSelectedCategory(null);
                      }}
                      className={`min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all ${
                        mode === 'plumbing'
                          ? 'bg-white dark:bg-[#262b36] text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-zinc-400'
                      }`}
                    >
                      <Droplets size={13} />
                      <span>Сантехніка</span>
                    </button>
                  </div>

                  <div className="space-y-1">
                    {(mode === 'auto' ? AUTO_CATEGORIES : PLUMB_CATEGORIES).map((cat) => {
                      const isCatSelected = (cat === 'Всі товари' && !selectedCategory) || selectedCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            handleCategoryClick(cat);
                            setIsMobileMenuOpen(false);
                          }}
                          className={`w-full min-h-[42px] text-left px-3 py-2 rounded-xl text-sm font-medium transition-colors flex items-center justify-between ${
                            isCatSelected
                              ? 'bg-slate-900 dark:bg-blue-600 text-white font-semibold'
                              : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#222631]'
                          }`}
                        >
                          <span>{cat}</span>
                          {isCatSelected && <Check size={15} />}
                        </button>
                      );
                    })}
                  </div>

                  <div className="pt-3 border-t border-slate-100 dark:border-zinc-800 space-y-2">
                    <a
                      href="tel:+380689180637"
                      onClick={(e) => handlePhoneClick(e, '+380689180637', 'DrawerPhone')}
                      className="flex items-center gap-3 p-3 bg-slate-100 dark:bg-[#222631] rounded-xl"
                    >
                      <Phone size={16} className="text-emerald-600 dark:text-emerald-400" />
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-white tabular-nums">+380 68 918 0637</div>
                        <div className="text-[11px] text-slate-500 dark:text-zinc-400">Пн–Сб: 08:30 – 19:00</div>
                      </div>
                    </a>

                    <div className="grid grid-cols-2 gap-2">
                      <Link
                        to="/order-tracking/search"
                        onClick={() => setIsMobileMenuOpen(false)}
                        className="min-h-[40px] flex items-center justify-center bg-slate-100 dark:bg-[#222631] rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-300"
                      >
                        Відстежити
                      </Link>
                      <Link
                        to="/blog"
                        onClick={() => setIsMobileMenuOpen(false)}
                        className="min-h-[40px] flex items-center justify-center bg-slate-100 dark:bg-[#222631] rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-300"
                      >
                        Блог
                      </Link>
                    </div>
                  </div>
                </div>

                <div className="p-4 border-t border-slate-100 dark:border-zinc-800 space-y-2">
                  {user ? (
                    <>
                      <Link
                        to="/profile"
                        onClick={() => setIsMobileMenuOpen(false)}
                        className="w-full min-h-[42px] flex items-center justify-center gap-2 bg-slate-100 dark:bg-[#222631] text-slate-800 dark:text-zinc-200 rounded-xl font-semibold text-xs"
                      >
                        <User size={15} />
                        <span>{user.displayName || user.email?.split('@')[0]}</span>
                      </Link>
                      {isAdmin && (
                        <Link
                          to="/admin"
                          onClick={() => setIsMobileMenuOpen(false)}
                          className="w-full min-h-[42px] flex items-center justify-center gap-2 bg-blue-600 text-white rounded-xl font-semibold text-xs"
                        >
                          <Settings size={15} />
                          <span>Адмін-панель</span>
                        </Link>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          handleLogout();
                          setIsMobileMenuOpen(false);
                        }}
                        className="w-full min-h-[40px] flex items-center justify-center gap-2 text-rose-500 rounded-xl font-semibold text-xs"
                      >
                        <LogOut size={15} />
                        <span>Вийти</span>
                      </button>
                    </>
                  ) : (
                    <Link
                      to="/auth"
                      onClick={() => setIsMobileMenuOpen(false)}
                      className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-slate-900 dark:bg-blue-600 text-white rounded-xl font-semibold text-sm"
                    >
                      <User size={16} />
                      <span>Увійти</span>
                    </Link>
                  )}
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Mobile Search Sheet */}
      {createPortal(
        <AnimatePresence>
          {isMobileSearchOpen && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsMobileSearchOpen(false)}
                className="fixed inset-0 bg-black/45 backdrop-blur-xs z-[140]"
              />
              <motion.div
                initial={{ y: -30, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: -30, opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed top-0 left-0 right-0 bg-white dark:bg-[#181b22] z-[150] p-4 shadow-xl rounded-b-2xl"
              >
                <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 mb-3">
                  <div className="relative flex-1">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                    <input
                      ref={mobileSearchInputRef}
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Пошук запчастини чи артикулу..."
                      className="w-full min-h-[44px] bg-slate-100 dark:bg-[#111318] rounded-xl py-2 pl-10 pr-4 text-sm text-slate-900 dark:text-white focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsMobileSearchOpen(false)}
                    aria-label="Закрити"
                    className="w-11 h-11 flex items-center justify-center bg-slate-100 dark:bg-[#222631] text-slate-600 dark:text-zinc-300 rounded-xl"
                  >
                    <X size={19} />
                  </button>
                </form>

                {searchQuery.length > 1 && (
                  <div className="max-h-[60vh] overflow-y-auto space-y-1.5 no-scrollbar">
                    {searchSuggestions.length > 0 ? (
                      searchSuggestions.map((product) => (
                        <Link
                          key={product.id}
                          to={`/product/${product.id}`}
                          onClick={() => setIsMobileSearchOpen(false)}
                          className="flex items-center gap-3 p-2 hover:bg-slate-50 dark:hover:bg-[#222631] rounded-xl"
                        >
                          <div className="w-12 h-12 bg-[#f7f8fa] dark:bg-[#111318] rounded-lg overflow-hidden shrink-0">
                            <img
                              src={getFirstProductImage(product.image, product)}
                              alt={product.name}
                              className="w-full h-full object-contain p-1"
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                const fallback = getCuratedFallback(product.name, product.type, product.category, product.id);
                                if (e.currentTarget.src !== fallback) e.currentTarget.src = fallback;
                              }}
                            />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium text-slate-900 dark:text-white truncate">{product.name}</div>
                            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                              <span className="font-semibold text-slate-800 dark:text-zinc-200 tabular-nums shrink-0">
                                {product.price.toLocaleString('uk-UA')} ₴
                              </span>
                              {product.category && (
                                <span className="truncate text-[11px] text-slate-400 dark:text-zinc-500">
                                  · {product.category}
                                </span>
                              )}
                            </div>
                          </div>
                        </Link>
                      ))
                    ) : (
                      <div className="py-8 text-center text-sm text-slate-500">Нічого не знайдено</div>
                    )}
                    {searchTotalCount > searchSuggestions.length && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsMobileSearchOpen(false);
                          navigate('/');
                          setTimeout(() => {
                            document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
                          }, 60);
                        }}
                        className="w-full mt-2 py-2.5 px-4 bg-slate-100 dark:bg-[#222631] rounded-xl text-xs font-semibold text-blue-600 dark:text-blue-400"
                      >
                        Показати всі результати ({searchTotalCount.toLocaleString('uk-UA')})
                      </button>
                    )}
                  </div>
                )}
              </motion.div>
            </>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
});
