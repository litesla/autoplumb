import React, { useState, useEffect } from 'react';
import { useCart } from '../context/CartContext';
import { useNavigate, Link } from 'react-router-dom';
import {
  Truck,
  CreditCard,
  User,
  ArrowLeft,
  ShieldCheck,
  AlertCircle,
  ChevronDown,
  ShoppingBag,
  MapPin
} from 'lucide-react';
import { supabase, fetchLiveProduct } from '../lib/supabaseClient';
import { auth } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { triggerHaptic } from '../lib/telegram';
import { DeliveryAddressHelper } from '../components/DeliveryAddressHelper';

export const CheckoutPage: React.FC = () => {
  const { items, total, clearCart, refreshPrices } = useCart();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    fullName: user?.displayName || '',
    phone: user?.phoneNumber || '',
    deliveryMethod: 'nova_poshta',
    city: '',
    address: '',
    payment: 'cash',
    comment: '',
    agreed: true
  });
  const [savedAddresses, setSavedAddresses] = useState<string[]>([]);
  const [isSummaryExpanded, setIsSummaryExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setFormData(prev => ({
        ...prev,
        fullName: prev.fullName || user.displayName || '',
        phone: prev.phone || user.phoneNumber || ''
      }));

      const loadSavedProfile = async () => {
        try {
          const { data } = await supabase
            .from('user_profiles')
            .select('full_name, phone, address, saved_addresses')
            .eq('id', user.uid)
            .single();
          if (data) {
            setFormData(prev => ({
              ...prev,
              fullName: prev.fullName || data.full_name || '',
              phone: prev.phone || data.phone || '',
              address: prev.address || data.address || ''
            }));
            if (Array.isArray(data.saved_addresses)) {
              setSavedAddresses(data.saved_addresses);
            }
          }
        } catch {}
      };
      loadSavedProfile();
    }
  }, [user]);

  const totalCount = items.reduce((acc, i) => acc + i.quantity, 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);

    if (!formData.fullName.trim()) {
      triggerHaptic('error');
      setNotice('Будь ласка, вкажіть ваше прізвище та ім\'я');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (!formData.phone.trim() || formData.phone.trim().replace(/\D/g, '').length < 9) {
      triggerHaptic('error');
      setNotice('Будь ласка, вкажіть коректний номер телефону (наприклад: +380 67 123 45 67)');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (formData.deliveryMethod !== 'pickup' && (!formData.city.trim() || !formData.address.trim())) {
      triggerHaptic('error');
      setNotice('Будь ласка, вкажіть місто та номер відділення або адресу доставки');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (!formData.agreed) {
      triggerHaptic('error');
      setNotice('Будь ласка, погодьтеся з умовами використання та політикою конфіденційності');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    setLoading(true);
    triggerHaptic('medium');

    // Listing prices can come from the shared daily catalog. Verify each cart
    // item before accepting an order; never silently charge a changed price.
    try {
      const prices: Record<string, number> = Object.create(null);
      for (const item of items) {
        const current = await fetchLiveProduct(item.id, true);
        if (!current || !Number.isFinite(current.price) || current.price < 0) {
          setNotice('Товар «' + item.name + '» більше недоступний. Перевірте кошик.');
          setLoading(false);
          return;
        }
        if (typeof current.stock === 'number' && Number.isFinite(current.stock) && current.stock <= 0) {
          setNotice('Товар «' + item.name + '» наразі закінчився на складі. Видаліть його з кошика або уточніть поставку за телефоном +380 68 918 0637.');
          setLoading(false);
          return;
        }
        prices[String(item.id)] = current.price;
      }
      if (items.some(item => prices[String(item.id)] !== item.price)) {
        refreshPrices(prices);
        setNotice('Ціни деяких товарів оновилися. Перевірте нову суму та підтвердьте замовлення ще раз.');
        setLoading(false);
        return;
      }
    } catch {
      setNotice('Не вдалося перевірити актуальні ціни. Спробуйте оформити замовлення пізніше.');
      setLoading(false);
      return;
    }

    const deliveryMethodLabel =
      formData.deliveryMethod === 'nova_poshta'
        ? 'Нова Пошта'
        : formData.deliveryMethod === 'ukrposhta'
        ? 'Укрпошта'
        : 'Самовивіз зі складу';

    const fullDeliveryInfo = [
      formData.city ? `Місто: ${formData.city}` : '',
      `Спосіб: ${deliveryMethodLabel}`,
      `Адреса/відділення: ${formData.address || 'Самовивіз'}`,
      formData.fullName ? `Одержувач: ${formData.fullName}` : '',
      formData.comment ? `Коментар: ${formData.comment}` : ''
    ]
      .filter(Boolean)
      .join('\n');

    // Keep items payload compact and valid JSON well under the 20KB Firestore rule limit
    const compactItems = items.map(i => ({
      id: i.id,
      name: String(i.name || '').slice(0, 160),
      price: Number(i.price) || 0,
      quantity: Math.max(1, Math.floor(Number(i.quantity) || 1)),
      image: typeof i.image === 'string' && !i.image.startsWith('data:') ? i.image.slice(0, 500) : '',
    }));

    const orderPayload = {
      items: JSON.stringify(compactItems),
      total_price: total,
      phone: formData.phone.trim(),
      customer_name: formData.fullName.trim() || 'Клієнт',
      delivery_address: fullDeliveryInfo,
      status: 'pending',
      user_id: user?.uid || auth.currentUser?.uid || null
    };

    let confirmedId: string | number | null = null;

    try {
      let { data, error } = await supabase.from('orders').insert(orderPayload).select().single();

      if (error && error.message && error.message.includes('customer_name')) {
        const fallbackPayload = {
          items: JSON.stringify(compactItems),
          total_price: total,
          phone: formData.phone.trim(),
          delivery_address: fullDeliveryInfo,
          status: 'pending',
          user_id: user?.uid || auth.currentUser?.uid || null
        };
        const retryResult = await supabase.from('orders').insert(fallbackPayload).select().single();
        data = retryResult.data;
        error = retryResult.error;
      }

      if (error || !data?.id) {
        throw new Error(error?.message || 'Не вдалося зберегти замовлення в базі даних.');
      }

      confirmedId = data.id;
    } catch (err: any) {
      console.error('Order creation failed:', err);
      triggerHaptic('error');
      setNotice(
        'Не вдалося оформити замовлення через тимчасовий збій сервера. Товари збережено у кошику — спробуйте ще раз або зателефонуйте +380 68 918 0637.'
      );
      setLoading(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    try {
      const existingRaw = localStorage.getItem('local_user_orders') || '[]';
      const existing = JSON.parse(existingRaw);
      const safeExisting = Array.isArray(existing) ? existing : [];
      const newLocalOrder = {
        id: confirmedId,
        items: compactItems,
        total_price: total,
        phone: formData.phone.trim(),
        customer_name: formData.fullName.trim() || 'Клієнт',
        delivery_address: fullDeliveryInfo,
        status: 'pending',
        created_at: new Date().toISOString()
      };
      localStorage.setItem('local_user_orders', JSON.stringify([newLocalOrder, ...safeExisting].slice(0, 50)));
    } catch (err) {
      console.error(err);
    }

    clearCart();
    setLoading(false);
    triggerHaptic('success');
    navigate(`/order-tracking/${confirmedId}`);
  };

  if (items.length === 0) {
    return (
      <div className="min-h-[75vh] flex flex-col items-center justify-center text-center p-6 bg-[#f5f6f8] dark:bg-[#111318] transition-colors">
        <div className="w-16 h-16 bg-blue-50 dark:bg-zinc-800/80 rounded-2xl flex items-center justify-center mb-4 text-blue-600 dark:text-blue-400">
          <Truck size={30} />
        </div>
        <h2 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white mb-2">
          Ваш кошик порожній
        </h2>
        <p className="text-sm text-slate-500 dark:text-zinc-400 max-w-sm mb-6">
          Виберіть автозапчастини або сантехніку в каталозі, щоб оформити замовлення.
        </p>
        <Link
          to="/"
          className="min-h-[44px] inline-flex items-center px-6 py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 active:scale-95 transition-all"
        >
          Перейти до каталогу
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f5f6f8] dark:bg-[#111318] py-4 sm:py-10 pb-28 lg:pb-14 transition-colors">
      <div className="max-w-6xl mx-auto px-3.5 sm:px-6">
        {/* Desktop Back link */}
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
          className="hidden md:inline-flex items-center gap-2 text-slate-500 dark:text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors mb-5 text-sm font-semibold cursor-pointer"
        >
          <ArrowLeft size={16} />
          <span>Назад до покупок</span>
        </button>

        <h1 className="hidden md:block text-3xl font-display font-extrabold text-slate-900 dark:text-white mb-6 tracking-tight">
          Оформлення замовлення
        </h1>

        {/* Mobile Collapsible Order Summary at Top */}
        <div className="lg:hidden mb-4 bg-white dark:bg-[#181b22] rounded-2xl border border-slate-200/80 dark:border-zinc-800 overflow-hidden">
          <button
            type="button"
            onClick={() => setIsSummaryExpanded(prev => !prev)}
            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                <ShoppingBag size={17} />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Ваше замовлення ({totalCount} шт)
                </div>
                <div className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                  {isSummaryExpanded ? 'Натисніть, щоб згорнути' : 'Переглянути товари'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-base font-display font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                {total.toLocaleString('uk-UA')} ₴
              </span>
              <ChevronDown
                size={18}
                className={`text-slate-400 transition-transform ${isSummaryExpanded ? 'rotate-180' : ''}`}
              />
            </div>
          </button>

          {isSummaryExpanded && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-zinc-800 space-y-2.5 max-h-[240px] overflow-y-auto">
              {items.map(item => (
                <div key={item.id} className="flex items-center justify-between gap-2.5 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">{item.name}</div>
                    <div className="text-slate-500 dark:text-zinc-400 tabular-nums">
                      {item.quantity} × {item.price.toLocaleString('uk-UA')} грн
                    </div>
                  </div>
                  <div className="font-bold text-slate-900 dark:text-white tabular-nums shrink-0">
                    {(item.price * item.quantity).toLocaleString('uk-UA')} грн
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Inline validation error banner */}
        {notice && (
          <div className="mb-4 p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs sm:text-sm font-medium flex items-start gap-2.5">
            <AlertCircle size={18} className="shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Form */}
          <div className="lg:col-span-7">
            <form id="checkout-form" onSubmit={handleSubmit} className="space-y-4 sm:space-y-5">
              {/* 1. Contact Info */}
              <div className="bg-white dark:bg-[#181b22] p-4 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 space-y-3.5">
                <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400">
                  <User size={18} />
                  <h3 className="text-base sm:text-lg font-display font-bold text-slate-900 dark:text-white">
                    Контактні дані
                  </h3>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-zinc-400 mb-1.5 uppercase tracking-wider">
                    Прізвище та ім'я <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    autoComplete="name"
                    placeholder="Наприклад: Іван Мельник"
                    className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700/80 rounded-xl px-3.5 py-2.5 text-base sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-all"
                    value={formData.fullName}
                    onChange={e => setFormData({ ...formData, fullName: e.target.value })}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-zinc-400 mb-1.5 uppercase tracking-wider">
                    Номер телефону <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="+380 67 123 45 67"
                    className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700/80 rounded-xl px-3.5 py-2.5 text-base sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-all"
                    value={formData.phone}
                    onChange={e => setFormData({ ...formData, phone: e.target.value })}
                  />
                  <p className="text-[11px] text-slate-400 dark:text-zinc-500 mt-1">
                    Менеджер зателефонує для підтвердження замовлення.
                  </p>
                </div>
              </div>

              {/* 2. Delivery */}
              <div className="bg-white dark:bg-[#181b22] p-4 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 space-y-3.5">
                <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400">
                  <Truck size={18} />
                  <h3 className="text-base sm:text-lg font-display font-bold text-slate-900 dark:text-white">
                    Спосіб доставки
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setFormData(prev => ({
                        ...prev,
                        deliveryMethod: 'nova_poshta',
                        address: prev.deliveryMethod === 'nova_poshta' ? prev.address : '',
                      }))
                    }
                    className={`min-h-[48px] p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      formData.deliveryMethod === 'nova_poshta'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500 ring-2 ring-blue-600/20'
                        : 'border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-[#111318]'
                    }`}
                  >
                    <div className="font-bold text-xs text-slate-900 dark:text-white">Нова Пошта</div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">Відділення / Поштомат (1–2 дні)</div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setFormData(prev => ({
                        ...prev,
                        deliveryMethod: 'ukrposhta',
                        address: prev.deliveryMethod === 'ukrposhta' ? prev.address : '',
                      }))
                    }
                    className={`min-h-[48px] p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      formData.deliveryMethod === 'ukrposhta'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500 ring-2 ring-blue-600/20'
                        : 'border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-[#111318]'
                    }`}
                  >
                    <div className="font-bold text-xs text-slate-900 dark:text-white">Укрпошта</div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">По всій Україні (2–4 дні)</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, deliveryMethod: 'pickup' })}
                    className={`min-h-[48px] p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      formData.deliveryMethod === 'pickup'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500 ring-2 ring-blue-600/20'
                        : 'border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-[#111318]'
                    }`}
                  >
                    <div className="font-bold text-xs text-slate-900 dark:text-white">Самовивіз</div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">Зі складу (Безкоштовно)</div>
                  </button>
                </div>

                {formData.deliveryMethod !== 'pickup' && (
                  <>
                    {savedAddresses.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 flex items-center gap-1">
                          <MapPin size={12} />
                          <span>Збережені адреси:</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {savedAddresses.map((addr, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => setFormData(prev => ({ ...prev, address: addr }))}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-[#222631] text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-blue-50 dark:hover:bg-blue-950/40 border border-slate-200/70 dark:border-zinc-700 truncate max-w-full cursor-pointer"
                            >
                              {addr}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <DeliveryAddressHelper
                      deliveryMethod={formData.deliveryMethod === 'ukrposhta' ? 'ukrposhta' : 'nova_poshta'}
                      city={formData.city}
                      address={formData.address}
                      onCityChange={nextCity => setFormData(prev => ({ ...prev, city: nextCity }))}
                      onAddressChange={nextAddress => setFormData(prev => ({ ...prev, address: nextAddress }))}
                    />
                  </>
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-zinc-400 mb-1.5 uppercase tracking-wider">
                    Коментар (необов'язково)
                  </label>
                  <input
                    type="text"
                    placeholder="Уточнення щодо сумісності чи часу дзвінка"
                    className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700/80 rounded-xl px-3.5 py-2.5 text-base sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-all"
                    value={formData.comment}
                    onChange={e => setFormData({ ...formData, comment: e.target.value })}
                  />
                </div>
              </div>

              {/* 3. Payment */}
              <div className="bg-white dark:bg-[#181b22] p-4 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 space-y-3.5">
                <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400">
                  <CreditCard size={18} />
                  <h3 className="text-base sm:text-lg font-display font-bold text-slate-900 dark:text-white">
                    Спосіб оплати
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, payment: 'cash' })}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                      formData.payment === 'cash'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500 ring-2 ring-blue-600/20'
                        : 'border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-[#111318]'
                    }`}
                  >
                    <div className="font-bold text-sm text-slate-900 dark:text-white">Накладений платіж</div>
                    <div className="text-xs text-slate-500 dark:text-zinc-400">Готівкою або карткою при отриманні</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, payment: 'card' })}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                      formData.payment === 'card'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500 ring-2 ring-blue-600/20'
                        : 'border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-[#111318]'
                    }`}
                  >
                    <div className="font-bold text-sm text-slate-900 dark:text-white">Онлайн карткою / IBAN</div>
                    <div className="text-xs text-slate-500 dark:text-zinc-400">Реквізити після перевірки наявності</div>
                  </button>
                </div>
              </div>

              {/* Consent Checkbox */}
              <div className="flex items-start space-x-3 p-3.5 bg-white dark:bg-[#181b22] rounded-2xl border border-slate-200/80 dark:border-zinc-800">
                <input
                  id="agreed"
                  type="checkbox"
                  required
                  className="w-5 h-5 mt-0.5 text-blue-600 border-slate-300 rounded focus:ring-blue-500 cursor-pointer shrink-0"
                  checked={formData.agreed}
                  onChange={e => setFormData({ ...formData, agreed: e.target.checked })}
                />
                <label htmlFor="agreed" className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed cursor-pointer select-none">
                  Я погоджуюсь з{' '}
                  <Link to="/legal/terms" className="text-blue-600 dark:text-blue-400 font-bold hover:underline">
                    Публічною офертою
                  </Link>{' '}
                  та{' '}
                  <Link to="/legal/privacy" className="text-blue-600 dark:text-blue-400 font-bold hover:underline">
                    Політикою конфіденційності
                  </Link>
                </label>
              </div>

              {/* Desktop Submit Button */}
              <button
                type="submit"
                disabled={loading}
                className="hidden lg:flex w-full min-h-[52px] items-center justify-center bg-blue-600 text-white py-4 rounded-2xl font-display font-bold text-base shadow-lg shadow-blue-600/20 hover:bg-blue-700 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer"
              >
                {loading
                  ? 'Оформлення замовлення...'
                  : `Підтвердити замовлення · ${total.toLocaleString('uk-UA')} грн`}
              </button>
            </form>
          </div>

          {/* Desktop Cart Summary */}
          <div className="hidden lg:block lg:col-span-5">
            <div className="bg-white dark:bg-[#181b22] p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 sticky top-24 space-y-5">
              <h3 className="text-lg font-display font-bold text-slate-900 dark:text-white">
                Ваше замовлення ({totalCount})
              </h3>

              <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
                {items.map(item => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 py-2 border-b border-slate-100 dark:border-zinc-800/80 last:border-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-sm text-slate-900 dark:text-white truncate">{item.name}</div>
                      <div className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                        {item.quantity} × {item.price.toLocaleString('uk-UA')} грн
                      </div>
                    </div>
                    <div className="font-bold text-sm text-slate-900 dark:text-white whitespace-nowrap tabular-nums">
                      {(item.price * item.quantity).toLocaleString('uk-UA')} грн
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-4 border-t border-slate-200 dark:border-zinc-800 space-y-2">
                <div className="flex justify-between items-center text-xs text-slate-500 dark:text-zinc-400">
                  <span>Доставка:</span>
                  <span className="font-semibold text-slate-700 dark:text-zinc-300">За тарифами перевізника</span>
                </div>
                <div className="flex justify-between items-center pt-2 border-t border-slate-100 dark:border-zinc-800">
                  <span className="text-sm font-bold text-slate-700 dark:text-zinc-300">Разом до оплати:</span>
                  <span className="text-2xl font-display font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                    {total.toLocaleString('uk-UA')} грн
                  </span>
                </div>
              </div>

              <div className="p-3 bg-slate-50 dark:bg-zinc-800/50 rounded-xl flex items-center gap-2.5 text-xs text-slate-500 dark:text-zinc-400">
                <ShieldCheck size={18} className="text-emerald-500 shrink-0" />
                <span>Безпечне замовлення. Оплата після перевірки товару при отриманні.</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile Sticky Bottom Checkout CTA Bar */}
      <div className="lg:hidden fixed bottom-0 left-0 right-0 z-[100] bg-white/95 dark:bg-[#181b22]/95 backdrop-blur-lg border-t border-slate-200/80 dark:border-zinc-800 px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0.75rem))] flex items-center justify-between gap-3 shadow-[0_-4px_20px_rgba(0,0,0,0.06)]">
        <div className="min-w-0">
          <div className="text-[10px] font-medium text-slate-500 dark:text-zinc-400">До сплати ({totalCount} шт)</div>
          <div className="text-lg font-display font-extrabold text-slate-900 dark:text-white leading-tight tabular-nums">
            {total.toLocaleString('uk-UA')} <span className="text-xs font-medium text-slate-500">грн</span>
          </div>
        </div>
        <button
          type="submit"
          form="checkout-form"
          disabled={loading}
          className="min-h-[46px] flex-1 max-w-[230px] px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-sm active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer"
        >
          {loading ? 'Оформлення...' : 'Підтвердити замовлення'}
        </button>
      </div>
    </div>
  );
};
export default CheckoutPage;
