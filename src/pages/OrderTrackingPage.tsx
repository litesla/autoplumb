import React, { useState, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { Package, Truck, CheckCircle, Clock, MapPin, Phone, Search, ArrowRight, ArrowLeft } from 'lucide-react';
import { Order } from '../lib/utils';
import { motion } from 'motion/react';
import { supabase } from '../lib/supabaseClient';
import { useAuth } from '../context/AuthContext';

export const OrderTrackingPage: React.FC = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isSearchMode = !id || id === 'search';

  const [order, setOrder] = useState<Order | null>(null);
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [searchId, setSearchId] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (isSearchMode) {
      const loadRecentOrders = async () => {
        setLoading(true);
        let list: Order[] = [];

        if (user) {
          try {
            const { data } = await supabase
              .from('orders')
              .select('*')
              .eq('user_id', user.uid)
              .order('created_at', { ascending: false })
              .limit(10);
            if (data && data.length > 0) {
              list = data.map(o => ({
                ...o,
                items: typeof o.items === 'string' ? JSON.parse(o.items) : o.items
              })) as Order[];
            }
          } catch {}
        }

        try {
          const localOrders = JSON.parse(localStorage.getItem('local_user_orders') || '[]');
          if (Array.isArray(localOrders)) {
            const seen = new Set(list.map(o => String(o.id)));
            localOrders.forEach((lo: any) => {
              if (!seen.has(String(lo.id))) {
                list.push({
                  ...lo,
                  items: typeof lo.items === 'string' ? JSON.parse(lo.items) : lo.items
                });
              }
            });
          }
        } catch {}

        setRecentOrders(list);
        setLoading(false);
      };

      loadRecentOrders();
      return;
    }

    const fetchOrder = async () => {
      setLoading(true);
      try {
        const { data } = await supabase
          .from('orders')
          .select('*')
          .eq('id', id)
          .single();

        if (data) {
          setOrder({
            ...data,
            items: typeof data.items === 'string' ? JSON.parse(data.items) : data.items
          } as Order);
          setLoading(false);
          return;
        }
      } catch (err) {
        console.warn('Supabase fetch order notice:', err);
      }

      try {
        const localOrders = JSON.parse(localStorage.getItem('local_user_orders') || '[]');
        const found = localOrders.find((o: any) => String(o.id) === String(id));
        if (found) {
          setOrder(found);
        } else {
          setOrder(null);
        }
      } catch (e) {
        console.error(e);
      }

      setLoading(false);
    };

    fetchOrder();

    const channel = supabase
      .channel(`order_tracking_${id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'orders',
          filter: `id=eq.${id}`
        },
        payload => {
          if (payload.new) {
            setOrder({
              ...payload.new,
              items: typeof payload.new.items === 'string' ? JSON.parse(payload.new.items) : payload.new.items
            } as Order);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [id, isSearchMode, user]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchId.trim().replace(/^#/, '');
    if (!trimmed) return;
    navigate(`/order-tracking/${trimmed}`);
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] bg-[#f5f6f8] dark:bg-[#111318] flex items-center justify-center text-slate-600 dark:text-zinc-400 font-medium">
        <div className="animate-spin rounded-full h-9 w-9 border-2 border-slate-300 border-t-blue-600" />
      </div>
    );
  }

  if (isSearchMode) {
    return (
      <div className="min-h-[calc(100vh-52px)] bg-[#f5f6f8] dark:bg-[#111318] py-5 sm:py-12 px-3.5 sm:px-4 pb-24 md:pb-14">
        <div className="max-w-2xl mx-auto space-y-5">
          <div className="bg-white dark:bg-[#181b22] p-5 sm:p-7 rounded-2xl border border-slate-200/80 dark:border-zinc-800 space-y-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 dark:text-white">
                Відстеження замовлення
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mt-1">
                Введіть номер замовлення, щоб перевірити поточний статус
              </p>
            </div>

            <form onSubmit={handleSearchSubmit} className="flex gap-2">
              <div className="relative flex-1">
                <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchId}
                  onChange={e => setSearchId(e.target.value)}
                  placeholder="Наприклад: 1743..."
                  className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700 rounded-xl pl-10 pr-3.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/25"
                />
              </div>
              <button
                type="submit"
                disabled={!searchId.trim()}
                className="min-h-[44px] px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-sm disabled:opacity-40 cursor-pointer shrink-0"
              >
                Знайти
              </button>
            </form>
          </div>

          {recentOrders.length > 0 ? (
            <div className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 px-1">
                Ваші останні замовлення
              </h2>
              {recentOrders.map(item => (
                <Link
                  key={item.id}
                  to={`/order-tracking/${item.id}`}
                  className="block bg-white dark:bg-[#181b22] p-4 rounded-2xl border border-slate-200/80 dark:border-zinc-800 hover:border-blue-500/50 transition-all"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 dark:text-white">
                        Замовлення #{String(item.id).slice(-8)}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 tabular-nums">
                        {new Date(item.created_at).toLocaleDateString('uk-UA')} · {item.items?.length || 1} позицій
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-display font-extrabold text-sm text-blue-600 dark:text-blue-400 tabular-nums">
                        {Number(item.total_price).toLocaleString('uk-UA')} ₴
                      </span>
                      <ArrowRight size={16} className="text-slate-400" />
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className="bg-white dark:bg-[#181b22] p-8 rounded-2xl border border-slate-200/80 dark:border-zinc-800 text-center space-y-3">
              <Package size={32} className="mx-auto text-slate-300 dark:text-zinc-600" />
              <div className="text-sm font-bold text-slate-900 dark:text-white">Оформлених замовлень ще немає</div>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Після оформлення покупки статус замовлення з'явиться тут автоматично.
              </p>
              <Link
                to="/"
                className="inline-flex items-center justify-center min-h-[44px] px-5 bg-blue-600 text-white rounded-xl text-sm font-bold"
              >
                До каталогу
              </Link>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-[70vh] bg-[#f5f6f8] dark:bg-[#111318] flex flex-col items-center justify-center text-center p-6 space-y-4 pb-24">
        <h2 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 dark:text-white">
          Замовлення #{id} не знайдено
        </h2>
        <p className="text-sm text-slate-500 dark:text-zinc-400 max-w-sm">
          Можливо, номер замовлення вказано невірно або воно ще обробляється.
        </p>
        <div className="flex flex-wrap justify-center gap-2.5">
          <Link
            to="/order-tracking/search"
            className="min-h-[44px] inline-flex items-center px-5 py-2.5 bg-slate-200 dark:bg-zinc-800 text-slate-900 dark:text-white rounded-xl text-sm font-bold"
          >
            Всі замовлення
          </Link>
          <Link
            to="/"
            className="min-h-[44px] inline-flex items-center px-5 py-2.5 bg-blue-600 text-white rounded-xl text-sm font-bold hover:bg-blue-700 transition-colors"
          >
            До каталогу
          </Link>
        </div>
      </div>
    );
  }

  const steps = [
    { key: 'pending', label: 'Прийнято', icon: Clock },
    { key: 'processing', label: 'В роботі', icon: Package },
    { key: 'shipped', label: 'Відправлено', icon: Truck },
    { key: 'delivered', label: 'Доставлено', icon: CheckCircle }
  ];

  const currentStepIndex = Math.max(0, steps.findIndex(s => s.key === order.status));

  return (
    <div className="min-h-[calc(100vh-52px)] bg-[#f5f6f8] dark:bg-[#111318] py-4 sm:py-10 px-3.5 sm:px-4 pb-24 md:pb-14">
      <div className="max-w-4xl mx-auto">
        <button
          type="button"
          onClick={() => navigate('/order-tracking/search')}
          className="hidden md:inline-flex items-center gap-2 text-slate-500 dark:text-zinc-400 hover:text-blue-600 mb-4 text-sm font-semibold cursor-pointer"
        >
          <ArrowLeft size={16} />
          <span>Усі замовлення</span>
        </button>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white dark:bg-[#181b22] rounded-2xl border border-slate-200/80 dark:border-zinc-800 overflow-hidden"
        >
          <div className="bg-gradient-to-r from-blue-600 to-indigo-700 p-5 sm:p-8 text-white">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-6">
              <div>
                <div className="text-[11px] text-blue-200 uppercase tracking-wider font-bold mb-0.5">
                  Статус замовлення
                </div>
                <h1 className="text-xl sm:text-3xl font-display font-extrabold">
                  Замовлення #{String(order.id).slice(-8)}
                </h1>
              </div>
              <span className="px-3 py-1 bg-white/20 backdrop-blur-md rounded-xl text-xs font-bold uppercase tracking-wider">
                {steps[currentStepIndex]?.label || order.status}
              </span>
            </div>

            <div className="grid grid-cols-4 gap-1.5 sm:gap-4 relative pt-1">
              <div className="absolute top-5 sm:top-6 left-4 right-4 h-0.5 bg-white/25 -z-0" />
              <div
                className="absolute top-5 sm:top-6 left-4 h-0.5 bg-white transition-all duration-700 -z-0"
                style={{ width: `${Math.max(0, (currentStepIndex / (steps.length - 1)) * 92)}%` }}
              />

              {steps.map((step, idx) => {
                const Icon = step.icon;
                const isCompleted = idx <= currentStepIndex;
                return (
                  <div key={step.key} className="flex flex-col items-center relative z-10 text-center">
                    <div
                      className={`w-9 h-9 sm:w-11 sm:h-11 rounded-full flex items-center justify-center mb-1.5 transition-colors duration-500 ${
                        isCompleted ? 'bg-white text-blue-600 shadow-md' : 'bg-blue-500/80 text-blue-100'
                      }`}
                    >
                      <Icon size={17} />
                    </div>
                    <span className={`text-[10px] sm:text-xs font-bold leading-tight ${isCompleted ? 'text-white' : 'text-blue-200'}`}>
                      {step.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="p-4 sm:p-8 grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8">
            <div className="space-y-3">
              <h3 className="text-base font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Truck size={17} className="text-blue-600" />
                <span>Деталі доставки</span>
              </h3>
              <div className="space-y-2.5">
                <div className="flex items-start gap-3 p-3 bg-slate-50 dark:bg-[#111318] rounded-xl border border-slate-100 dark:border-zinc-800">
                  <div className="p-2 bg-blue-100 dark:bg-blue-900/40 rounded-lg text-blue-600 dark:text-blue-400 shrink-0">
                    <Phone size={16} />
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 dark:text-zinc-500 font-bold uppercase tracking-wider">Телефон</div>
                    <div className="font-bold text-slate-900 dark:text-white text-sm tabular-nums">{order.phone}</div>
                  </div>
                </div>
                <div className="flex items-start gap-3 p-3 bg-slate-50 dark:bg-[#111318] rounded-xl border border-slate-100 dark:border-zinc-800">
                  <div className="p-2 bg-blue-100 dark:bg-blue-900/40 rounded-lg text-blue-600 dark:text-blue-400 shrink-0">
                    <MapPin size={16} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10px] text-slate-400 dark:text-zinc-500 font-bold uppercase tracking-wider">
                      Адреса та відділення
                    </div>
                    <div className="font-semibold text-slate-900 dark:text-white text-xs sm:text-sm whitespace-pre-line break-words">
                      {order.delivery_address}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-base font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Package size={17} className="text-blue-600" />
                <span>Замовлені позиції</span>
              </h3>
              <div className="space-y-2.5">
                {order.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-zinc-800 last:border-0 gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white text-sm leading-snug truncate">
                        {item.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-zinc-400">Кількість: {item.quantity} шт.</div>
                    </div>
                    <div className="font-bold text-blue-600 dark:text-blue-400 text-sm whitespace-nowrap tabular-nums">
                      {(item.price * item.quantity).toLocaleString('uk-UA')} грн
                    </div>
                  </div>
                ))}
                <div className="pt-3 border-t border-slate-200 dark:border-zinc-800 flex justify-between items-center">
                  <span className="font-bold text-slate-500 dark:text-zinc-400 uppercase text-xs tracking-wider">Разом:</span>
                  <span className="text-xl font-display font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {Number(order.total_price).toLocaleString('uk-UA')} грн
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="p-4 sm:p-6 bg-slate-50 dark:bg-[#111318] border-t border-slate-100 dark:border-zinc-800 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="text-xs text-slate-500 dark:text-zinc-400 text-center sm:text-left">
              Менеджер зв'яжеться з вами за номером <strong className="text-slate-800 dark:text-zinc-200">{order.phone}</strong>
            </div>
            <Link
              to="/"
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center px-6 py-2.5 bg-blue-600 text-white rounded-xl text-sm font-bold hover:bg-blue-700 transition-colors cursor-pointer"
            >
              Повернутися до покупок
            </Link>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
