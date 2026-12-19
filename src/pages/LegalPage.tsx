import React from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, Shield, FileText, Cookie } from 'lucide-react';

const LEGAL_CONTENT = {
  privacy: {
    title: 'Політика конфіденційності',
    icon: <Shield className="text-blue-600 dark:text-blue-400" size={26} />,
    content: `
      <h3>1. Загальні положення</h3>
      <p>Ця Політика конфіденційності визначає порядок отримання, зберігання, обробки та використання персональних даних користувачів сайту Autoplamb.</p>
      
      <h3>2. Які дані ми збираємо</h3>
      <p>Ми збираємо наступні дані:</p>
      <ul>
        <li>Ім'я та прізвище;</li>
        <li>Номер телефону;</li>
        <li>Адреса електронної пошти;</li>
        <li>Адреса доставки (місто, номер відділення Нової Пошти);</li>
        <li>Інформація про замовлення.</li>
      </ul>

      <h3>3. Мета збору даних</h3>
      <p>Ваші дані використовуються виключно для:</p>
      <ul>
        <li>Оформлення та виконання ваших замовлень;</li>
        <li>Зв'язку з вами щодо статусу замовлення;</li>
        <li>Покращення якості обслуговування;</li>
        <li>Надсилання інформаційних повідомлень (за вашою згодою).</li>
      </ul>

      <h3>4. Захист даних</h3>
      <p>Ми вживаємо всіх необхідних технічних та організаційних заходів для захисту ваших персональних даних від несанкціонованого доступу, зміни або видалення.</p>
    `
  },
  terms: {
    title: 'Публічна оферта',
    icon: <FileText className="text-indigo-600 dark:text-indigo-400" size={26} />,
    content: `
      <h3>1. Предмет договору</h3>
      <p>Продавець зобов'язується передати у власність Покупця товар, а Покупець зобов'язується оплатити і прийняти товар на умовах даного Договору.</p>
      
      <h3>2. Оформлення замовлення</h3>
      <p>Замовлення здійснюється Покупцем через кошик на сайті або за телефоном, вказаним на сайті.</p>

      <h3>3. Оплата та доставка</h3>
      <p>Оплата товару здійснюється готівкою при отриманні (накладений платіж) або за реквізитами. Доставка здійснюється службами доставки по всій території України.</p>

      <h3>4. Повернення товару</h3>
      <p>Покупець має право повернути товар належної якості протягом 14 днів з моменту покупки, якщо товар не був у вжитку та збережено його товарний вигляд.</p>
    `
  },
  cookies: {
    title: 'Політика Cookie',
    icon: <Cookie className="text-emerald-600 dark:text-emerald-400" size={26} />,
    content: `
      <h3>Що таке файли cookie?</h3>
      <p>Файли cookie — це невеликі текстові файли, які зберігаються у вашому браузері під час відвідування нашого сайту.</p>
      
      <h3>Як ми їх використовуємо</h3>
      <p>Ми використовуємо cookie для:</p>
      <ul>
        <li>Збереження товарів у вашому кошику;</li>
        <li>Запам'ятовування ваших налаштувань (наприклад, обраний режим "Авто" чи "Сантехніка");</li>
        <li>Аналізу відвідуваності сайту для його покращення.</li>
      </ul>

      <h3>Як вимкнути cookie</h3>
      <p>Ви можете вимкнути файли cookie у налаштуваннях вашого браузера, проте це може вплинути на функціональність сайту.</p>
    `
  }
};

export const LegalPage: React.FC = () => {
  const { type } = useParams<{ type: string }>();
  const pageData = LEGAL_CONTENT[type as keyof typeof LEGAL_CONTENT];

  if (!pageData) {
    return (
      <div className="min-h-[70vh] bg-[#f5f6f8] dark:bg-[#111318] flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Сторінку не знайдено</h1>
          <Link to="/" className="inline-block text-sm font-bold text-blue-600 dark:text-blue-400 hover:underline">
            Повернутися на головну
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100vh-52px)] bg-[#f5f6f8] dark:bg-[#111318] py-4 sm:py-10 pb-24 md:pb-14 transition-colors">
      <div className="container mx-auto px-3.5 sm:px-4 max-w-3xl">
        <Link
          to="/"
          className="hidden md:inline-flex items-center text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white mb-5 transition-colors group text-sm font-semibold"
        >
          <ArrowLeft size={18} className="mr-2 group-hover:-translate-x-1 transition-transform" />
          Назад до магазину
        </Link>

        <div className="bg-white dark:bg-[#181b22] rounded-2xl p-5 sm:p-9 border border-slate-200/80 dark:border-zinc-800">
          <div className="flex items-center gap-3.5 mb-6">
            <div className="p-3 bg-slate-100 dark:bg-zinc-800 rounded-xl shrink-0">{pageData.icon}</div>
            <h1 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
              {pageData.title}
            </h1>
          </div>

          <div
            className="prose prose-sm sm:prose-base prose-blue dark:prose-invert max-w-none
              prose-h3:text-base sm:prose-h3:text-lg prose-h3:font-bold prose-h3:mt-6 prose-h3:mb-2.5
              prose-p:text-slate-600 dark:prose-p:text-zinc-300 prose-p:leading-relaxed prose-p:mb-3
              prose-ul:list-disc prose-ul:pl-5 prose-ul:mb-3 prose-li:text-slate-600 dark:prose-li:text-zinc-300 prose-li:mb-1.5"
            dangerouslySetInnerHTML={{ __html: pageData.content }}
          />
        </div>

        <div className="mt-6 text-center text-slate-400 dark:text-zinc-500 text-xs">
          Останнє оновлення: 2026 рік
        </div>
      </div>
    </div>
  );
};
