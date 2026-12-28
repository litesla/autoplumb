import React, { useState, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, useNavigate, Link, useLocation } from 'react-router-dom';
import { ShopProvider, useShop } from './context/ShopContext';
import { CartProvider } from './context/CartContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { WishlistProvider } from './context/WishlistContext';
import { CompareProvider } from './context/CompareContext';
import { Header } from './components/Header';
import { BrandLogo } from './components/BrandLogo';
import { CustomerChatWidget } from './components/CustomerChatWidget';
import { CartDrawer } from './components/CartDrawer';
import { HomePage } from './pages/HomePage';
import { updatePageMeta } from './lib/seo';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ArrowUp, Package, Settings as SettingsIcon } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { BottomNav } from './components/BottomNav';
import { MaintenanceBanner } from './components/MaintenanceBanner';
import { getSiteSettings } from './lib/supabaseClient';
import { getFirestoreConsoleUrl } from './lib/firebase';
import { useTelegram } from './hooks/useTelegram';

const AdminPage = lazy(() => import('./pages/AdminPage').then(m => ({ default: m.AdminPage })));
const CheckoutPage = lazy(() => import('./pages/CheckoutPage').then(m => ({ default: m.CheckoutPage })));
const OrderTrackingPage = lazy(() => import('./pages/OrderTrackingPage').then(m => ({ default: m.OrderTrackingPage })));
const LegalPage = lazy(() => import('./pages/LegalPage').then(m => ({ default: m.LegalPage })));
const Auth = lazy(() => import('./pages/Auth').then(m => ({ default: m.Auth })));
const WishlistPage = lazy(() => import('./pages/WishlistPage').then(m => ({ default: m.WishlistPage })));
const ComparePage = lazy(() => import('./pages/ComparePage').then(m => ({ default: m.ComparePage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then(m => ({ default: m.ProfilePage })));
const BlogPage = lazy(() => import('./pages/BlogPage').then(m => ({ default: m.BlogPage })));
const ArticlePage = lazy(() => import('./pages/ArticlePage').then(m => ({ default: m.ArticlePage })));
const ProductPage = lazy(() => import('./pages/ProductPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage').then(m => ({ default: m.NotFoundPage })));

const RouteFallback = () => (
  <div className="min-h-[60vh] flex items-center justify-center bg-[#f5f6f8] dark:bg-[#111318]">
    <div className="animate-spin rounded-full h-9 w-9 border-2 border-slate-300 border-t-blue-600" />
  </div>
);

const AppContent = () => {
  const location = useLocation();
  const isAdminRoute = location.pathname.startsWith('/admin');
  const isHomeRoute = location.pathname === '/';
  const hideBottomNav =
    isAdminRoute ||
    location.pathname.startsWith('/product/') ||
    location.pathname.startsWith('/checkout') ||
    location.pathname.startsWith('/auth');
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [isMaintenance, setIsMaintenance] = useState(false);
  const [isQuotaExceeded, setIsQuotaExceeded] = useState(false);
  const { isAdmin } = useAuth();
  const { setMode, setSelectedCategory } = useShop();
  const headerRef = React.useRef<{ openSearch: () => void; openMobileMenu: () => void }>(null);
  const navigate = useNavigate();

  // Initialize and synchronize Telegram WebApp native navigation and events
  useTelegram();

  React.useEffect(() => {
    window.scrollTo(0, 0);
    if (
      location.pathname.startsWith('/admin') ||
      location.pathname.startsWith('/checkout') ||
      location.pathname.startsWith('/profile') ||
      location.pathname.startsWith('/auth')
    ) {
      updatePageMeta({
        title: location.pathname.startsWith('/admin')
          ? 'Адмін-панель — Autoplamb'
          : location.pathname.startsWith('/checkout')
            ? 'Оформлення замовлення — Autoplamb'
            : location.pathname.startsWith('/profile')
              ? 'Особистий кабінет — Autoplamb'
              : 'Вхід та реєстрація — Autoplamb',
        noindex: true,
      });
    }
  }, [location.pathname]);

  React.useEffect(() => {
    const handleQuota = () => setIsQuotaExceeded(true);
    window.addEventListener('firestore-quota-exceeded', handleQuota);
    return () => window.removeEventListener('firestore-quota-exceeded', handleQuota);
  }, []);

  React.useEffect(() => {
    let active = true;
    getSiteSettings().then((settings) => {
      if (active) setIsMaintenance(Boolean(settings?.maintenanceMode));
    });

    const handleDbChange = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.table === 'content') {
        const nextVal = Array.isArray(detail.data) ? detail.data[0]?.value : detail.data?.value;
        if (nextVal && active) {
          setIsMaintenance(Boolean(nextVal.maintenanceMode));
        }
      }
    };

    window.addEventListener('autoplumb_db_change', handleDbChange);
    return () => {
      active = false;
      window.removeEventListener('autoplumb_db_change', handleDbChange);
    };
  }, []);

  React.useEffect(() => {
    const handleScroll = () => {
      setShowBackToTop(window.scrollY > 500);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (isMaintenance && !isAdmin && 
      !window.location.pathname.startsWith('/admin') && 
      !window.location.pathname.startsWith('/auth') && 
      !window.location.pathname.startsWith('/checkout') && 
      !window.location.pathname.startsWith('/order-tracking') &&
      !sessionStorage.getItem('skip_maintenance')) {
    return (
      <div className="min-h-screen bg-white dark:bg-black flex items-center justify-center p-6 text-center">
        <div className="max-w-md space-y-8">
          <div className="w-24 h-24 bg-blue-100 dark:bg-blue-900/30 text-blue-600 rounded-3xl flex items-center justify-center mx-auto mb-8 animate-bounce">
            <SettingsIcon size={48} />
          </div>
          <div className="space-y-4">
            <h1 className="text-4xl font-black text-gray-900 dark:text-white">Технічне обслуговування</h1>
            <p className="text-gray-500 dark:text-gray-400 font-medium leading-relaxed">
              Наразі ми проводимо планові технічні роботи, щоб зробити наш магазин ще кращим для вас.
            </p>
          </div>
          
          <div className="bg-blue-50 dark:bg-blue-900/20 p-6 rounded-3xl border border-blue-100 dark:border-blue-900/50 space-y-4">
            <p className="text-blue-800 dark:text-blue-300 font-bold text-sm">
              Товари в наявності та готові до відправки!
            </p>
            <button 
              onClick={() => {
                sessionStorage.setItem('skip_maintenance', 'true');
                window.location.reload();
              }}
              className="w-full bg-blue-600 text-white py-4 rounded-2xl font-black shadow-lg shadow-blue-600/20 hover:bg-blue-700 transition-all"
            >
              Перейти до покупок
            </button>
          </div>

          <div className="pt-8 text-sm text-gray-400 font-black uppercase tracking-widest">
            Ми скоро повернемося!
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f5f6f8] dark:bg-[#111318] text-slate-900 dark:text-zinc-100 font-sans transition-colors duration-200">
      {!isAdminRoute && (
        <>
          {isQuotaExceeded && (
            <div className="bg-amber-600 text-white py-2.5 px-4 text-center text-xs sm:text-sm font-medium flex flex-wrap items-center justify-center gap-2.5">
              <Package size={16} className="shrink-0" />
              <span>
                Вичерпано денний ліміт читання Firestore (Free Tier). Товари в базі не втрачені — доступ відновиться після оновлення ліміту або переходу на платний режим бази.
              </span>
              {isAdmin && (
                <a
                  href={getFirestoreConsoleUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-bold hover:text-amber-100"
                >
                  Відкрити Firebase Console
                </a>
              )}
              <button
                type="button"
                onClick={() => setIsQuotaExceeded(false)}
                aria-label="Закрити"
                className="ml-1 opacity-80 hover:opacity-100 p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}
          <MaintenanceBanner />
          <Header 
            ref={headerRef}
            onCartOpen={() => setIsCartOpen(true)} 
            onFilterOpen={() => {
              const filterBtn = document.querySelector('[data-filter-trigger]') as HTMLButtonElement;
              if (filterBtn) filterBtn.click();
            }}
          />
        </>
      )}
        
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/checkout" element={<CheckoutPage />} />
            <Route path="/order-tracking/:id" element={<OrderTrackingPage />} />
            <Route path="/legal/:type" element={<LegalPage />} />
            <Route path="/auth" element={<Auth />} />
            <Route path="/wishlist" element={<WishlistPage />} />
            <Route path="/compare" element={<ComparePage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/blog" element={<BlogPage />} />
            <Route path="/blog/:id" element={<ArticlePage />} />
            <Route path="/product/:id" element={<ProductPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>

        <CartDrawer 
          isOpen={isCartOpen} 
          onClose={() => setIsCartOpen(false)} 
          onCheckout={() => {
            setIsCartOpen(false);
            navigate('/checkout');
          }}
        />

        {!hideBottomNav && (
          <BottomNav 
            onCartOpen={() => setIsCartOpen(prev => !prev)}
            onCategoriesOpen={() => headerRef.current?.openMobileMenu()}
          />
        )}

        <AnimatePresence>
          {showBackToTop && !isAdminRoute && !location.pathname.startsWith('/checkout') && !location.pathname.startsWith('/auth') && (
            <motion.button
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.85 }}
              onClick={scrollToTop}
              aria-label="Догори"
              className={`fixed left-3.5 md:left-auto md:right-24 md:bottom-6 z-40 w-11 h-11 flex items-center justify-center bg-white/95 dark:bg-[#1e222b]/95 backdrop-blur-md text-slate-800 dark:text-slate-100 rounded-2xl shadow-lg border border-slate-200/80 dark:border-zinc-800 hover:bg-slate-900 hover:text-white dark:hover:bg-blue-600 transition-all active:scale-95 cursor-pointer ${
                hideBottomNav ? 'bottom-[78px]' : 'bottom-[70px]'
              }`}
            >
              <ArrowUp size={18} />
            </motion.button>
          )}
        </AnimatePresence>

        {!isAdminRoute && (
          <footer className={`${isHomeRoute ? 'block' : 'hidden md:block'} bg-[#181b22] text-zinc-300 pt-10 sm:pt-12 pb-24 md:pb-10 border-t border-zinc-800/80 transition-colors`}>
            <div className="container mx-auto px-4 max-w-7xl">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 sm:gap-8 pb-8 sm:pb-10 border-b border-zinc-800/80">
                
                {/* Column 1: Store info & Direct Contacts */}
                <div className="col-span-2 lg:col-span-1 space-y-3">
                  <Link to="/" className="inline-flex items-center" aria-label="Autoplamb">
                    <BrandLogo variant="full" surface="dark" imgClassName="h-6 sm:h-[26px] w-auto" />
                  </Link>
                  <p className="text-xs text-zinc-400 leading-relaxed max-w-sm">
                    Магазин автозапчастин, комплектуючих МТЗ/ЮМЗ та сантехніки у Сквирі. Доставка по Україні.
                  </p>
                  <div className="space-y-1.5 pt-1 text-xs">
                    <p className="text-zinc-400">Сквира, Київська область, Україна</p>
                    <div className="flex items-center gap-2">
                      <span className="text-zinc-400">Гаряча лінія:</span>
                      <a href="tel:+380689180637" className="font-bold text-white hover:text-blue-400 transition-colors tabular-nums">
                        +380 68 918 0637
                      </a>
                    </div>
                    <div className="text-zinc-400">
                      Графік: <span className="text-zinc-200">Пн–Сб 08:30–19:00</span> · Нд онлайн
                    </div>
                  </div>
                </div>

                {/* Column 2: Catalog Quick Links */}
                <div className="space-y-3">
                  <h4 className="text-xs font-bold text-white uppercase tracking-wider">Каталог</h4>
                  <ul className="space-y-2 text-xs text-zinc-400">
                    {[
                      { label: 'Запчастини для агротехніки', mode: 'auto' as const, category: 'Запчастини для агротехніки' },
                      { label: 'Двигун і ГРМ', mode: 'auto' as const, category: 'Двигун і ГРМ' },
                      { label: 'Гальмівна система', mode: 'auto' as const, category: 'Гальмівна система' },
                      { label: 'Автоелектрика', mode: 'auto' as const, category: 'Автоелектрика' },
                      { label: 'Латунні фітинги', mode: 'plumbing' as const, category: 'Латунні фітинги' },
                      { label: 'Труби й фітинги ППР', mode: 'plumbing' as const, category: 'Поліпропіленові труби й фітинги' },
                    ].map((item) => (
                      <li key={item.category}>
                        <Link
                          to={`/?mode=${item.mode}&category=${encodeURIComponent(item.category)}`}
                          onClick={() => {
                            setMode(item.mode);
                            setSelectedCategory(item.category);
                            setTimeout(() => document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' }), 80);
                          }}
                          className="hover:text-white transition-colors"
                        >
                          {item.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Column 3: Customer Service */}
                <div className="space-y-3">
                  <h4 className="text-xs font-bold text-white uppercase tracking-wider">Покупцям</h4>
                  <ul className="space-y-2 text-xs text-zinc-400">
                    <li>
                      <Link to="/order-tracking/search" className="hover:text-white transition-colors">Відстежити замовлення</Link>
                    </li>
                    <li>
                      <Link to="/legal/terms" className="hover:text-white transition-colors">Доставка та оплата</Link>
                    </li>
                    <li>
                      <Link to="/legal/terms" className="hover:text-white transition-colors">Повернення 14 днів</Link>
                    </li>
                    <li>
                      <Link to="/legal/privacy" className="hover:text-white transition-colors">Конфіденційність</Link>
                    </li>
                    <li>
                      <Link to="/blog" className="hover:text-white transition-colors">Статті та поради</Link>
                    </li>
                  </ul>
                </div>

                {/* Column 4: Shipping & Payment Guarantees */}
                <div className="col-span-2 lg:col-span-1 space-y-3">
                  <h4 className="text-xs font-bold text-white uppercase tracking-wider">Доставка і оплата</h4>
                  <div className="space-y-2.5 text-xs text-zinc-400">
                    <p className="leading-relaxed">
                      Щоденна відправка по Україні службою <strong className="text-zinc-200">Нова Пошта</strong>.
                    </p>
                    <div className="p-3 bg-[#1f232c] rounded-xl border border-zinc-800 space-y-1">
                      <div className="font-semibold text-zinc-200">Оплата при отриманні</div>
                      <div className="text-[11px] text-zinc-400">
                        Перевіряйте товар у відділенні перед оплатою (накладений платіж).
                      </div>
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      Нова Пошта · Накладений платіж · Visa / Mastercard
                    </div>
                  </div>
                </div>

              </div>

              {/* Bottom bar */}
              <div className="pt-6 flex flex-col sm:flex-row justify-between items-center gap-3 text-xs text-zinc-500">
                <div>
                  © 2026 Autoplamb. Всі права захищено.
                </div>
                <div className="flex items-center gap-5">
                  <Link to="/legal/privacy" className="hover:text-zinc-300 transition-colors">Конфіденційність</Link>
                  <Link to="/legal/terms" className="hover:text-zinc-300 transition-colors">Оферта</Link>
                  <Link to="/legal/cookies" className="hover:text-zinc-300 transition-colors">Cookie</Link>
                </div>
              </div>
            </div>
          </footer>
        )}
        {!isAdminRoute && <CustomerChatWidget />}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ShopProvider>
          <CartProvider>
            <WishlistProvider>
              <CompareProvider>
                <Router>
                  <AppContent />
                </Router>
              </CompareProvider>
            </WishlistProvider>
          </CartProvider>
        </ShopProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
