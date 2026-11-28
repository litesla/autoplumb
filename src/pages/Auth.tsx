import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Mail, 
  Lock, 
  User, 
  Eye, 
  EyeOff, 
  ShieldCheck, 
  Sparkles, 
  CheckCircle2, 
  AlertCircle, 
  ArrowRight,
  UserCheck,
  Send,
  LogOut,
  ShoppingBag,
  ExternalLink,
  Smartphone
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { triggerHaptic } from '../lib/telegram';

const TelegramIcon = ({ className = "w-5 h-5" }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.74-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .37z" />
  </svg>
);

export const Auth: React.FC = () => {
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // Telegram login state
  const [isTgInputOpen, setIsTgInputOpen] = useState(false);
  const [telegramUsernameInput, setTelegramUsernameInput] = useState('');

  const { 
    user,
    isTelegramWebApp,
    telegramUser,
    loginWithEmail, 
    registerWithEmail, 
    loginWithGoogle, 
    loginWithTelegram,
    loginWithTelegramUsername,
    loginAsAdmin, 
    loginAsDemoCustomer,
    logout
  } = useAuth();
  
  const navigate = useNavigate();
  const location = useLocation();

  const handleRedirectAfterAuth = (isAdminUser: boolean) => {
    const searchParams = new URLSearchParams(location.search);
    const redirectParam = searchParams.get('redirect');

    if (redirectParam) {
      navigate(redirectParam);
      return;
    }

    if (isAdminUser) {
      navigate('/admin');
    } else {
      navigate('/profile');
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setIsLoading(true);

    try {
      if (isLogin) {
        const loggedUser = await loginWithEmail(email, password);
        triggerHaptic('success');
        setSuccess('Успішний вхід! Перенаправляємо...');
        setTimeout(() => {
          handleRedirectAfterAuth(loggedUser.role === 'admin' || loggedUser.email?.toLowerCase().includes('vajopyrto'));
        }, 600);
      } else {
        const registeredUser = await registerWithEmail(email, password, fullName);
        triggerHaptic('success');
        setSuccess('Обліковий запис успішно створено! Вітаємо в AutoPlumb.');
        setTimeout(() => {
          handleRedirectAfterAuth(registeredUser.role === 'admin' || registeredUser.email?.toLowerCase().includes('vajopyrto'));
        }, 700);
      }
    } catch (err: any) {
      triggerHaptic('error');
      console.error('Auth error:', err);
      let msg = err?.message || 'Сталася непередбачена помилка. Спробуйте ще раз.';
      if (msg.includes('operation-not-allowed')) {
        msg = 'Помилка доступу сервісу. Спробуйте знову або скористайтеся входом через Telegram.';
      } else if (msg.includes('user-not-found')) {
        msg = 'Користувача з такою поштою не знайдено. Будь ласка, перейдіть на вкладку «Реєстрація».';
      } else if (msg.includes('wrong-password') || msg.includes('invalid-credential')) {
        msg = 'Невірний пароль. Будь ласка, перевірте правильність написання.';
      } else if (msg.includes('email-already-in-use')) {
        msg = 'Користувач з таким email вже зареєстрований. Спробуйте увійти.';
      } else if (msg.includes('weak-password')) {
        msg = 'Пароль занадто простий. Введіть щонайменше 6 символів.';
      }
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setSuccess('');
    setIsLoading(true);
    try {
      const loggedUser = await loginWithGoogle(email || undefined, fullName || undefined);
      triggerHaptic('success');
      setSuccess('Успішний вхід через Google!');
      setTimeout(() => {
        handleRedirectAfterAuth(loggedUser.role === 'admin');
      }, 600);
    } catch (err: any) {
      triggerHaptic('error');
      console.error('Google sign in error:', err);
      setError(err?.message || 'Не вдалося виконати вхід через Google.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleTelegramSignIn = async (customUser?: any) => {
    setError('');
    setSuccess('');
    setIsLoading(true);
    try {
      const loggedUser = await loginWithTelegram(customUser);
      triggerHaptic('success');
      setSuccess(`Успішний вхід через Telegram як ${loggedUser.displayName}!`);
      setTimeout(() => {
        handleRedirectAfterAuth(loggedUser.role === 'admin');
      }, 600);
    } catch (err: any) {
      triggerHaptic('error');
      console.error('Telegram sign in error:', err);
      setError(err?.message || 'Не вдалося виконати вхід через Telegram.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleTelegramUsernameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!telegramUsernameInput.trim()) return;

    setError('');
    setSuccess('');
    setIsLoading(true);
    try {
      const loggedUser = await loginWithTelegramUsername(telegramUsernameInput);
      triggerHaptic('success');
      setSuccess(`Успішний вхід з Telegram @${telegramUsernameInput.replace(/^@/, '')}!`);
      setTimeout(() => {
        handleRedirectAfterAuth(loggedUser.role === 'admin');
      }, 600);
    } catch (err: any) {
      triggerHaptic('error');
      setError(err?.message || 'Помилка авторизації через Telegram');
    } finally {
      setIsLoading(false);
    }
  };

  const handleQuickAdminLogin = async () => {
    setError('');
    setSuccess('');
    setIsLoading(true);
    try {
      const admin = await loginAsAdmin();
      triggerHaptic('success');
      setSuccess('Вхід як Головний Адміністратор виконано!');
      setTimeout(() => {
        navigate('/admin');
      }, 500);
    } catch (err: any) {
      triggerHaptic('error');
      setError(err?.message || 'Помилка швидкого входу адміністратора');
    } finally {
      setIsLoading(false);
    }
  };

  const handleQuickCustomerLogin = async () => {
    setError('');
    setSuccess('');
    setIsLoading(true);
    try {
      await loginAsDemoCustomer();
      triggerHaptic('success');
      setSuccess('Вхід як тестовий покупець виконано!');
      setTimeout(() => {
        navigate('/profile');
      }, 500);
    } catch (err: any) {
      triggerHaptic('error');
      setError(err?.message || 'Помилка швидкого входу покупця');
    } finally {
      setIsLoading(false);
    }
  };

  // If user is already authenticated
  if (user) {
    return (
      <div className="min-h-[85vh] flex items-center justify-center px-4 py-12 bg-gradient-to-b from-gray-50 via-white to-gray-50 dark:from-black dark:via-gray-950 dark:to-black transition-colors">
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="max-w-md w-full bg-white dark:bg-gray-900 rounded-[32px] p-6 sm:p-10 shadow-2xl shadow-blue-500/5 dark:shadow-none border border-gray-100 dark:border-gray-800 text-center"
        >
          <div className="relative inline-block mb-4">
            <div className="w-20 h-20 bg-blue-600 text-white rounded-2xl flex items-center justify-center text-3xl font-black shadow-lg shadow-blue-600/20">
              {user.displayName?.[0]?.toUpperCase() || user.email?.[0]?.toUpperCase() || 'U'}
            </div>
            {user.authProvider === 'telegram' && (
              <div className="absolute -bottom-1 -right-1 w-7 h-7 bg-[#229ED9] text-white rounded-full flex items-center justify-center shadow-md border-2 border-white dark:border-gray-900">
                <TelegramIcon className="w-4 h-4" />
              </div>
            )}
          </div>

          <h2 className="text-2xl font-black text-gray-900 dark:text-white mb-1">
            {user.displayName || 'Користувач'}
          </h2>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-6 truncate">
            {user.email || 'Авторизовано'}
          </p>

          {isTelegramWebApp && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#229ED9]/10 text-[#229ED9] text-xs font-bold mb-6">
              <TelegramIcon className="w-3.5 h-3.5" />
              <span>Активний сеанс Telegram Mini App</span>
            </div>
          )}

          <div className="space-y-3">
            <button
              onClick={() => navigate('/profile')}
              className="w-full py-3.5 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl font-bold text-sm shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2"
            >
              <User size={18} />
              <span>Перейти в особистий кабінет</span>
            </button>

            <button
              onClick={() => navigate('/')}
              className="w-full py-3.5 px-4 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-800 dark:text-gray-200 rounded-2xl font-bold text-sm transition-all active:scale-[0.98] flex items-center justify-center gap-2"
            >
              <ShoppingBag size={18} />
              <span>Перейти до каталогу товарів</span>
            </button>

            <button
              onClick={async () => {
                await logout();
                triggerHaptic('light');
              }}
              className="w-full py-3 px-4 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-2xl font-bold text-xs transition-all flex items-center justify-center gap-1.5"
            >
              <LogOut size={16} />
              <span>Вийти або змінити обліковий запис</span>
            </button>
          </div>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-[85vh] flex items-center justify-center px-4 py-12 bg-gradient-to-b from-gray-50 via-white to-gray-50 dark:from-black dark:via-gray-950 dark:to-black transition-colors">
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="max-w-md w-full bg-white dark:bg-gray-900 rounded-[32px] p-6 sm:p-10 shadow-2xl shadow-blue-500/5 dark:shadow-none border border-gray-100 dark:border-gray-800"
      >
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 mb-3 shadow-sm">
            <UserCheck size={28} />
          </div>
          <h1 className="text-3xl font-black text-gray-900 dark:text-white tracking-tight mb-2">
            {isLogin ? 'Вхід в особистий кабінет' : 'Створення акаунту'}
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {isTelegramWebApp 
              ? 'Ви відкрили AutoPlumb через Telegram. Увійдіть в 1 клік!' 
              : isLogin 
                ? 'Увійдіть, щоб відстежувати замовлення та керувати профілем' 
                : 'Зареєструйтеся, щоб отримати персональні знижки та історію замовлень'}
          </p>
        </div>

        {/* Telegram Mini App Native Banner if in TMA */}
        {isTelegramWebApp && (
          <div className="mb-6 p-4 rounded-2xl bg-gradient-to-br from-[#229ED9]/15 via-[#229ED9]/10 to-blue-600/10 border border-[#229ED9]/30 text-slate-800 dark:text-slate-100 shadow-sm">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-11 h-11 rounded-2xl bg-[#229ED9] text-white flex items-center justify-center shadow-md shrink-0">
                <TelegramIcon className="w-6 h-6" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-black uppercase tracking-wider text-[#229ED9]">Telegram Mini App</span>
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                </div>
                <p className="text-sm font-black truncate">
                  {telegramUser?.first_name 
                    ? `${telegramUser.first_name} ${telegramUser.last_name || ''}`.trim()
                    : 'Користувач Telegram'}
                  {telegramUser?.username && (
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 ml-1.5">
                      (@{telegramUser.username})
                    </span>
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => handleTelegramSignIn(telegramUser)}
              disabled={isLoading}
              className="w-full py-3.5 px-4 bg-[#229ED9] hover:bg-[#1e8ec3] text-white rounded-xl font-bold text-sm shadow-md shadow-[#229ED9]/25 flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-50"
            >
              <TelegramIcon className="w-5 h-5" />
              <span>Увійти в 1 клік через Telegram</span>
            </button>
          </div>
        )}

        {/* Tab switcher */}
        <div className="flex bg-gray-100 dark:bg-gray-800/80 p-1.5 rounded-2xl mb-6">
          <button
            type="button"
            onClick={() => {
              setIsLogin(true);
              setError('');
              setSuccess('');
              triggerHaptic('selection');
            }}
            className={`flex-1 py-3 rounded-xl font-bold text-sm transition-all ${
              isLogin 
                ? 'bg-white dark:bg-gray-700 shadow-sm text-blue-600 dark:text-blue-400' 
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
            }`}
          >
            Вхід
          </button>
          <button
            type="button"
            onClick={() => {
              setIsLogin(false);
              setError('');
              setSuccess('');
              triggerHaptic('selection');
            }}
            className={`flex-1 py-3 rounded-xl font-bold text-sm transition-all ${
              !isLogin 
                ? 'bg-white dark:bg-gray-700 shadow-sm text-blue-600 dark:text-blue-400' 
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
            }`}
          >
            Реєстрація
          </button>
        </div>

        {/* Fast Social Sign-in Grid: Telegram & Google */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
          {/* Telegram Login Button */}
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              if (isTelegramWebApp || telegramUser) {
                handleTelegramSignIn(telegramUser);
              } else {
                setIsTgInputOpen(prev => !prev);
              }
            }}
            disabled={isLoading}
            className="w-full flex items-center justify-center space-x-2.5 py-3.5 px-4 bg-[#229ED9]/10 hover:bg-[#229ED9]/20 text-[#229ED9] border border-[#229ED9]/30 rounded-2xl font-bold text-sm transition-all active:scale-[0.99] disabled:opacity-50"
          >
            <TelegramIcon className="w-5 h-5 text-[#229ED9]" />
            <span>Telegram</span>
          </button>

          {/* Google Sign-in */}
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={isLoading}
            className="w-full flex items-center justify-center space-x-2.5 py-3.5 px-4 border border-gray-200 dark:border-gray-700 rounded-2xl font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition-all active:scale-[0.99] disabled:opacity-50"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
              />
            </svg>
            <span className="text-sm">Google</span>
          </button>
        </div>

        {/* Expandable Telegram Username Entry for web/desktop */}
        <AnimatePresence>
          {isTgInputOpen && (
            <motion.form 
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              onSubmit={handleTelegramUsernameSubmit}
              className="overflow-hidden mb-6 p-4 rounded-2xl bg-sky-50 dark:bg-sky-950/20 border border-sky-200 dark:border-sky-900/50 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-sky-800 dark:text-sky-300 uppercase tracking-wide flex items-center gap-1.5">
                  <TelegramIcon className="w-4 h-4 text-[#229ED9]" />
                  Вхід через Telegram (Web / Desktop)
                </span>
              </div>
              <p className="text-[11px] text-gray-500 dark:text-gray-400">
                Введіть ваш Telegram нікнейм або номер телефону для швидкої синхронізації:
              </p>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-bold text-gray-400 text-sm">@</span>
                  <input
                    type="text"
                    value={telegramUsernameInput}
                    onChange={(e) => setTelegramUsernameInput(e.target.value)}
                    placeholder="username"
                    className="w-full pl-8 pr-3 py-2.5 bg-white dark:bg-gray-800 border border-sky-300 dark:border-sky-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#229ED9]/30 dark:text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!telegramUsernameInput.trim() || isLoading}
                  className="px-4 py-2.5 bg-[#229ED9] hover:bg-[#1e8ec3] text-white text-xs font-bold rounded-xl shadow-sm transition-all disabled:opacity-50"
                >
                  Увійти
                </button>
              </div>
            </motion.form>
          )}
        </AnimatePresence>

        <div className="relative mb-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-gray-100 dark:border-gray-800"></div>
          </div>
          <div className="relative flex justify-center text-xs">
            <span className="px-4 bg-white dark:bg-gray-900 text-gray-400 font-bold uppercase tracking-wider text-[11px]">
              або за допомогою пошти
            </span>
          </div>
        </div>

        {/* Error / Success messages */}
        <AnimatePresence mode="wait">
          {error && (
            <motion.div 
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="flex items-start gap-3 p-4 mb-6 rounded-2xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 text-sm font-medium"
            >
              <AlertCircle size={20} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </motion.div>
          )}

          {success && (
            <motion.div 
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="flex items-start gap-3 p-4 mb-6 rounded-2xl bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-300 text-sm font-medium"
            >
              <CheckCircle2 size={20} className="shrink-0 mt-0.5" />
              <span>{success}</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Standard Email Auth form */}
        <form onSubmit={handleEmailAuth} className="space-y-4">
          {!isLogin && (
            <div>
              <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wide">
                Ваше ім'я / ПІБ
              </label>
              <div className="relative">
                <User size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Олександр Коваленко"
                  className="w-full pl-11 pr-4 py-3.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-2xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-sm text-gray-900 dark:text-white transition-all"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wide">
              Електронна пошта
            </label>
            <div className="relative">
              <Mail size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="client@autoplumb.com.ua"
                required
                className="w-full pl-11 pr-4 py-3.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-2xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-sm text-gray-900 dark:text-white transition-all"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wide">
              Пароль
            </label>
            <div className="relative">
              <Lock size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isLogin ? 'Введіть пароль' : 'Мінімум 6 символів'}
                required
                minLength={6}
                className="w-full pl-11 pr-11 py-3.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-2xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-sm text-gray-900 dark:text-white transition-all"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full mt-2 py-4 px-6 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl font-bold text-base shadow-lg shadow-blue-500/25 transition-all active:scale-[0.98] disabled:opacity-50 flex items-center justify-center space-x-2"
          >
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <>
                <span>{isLogin ? 'Увійти в кабінет' : 'Зареєструватися'}</span>
                <ArrowRight size={18} />
              </>
            )}
          </button>
        </form>

        {/* Quick 1-Click Access Box */}
        <div className="mt-8 pt-6 border-t border-gray-100 dark:border-gray-800">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest flex items-center gap-1.5">
              <Sparkles size={14} className="text-amber-500" />
              Швидкий вхід в 1 клік
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleQuickAdminLogin}
              disabled={isLoading}
              className="p-3 text-left bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-950/20 dark:to-orange-950/20 border border-amber-200 dark:border-amber-900/50 rounded-2xl hover:border-amber-400 transition-all group active:scale-[0.98]"
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-black text-amber-800 dark:text-amber-300">Адміністратор</span>
                <ShieldCheck size={14} className="text-amber-600 dark:text-amber-400" />
              </div>
              <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                vajopyrto@gmail.com
              </p>
            </button>

            <button
              type="button"
              onClick={handleQuickCustomerLogin}
              disabled={isLoading}
              className="p-3 text-left bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20 border border-blue-200 dark:border-blue-900/50 rounded-2xl hover:border-blue-400 transition-all group active:scale-[0.98]"
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-black text-blue-800 dark:text-blue-300">Покупець (демо)</span>
                <User size={14} className="text-blue-600 dark:text-blue-400" />
              </div>
              <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                Олександр Коваленко
              </p>
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
