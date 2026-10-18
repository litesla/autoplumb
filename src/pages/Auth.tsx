import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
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
  UserCheck
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const Auth: React.FC = () => {
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const { 
    loginWithEmail, 
    registerWithEmail, 
    loginWithGoogle, 
    loginAsAdmin, 
    loginAsDemoCustomer 
  } = useAuth();
  
  const navigate = useNavigate();
  const location = useLocation();

  const handleRedirectAfterAuth = (isAdminUser: boolean) => {
    // If user arrived from admin redirect, send to /admin, else /profile or back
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
        setSuccess('Успішний вхід! Перенаправляємо...');
        setTimeout(() => {
          handleRedirectAfterAuth(loggedUser.role === 'admin' || loggedUser.email?.toLowerCase().includes('vajopyrto'));
        }, 600);
      } else {
        const registeredUser = await registerWithEmail(email, password, fullName);
        setSuccess('Обліковий запис успішно створено! Вітаємо в AutoPlumb.');
        setTimeout(() => {
          handleRedirectAfterAuth(registeredUser.role === 'admin' || registeredUser.email?.toLowerCase().includes('vajopyrto'));
        }, 700);
      }
    } catch (err: any) {
      console.error('Auth error:', err);
      let msg = err?.message || 'Сталася непередбачена помилка. Спробуйте ще раз.';
      if (msg.includes('operation-not-allowed')) {
        msg = 'Помилка доступу сервісу. Спробуйте знову або скористайтеся швидким входом.';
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
      const user = await loginWithGoogle(email || undefined, fullName || undefined);
      setSuccess('Успішний вхід через Google!');
      setTimeout(() => {
        handleRedirectAfterAuth(user.role === 'admin');
      }, 600);
    } catch (err: any) {
      console.error('Google sign in error:', err);
      setError(err?.message || 'Не вдалося виконати вхід через Google.');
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
      setSuccess('Вхід як Головний Адміністратор виконано!');
      setTimeout(() => {
        navigate('/admin');
      }, 500);
    } catch (err: any) {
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
      setSuccess('Вхід як тестовий покупець виконано!');
      setTimeout(() => {
        navigate('/profile');
      }, 500);
    } catch (err: any) {
      setError(err?.message || 'Помилка швидкого входу покупця');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-[85vh] flex items-center justify-center px-4 py-12 bg-gradient-to-b from-gray-50 via-white to-gray-50 dark:from-black dark:via-gray-950 dark:to-black transition-colors">
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="max-w-md w-full bg-white dark:bg-gray-900 rounded-[32px] p-6 sm:p-10 shadow-2xl shadow-blue-500/5 dark:shadow-none border border-gray-100 dark:border-gray-800"
      >
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 mb-4 shadow-sm">
            <UserCheck size={28} />
          </div>
          <h1 className="text-3xl font-black text-gray-900 dark:text-white tracking-tight mb-2">
            {isLogin ? 'Вхід в особистий кабінет' : 'Створення акаунту'}
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {isLogin 
              ? 'Увійдіть, щоб відстежувати замовлення та керувати профілем' 
              : 'Зареєструйтеся, щоб отримати персональні знижки та історію замовлень'}
          </p>
        </div>

        {/* Tab switcher */}
        <div className="flex bg-gray-100 dark:bg-gray-800/80 p-1.5 rounded-2xl mb-8">
          <button
            type="button"
            onClick={() => {
              setIsLogin(true);
              setError('');
              setSuccess('');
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

        {/* Google sign-in */}
        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={isLoading}
          className="w-full flex items-center justify-center space-x-3 py-3.5 px-4 border border-gray-200 dark:border-gray-700 rounded-2xl font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition-all mb-6 active:scale-[0.99] disabled:opacity-50"
        >
          <svg className="w-5 h-5" viewBox="0 0 24 24">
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
          <span className="text-sm">Продовжити з Google</span>
        </button>

        <div className="relative mb-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-gray-100 dark:border-gray-800"></div>
          </div>
          <div className="relative flex justify-center text-xs">
            <span className="px-4 bg-white dark:bg-gray-900 text-gray-400 font-bold uppercase tracking-wider">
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

        {/* Auth form */}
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

        {/* Quick Demo Access Box */}
        <div className="mt-8 pt-6 border-t border-gray-100 dark:border-gray-800">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest flex items-center gap-1.5">
              <Sparkles size={14} className="text-amber-500" />
              Швидкий доступ в 1 клік
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleQuickAdminLogin}
              disabled={isLoading}
              className="p-3 text-left bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-950/20 dark:to-orange-950/20 border border-amber-200 dark:border-amber-900/50 rounded-2xl hover:border-amber-400 transition-all group"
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
              className="p-3 text-left bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20 border border-blue-200 dark:border-blue-900/50 rounded-2xl hover:border-blue-400 transition-all group"
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-black text-blue-800 dark:text-blue-300">Покупець</span>
                <User size={14} className="text-blue-600 dark:text-blue-400" />
              </div>
              <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                Олександр (демо)
              </p>
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
