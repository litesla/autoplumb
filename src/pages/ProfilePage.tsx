import React, { useState, useEffect } from 'react';
import { supabase } from '../lib/supabaseClient';
import { motion, AnimatePresence } from 'motion/react';
import {
  User,
  ShoppingBag,
  Heart,
  MapPin,
  LogOut,
  ChevronRight,
  Package,
  Clock,
  CheckCircle,
  Truck,
  XCircle,
  Phone,
  Mail,
  Save,
  Plus,
  Trash2,
  Settings,
  AlertCircle
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Order } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { useWishlist } from '../context/WishlistContext';
import { getCuratedFallback } from '../services/productImageService';
import { triggerHaptic } from '../lib/telegram';

interface UserProfile {
  fullName: string;
  phone: string;
  address: string;
  savedAddresses: string[];
}

const getFirstProductImage = (imgStr?: string) => {
  if (!imgStr) return '';
  const parts = imgStr.split(/,(?=\s*(?:https?:|data:))/i);
  return parts[0]?.trim() || '';
};

export const ProfilePage: React.FC = () => {
  const { user, loading: authLoading, isAdmin, logout } = useAuth();
  const { wishlist } = useWishlist();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<'orders' | 'wishlist' | 'settings' | 'addresses'>('orders');
  const [orders, setOrders] = useState<Order[]>([]);
  const [profile, setProfile] = useState<UserProfile>({
    fullName: '',
    phone: '',
    address: '',
    savedAddresses: []
  });
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [loading, setLoading] = useState(true);
  const [newAddress, setNewAddress] = useState('');
  const [isAddingAddress, setIsAddingAddress] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    if (!authLoading && !user) {
      navigate('/auth');
    }
  }, [user, authLoading, navigate]);

  useEffect(() => {
    if (user) {
      const fetchOrders = async () => {
        let fetchedOrders: Order[] = [];
        try {
          const { data } = await supabase
            .from('orders')
            .select('*')
            .eq('user_id', user.uid)
            .order('created_at', { ascending: false });

          if (data && data.length > 0) {
            fetchedOrders = data.map(o => ({
              ...o,
              items: typeof o.items === 'string' ? JSON.parse(o.items) : o.items
            })) as Order[];
          }
        } catch (e) {
          console.warn('Orders query note:', e);
        }

        try {
          const local = JSON.parse(localStorage.getItem('local_user_orders') || '[]');
          if (Array.isArray(local) && local.length > 0) {
            const existingIds = new Set(fetchedOrders.map(o => String(o.id)));
            local.forEach((lo: any) => {
              if (!existingIds.has(String(lo.id))) {
                fetchedOrders.push({
                  ...lo,
                  items: typeof lo.items === 'string' ? JSON.parse(lo.items) : lo.items
                });
              }
            });
          }
        } catch {}

        setOrders(fetchedOrders);
        setLoading(false);
      };

      fetchOrders();

      const fetchProfile = async () => {
        try {
          const { data } = await supabase
            .from('user_profiles')
            .select('*')
            .eq('id', user.uid)
            .single();

          if (data) {
            setProfile({
              fullName: data.full_name || user.displayName || '',
              phone: data.phone || user.phoneNumber || '',
              address: data.address || '',
              savedAddresses: data.saved_addresses || []
            });
            return;
          }
        } catch {}

        setProfile({
          fullName: user.displayName || user.email?.split('@')[0] || 'Покупець',
          phone: user.phoneNumber || '',
          address: '',
          savedAddresses: []
        });
      };

      fetchProfile();
    }
  }, [user]);

  const showFeedback = (type: 'error' | 'success', text: string) => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 3500);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    try {
      const { error } = await supabase.from('user_profiles').upsert({
        id: user.uid,
        full_name: profile.fullName,
        phone: profile.phone,
        address: profile.address,
        updated_at: new Date().toISOString()
      });
      if (error) throw error;
      setIsEditingProfile(false);
      triggerHaptic('success');
      showFeedback('success', 'Дані профілю збережено');
    } catch (err) {
      console.error('Error saving profile:', err);
      triggerHaptic('error');
      showFeedback('error', 'Не вдалося зберегти профіль. Спробуйте ще раз.');
    }
  };

  const handleAddAddress = async () => {
    if (!newAddress.trim() || !user) return;

    const updatedAddresses = [...(profile.savedAddresses || []), newAddress.trim()];
    try {
      const { error } = await supabase.from('user_profiles').upsert({
        id: user.uid,
        saved_addresses: updatedAddresses,
        updated_at: new Date().toISOString()
      });
      if (error) throw error;
      setProfile({ ...profile, savedAddresses: updatedAddresses });
      setNewAddress('');
      setIsAddingAddress(false);
      triggerHaptic('success');
      showFeedback('success', 'Адресу збережено');
    } catch (err) {
      console.error('Error adding address:', err);
      triggerHaptic('error');
      showFeedback('error', 'Не вдалося додати адресу.');
    }
  };

  const handleDeleteAddress = async (index: number) => {
    if (!user) return;
    const updatedAddresses = profile.savedAddresses.filter((_, i) => i !== index);
    try {
      const { error } = await supabase.from('user_profiles').upsert({
        id: user.uid,
        saved_addresses: updatedAddresses,
        updated_at: new Date().toISOString()
      });
      if (error) throw error;
      setProfile({ ...profile, savedAddresses: updatedAddresses });
      triggerHaptic('selection');
    } catch (err) {
      console.error('Error deleting address:', err);
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      navigate('/');
    } catch (err) {
      console.error('Logout error:', err);
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'pending':
        return <Clock className="text-amber-500" size={16} />;
      case 'processing':
        return <Package className="text-blue-500" size={16} />;
      case 'shipped':
        return <Truck className="text-indigo-500" size={16} />;
      case 'delivered':
        return <CheckCircle className="text-emerald-500" size={16} />;
      case 'cancelled':
        return <XCircle className="text-rose-500" size={16} />;
      default:
        return <Clock className="text-slate-400" size={16} />;
    }
  };

  const getStatusText = (status: string) => {
    switch (status) {
      case 'pending':
        return 'Очікує підтвердження';
      case 'processing':
        return 'В обробці';
      case 'shipped':
        return 'Відправлено';
      case 'delivered':
        return 'Доставлено';
      case 'cancelled':
        return 'Скасовано';
      default:
        return status;
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-[75vh] flex items-center justify-center bg-[#f5f6f8] dark:bg-[#111318]">
        <div className="animate-spin rounded-full h-10 w-10 border-2 border-slate-300 border-t-blue-600" />
      </div>
    );
  }

  if (!user) return null;

  const avatarInitial = (
    user.displayName?.[0] ||
    user.email?.[0] ||
    profile.fullName?.[0] ||
    'U'
  ).toUpperCase();

  const tabItems = [
    { id: 'orders' as const, label: 'Замовлення', count: orders.length, icon: ShoppingBag },
    { id: 'wishlist' as const, label: 'Обране', count: wishlist.length, icon: Heart },
    { id: 'addresses' as const, label: 'Адреси', count: profile.savedAddresses.length, icon: MapPin },
    { id: 'settings' as const, label: 'Профіль', icon: User }
  ];

  return (
    <div className="min-h-screen bg-[#f5f6f8] dark:bg-[#111318] py-4 sm:py-10 px-3.5 sm:px-4 pb-24 md:pb-14 transition-colors">
      <div className="max-w-6xl mx-auto space-y-4">
        {/* Compact Mobile Profile Card + Horizontal Tab Strip */}
        <div className="lg:hidden space-y-3">
          <div className="bg-white dark:bg-[#181b22] p-3.5 rounded-2xl border border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative shrink-0">
                <div className="w-12 h-12 bg-blue-600 text-white rounded-xl flex items-center justify-center text-lg font-display font-extrabold">
                  {avatarInitial}
                </div>
                <div className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 bg-emerald-500 border-2 border-white dark:border-[#181b22] rounded-full" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-display font-bold text-slate-900 dark:text-white truncate">
                  {profile.fullName || user.displayName || 'Мій Профіль'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                  {user.telegramUsername ? `@${user.telegramUsername}` : user.email}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => navigate('/admin')}
                  aria-label="Адмін-панель"
                  className="min-h-[40px] px-3 bg-blue-600 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Settings size={15} />
                  <span>Адмін</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Вийти"
                className="w-10 h-10 flex items-center justify-center rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
              >
                <LogOut size={18} />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-0.5">
            {tabItems.map(tab => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('selection');
                    setActiveTab(tab.id);
                  }}
                  className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 transition-all cursor-pointer border ${
                    isActive
                      ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                      : 'bg-white dark:bg-[#181b22] text-slate-600 dark:text-zinc-300 border-slate-200/80 dark:border-zinc-800'
                  }`}
                >
                  <Icon size={14} />
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span
                      className={`px-1.5 py-0.2 rounded-md text-[10px] tabular-nums ${
                        isActive ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Feedback Banner */}
        <AnimatePresence>
          {feedback && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className={`p-3.5 rounded-xl border text-xs sm:text-sm font-medium flex items-center gap-2 ${
                feedback.type === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {feedback.type === 'error' ? <AlertCircle size={17} /> : <CheckCircle size={17} />}
              <span>{feedback.text}</span>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 lg:gap-8">
          {/* Desktop Sidebar */}
          <div className="hidden lg:block lg:col-span-1">
            <div className="space-y-5 lg:sticky lg:top-24">
              <div className="bg-white dark:bg-[#181b22] p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 text-center">
                <div className="mb-4 flex justify-center">
                  <div className="relative">
                    <div className="w-20 h-20 bg-blue-600 text-white rounded-2xl flex items-center justify-center text-2xl font-display font-extrabold">
                      {avatarInitial}
                    </div>
                    <div className="absolute -bottom-1 -right-1 w-5 h-5 bg-emerald-500 border-2 border-white dark:border-[#181b22] rounded-full" />
                  </div>
                </div>
                <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white mb-0.5 truncate">
                  {profile.fullName || user.displayName || 'Мій Профіль'}
                </h2>
                <p className="text-xs text-slate-400 dark:text-zinc-400 mb-3 truncate">{user.email}</p>

                {(user.telegramUsername || user.authProvider === 'telegram') && (
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#229ED9]/10 text-[#229ED9] text-xs font-bold mb-3">
                    <span>{user.telegramUsername ? `@${user.telegramUsername}` : 'Telegram Mini App'}</span>
                  </div>
                )}

                <div className="pt-3 border-t border-slate-100 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full min-h-[42px] flex items-center justify-center gap-2 text-rose-500 font-bold hover:bg-rose-50 dark:hover:bg-rose-950/20 rounded-xl transition-all text-sm cursor-pointer"
                  >
                    <LogOut size={16} />
                    <span>Вийти</span>
                  </button>
                </div>
              </div>

              <nav className="bg-white dark:bg-[#181b22] p-2.5 rounded-2xl border border-slate-200/80 dark:border-zinc-800 space-y-1">
                {tabItems.map(tab => {
                  const Icon = tab.icon;
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`w-full min-h-[46px] flex items-center justify-between px-3.5 py-2.5 rounded-xl font-bold transition-all cursor-pointer ${
                        isActive
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-50 dark:hover:bg-[#222631]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Icon size={17} />
                        <span className="text-sm">{tab.label}</span>
                      </div>
                      {isActive && <ChevronRight size={16} />}
                    </button>
                  );
                })}
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => navigate('/admin')}
                    className="w-full min-h-[46px] flex items-center justify-between px-3.5 py-2.5 rounded-xl font-bold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/20 transition-all border border-blue-100 dark:border-blue-900/35 mt-1 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Settings size={17} />
                      <span className="text-sm">Адмін-панель</span>
                    </div>
                    <ChevronRight size={16} />
                  </button>
                )}
              </nav>
            </div>
          </div>

          {/* Main Content */}
          <div className="lg:col-span-3">
            <AnimatePresence mode="wait">
              {activeTab === 'orders' && (
                <motion.div
                  key="orders"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  className="space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h1 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
                      Мої замовлення
                    </h1>
                    <div className="px-3 py-1.5 bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 rounded-xl text-xs font-bold text-slate-500 dark:text-zinc-400 tabular-nums">
                      Всього: <span className="text-slate-900 dark:text-white">{orders.length}</span>
                    </div>
                  </div>

                  {orders.length === 0 ? (
                    <div className="bg-white dark:bg-[#181b22] p-8 sm:p-12 rounded-2xl text-center border border-slate-200/80 dark:border-zinc-800">
                      <div className="w-16 h-16 bg-slate-100 dark:bg-zinc-800 text-slate-400 rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <ShoppingBag size={28} />
                      </div>
                      <h3 className="text-lg font-display font-bold text-slate-900 dark:text-white mb-1.5">
                        Замовлень поки немає
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mb-6 max-w-sm mx-auto">
                        Зробіть ваше перше замовлення, і воно з'явиться тут для відстеження.
                      </p>
                      <button
                        type="button"
                        onClick={() => navigate('/')}
                        className="min-h-[44px] bg-blue-600 text-white px-6 py-3 rounded-xl font-bold text-sm hover:bg-blue-700 active:scale-95 transition-all cursor-pointer"
                      >
                        Перейти до покупок
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {orders.map(order => (
                        <div
                          key={order.id}
                          className="bg-white dark:bg-[#181b22] p-4 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3 mb-4 pb-4 border-b border-slate-100 dark:border-zinc-800">
                            <div>
                              <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                                Замовлення #{order.id.toString().slice(-8).toUpperCase()}
                              </div>
                              <div className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 tabular-nums">
                                {new Date(order.created_at).toLocaleDateString('uk-UA')}
                              </div>
                            </div>

                            <div className="flex items-center gap-3">
                              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-zinc-800/80 rounded-xl">
                                {getStatusIcon(order.status)}
                                <span className="font-bold text-xs text-slate-900 dark:text-white">
                                  {getStatusText(order.status)}
                                </span>
                              </div>
                              <div className="text-right tabular-nums">
                                <div className="text-base sm:text-lg font-display font-extrabold text-blue-600 dark:text-blue-400">
                                  {Number(order.total_price).toLocaleString('uk-UA')} ₴
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {order.items.map((item, idx) => (
                              <div
                                key={idx}
                                className="flex items-center gap-3 p-2.5 bg-slate-50/80 dark:bg-[#111318] rounded-xl border border-slate-100 dark:border-zinc-800/80"
                              >
                                <div className="w-12 h-12 bg-white dark:bg-zinc-800 rounded-lg overflow-hidden shrink-0">
                                  <img
                                    src={
                                      getFirstProductImage(item.image) ||
                                      getCuratedFallback(item.name || '', 'auto', '', item.id)
                                    }
                                    alt={item.name}
                                    className="w-full h-full object-contain p-1"
                                    onError={e => {
                                      (e.target as HTMLImageElement).src = getCuratedFallback(
                                        item.name || '',
                                        'auto',
                                        '',
                                        item.id
                                      );
                                    }}
                                  />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                                    {item.name}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
                                    {item.quantity} шт × {item.price.toLocaleString('uk-UA')} грн
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>

                          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-zinc-800 flex justify-end">
                            <button
                              type="button"
                              onClick={() => navigate(`/order-tracking/${order.id}`)}
                              className="w-full sm:w-auto min-h-[42px] px-4 py-2 bg-slate-100 dark:bg-zinc-800 text-slate-900 dark:text-white font-bold text-xs sm:text-sm rounded-xl hover:bg-slate-200 dark:hover:bg-zinc-700 transition-all active:scale-95 cursor-pointer"
                            >
                              Статус замовлення
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </motion.div>
              )}

              {activeTab === 'wishlist' && (
                <motion.div
                  key="wishlist"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  className="space-y-4"
                >
                  <h1 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
                    Список бажань
                  </h1>

                  {wishlist.length === 0 ? (
                    <div className="bg-white dark:bg-[#181b22] p-8 sm:p-12 rounded-2xl text-center border border-slate-200/80 dark:border-zinc-800">
                      <div className="w-16 h-16 bg-slate-100 dark:bg-zinc-800 text-slate-400 rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <Heart size={28} />
                      </div>
                      <h3 className="text-lg font-display font-bold text-slate-900 dark:text-white mb-1.5">
                        Тут поки порожньо
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mb-6 max-w-sm mx-auto">
                        Додавайте товари, які вам подобаються, щоб повернутися до них пізніше.
                      </p>
                      <button
                        type="button"
                        onClick={() => navigate('/')}
                        className="min-h-[44px] bg-blue-600 text-white px-6 py-3 rounded-xl font-bold text-sm hover:bg-blue-700 active:scale-95 transition-all cursor-pointer"
                      >
                        Перейти до товарів
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {wishlist.map(product => (
                        <div
                          key={product.id}
                          onClick={() => navigate(`/product/${product.id}`)}
                          className="bg-white dark:bg-[#181b22] p-3.5 rounded-2xl border border-slate-200/80 dark:border-zinc-800 flex items-center gap-3.5 hover:shadow-md transition-all cursor-pointer"
                        >
                          <div className="w-20 h-20 rounded-xl bg-slate-50 dark:bg-[#111318] overflow-hidden shrink-0 border border-slate-100 dark:border-zinc-800">
                            <img
                              src={
                                getFirstProductImage(product.image) ||
                                getCuratedFallback(product.name, product.type, product.category, product.id)
                              }
                              alt={product.name}
                              className="w-full h-full object-contain p-1.5"
                              onError={e => {
                                (e.target as HTMLImageElement).src = getCuratedFallback(
                                  product.name,
                                  product.type,
                                  product.category,
                                  product.id
                                );
                              }}
                            />
                          </div>
                          <div className="flex-1 min-w-0">
                            <h3 className="font-bold text-sm text-slate-900 dark:text-white line-clamp-2 leading-snug">
                              {product.name}
                            </h3>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400 mt-0.5 truncate">
                              {product.category}
                            </div>
                            <div className="flex items-center justify-between mt-2">
                              <span className="text-base font-display font-extrabold text-slate-900 dark:text-white tabular-nums">
                                {product.price.toLocaleString('uk-UA')} грн
                              </span>
                              <ChevronRight size={18} className="text-slate-400" />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </motion.div>
              )}

              {activeTab === 'addresses' && (
                <motion.div
                  key="addresses"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  className="space-y-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h1 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
                      Адреси доставки
                    </h1>
                    <button
                      type="button"
                      onClick={() => setIsAddingAddress(true)}
                      className="min-h-[42px] flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 text-white rounded-xl font-bold text-xs sm:text-sm hover:bg-blue-700 active:scale-95 transition-all cursor-pointer"
                    >
                      <Plus size={16} />
                      <span>Додати</span>
                    </button>
                  </div>

                  <AnimatePresence>
                    {isAddingAddress && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className="bg-white dark:bg-[#181b22] p-4 sm:p-6 rounded-2xl border border-blue-200 dark:border-blue-900/50 overflow-hidden space-y-3"
                      >
                        <h3 className="text-base font-display font-bold text-slate-900 dark:text-white">Нова адреса</h3>
                        <textarea
                          value={newAddress}
                          onChange={e => setNewAddress(e.target.value)}
                          placeholder="Місто, відділення Нової Пошти або точна адреса..."
                          className="w-full bg-slate-50 dark:bg-[#111318] p-3.5 rounded-xl border border-slate-200 dark:border-zinc-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20 min-h-[92px] text-sm text-slate-900 dark:text-white resize-none"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setIsAddingAddress(false)}
                            className="min-h-[42px] px-4 py-2 font-semibold text-sm text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200 cursor-pointer"
                          >
                            Скасувати
                          </button>
                          <button
                            type="button"
                            onClick={handleAddAddress}
                            className="min-h-[42px] px-5 py-2 bg-blue-600 text-white font-bold text-sm rounded-xl active:scale-95 transition-all cursor-pointer"
                          >
                            Зберегти
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {profile.savedAddresses && profile.savedAddresses.length > 0 ? (
                      profile.savedAddresses.map((addr, idx) => (
                        <div
                          key={idx}
                          className="bg-white dark:bg-[#181b22] p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-zinc-800 flex items-start justify-between gap-3"
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <div className="w-10 h-10 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-xl flex items-center justify-center shrink-0">
                              <MapPin size={18} />
                            </div>
                            <p className="font-medium text-sm text-slate-900 dark:text-white leading-relaxed break-words">
                              {addr}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteAddress(idx)}
                            aria-label="Видалити адресу"
                            className="w-9 h-9 flex items-center justify-center text-slate-400 hover:text-rose-500 transition-colors shrink-0 cursor-pointer"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      ))
                    ) : (
                      <div className="md:col-span-2 py-10 text-center bg-white dark:bg-[#181b22] rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800">
                        <p className="text-sm text-slate-400 font-medium">Ви ще не зберегли жодної адреси доставки.</p>
                      </div>
                    )}
                  </div>
                </motion.div>
              )}

              {activeTab === 'settings' && (
                <motion.div
                  key="settings"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  className="space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h1 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
                      Налаштування профілю
                    </h1>
                    {!isEditingProfile && (
                      <button
                        type="button"
                        onClick={() => setIsEditingProfile(true)}
                        className="min-h-[42px] px-4 py-2 bg-white dark:bg-[#181b22] border border-slate-200 dark:border-zinc-700 text-slate-900 dark:text-white rounded-xl font-bold text-xs sm:text-sm active:scale-95 transition-all cursor-pointer"
                      >
                        Редагувати
                      </button>
                    )}
                  </div>

                  <div className="bg-white dark:bg-[#181b22] p-4 sm:p-7 rounded-2xl border border-slate-200/80 dark:border-zinc-800 max-w-3xl">
                    <form onSubmit={handleSaveProfile} className="space-y-4 sm:space-y-5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="flex items-center gap-1.5 text-xs font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                            <User size={12} />
                            <span>Повне ім'я</span>
                          </label>
                          <input
                            disabled={!isEditingProfile}
                            value={profile.fullName}
                            onChange={e => setProfile({ ...profile, fullName: e.target.value })}
                            className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700 rounded-xl px-3.5 py-2.5 text-sm font-medium text-slate-900 dark:text-white transition-all disabled:opacity-55"
                            placeholder="Ваше ім'я та прізвище"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="flex items-center gap-1.5 text-xs font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                            <Phone size={12} />
                            <span>Телефон</span>
                          </label>
                          <input
                            type="tel"
                            inputMode="tel"
                            disabled={!isEditingProfile}
                            value={profile.phone}
                            onChange={e => setProfile({ ...profile, phone: e.target.value })}
                            className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700 rounded-xl px-3.5 py-2.5 text-sm font-medium text-slate-900 dark:text-white transition-all disabled:opacity-55"
                            placeholder="+380 67 123 45 67"
                          />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="flex items-center gap-1.5 text-xs font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                          <Mail size={12} />
                          <span>Email</span>
                        </label>
                        <div className="w-full min-h-[44px] flex items-center bg-slate-100 dark:bg-[#111318]/60 rounded-xl px-3.5 py-2.5 text-sm font-medium text-slate-500 dark:text-zinc-400 truncate">
                          {user.email}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="flex items-center gap-1.5 text-xs font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                          <MapPin size={12} />
                          <span>Основна адреса</span>
                        </label>
                        <textarea
                          disabled={!isEditingProfile}
                          value={profile.address}
                          onChange={e => setProfile({ ...profile, address: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700 rounded-xl px-3.5 py-2.5 text-sm font-medium text-slate-900 dark:text-white transition-all disabled:opacity-55 h-24 resize-none"
                          placeholder="Ваша головна адреса для замовлень..."
                        />
                      </div>

                      {isEditingProfile && (
                        <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-zinc-800">
                          <button
                            type="button"
                            onClick={() => setIsEditingProfile(false)}
                            className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 font-bold text-sm text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200 cursor-pointer"
                          >
                            Скасувати
                          </button>
                          <button
                            type="submit"
                            className="w-full sm:w-auto min-h-[44px] bg-blue-600 hover:bg-blue-700 text-white px-6 py-2.5 rounded-xl font-bold text-sm active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer"
                          >
                            <Save size={17} />
                            <span>Зберегти</span>
                          </button>
                        </div>
                      )}
                    </form>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
};
