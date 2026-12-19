import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, BookOpen, Compass, Home } from 'lucide-react';
import { updatePageMeta } from '../lib/seo';

export const NotFoundPage: React.FC = () => {
  useEffect(() => {
    updatePageMeta({
      title: 'Сторінку не знайдено (404) — Autoplamb',
      description: 'Запитану сторінку не знайдено. Перейдіть до каталогу автозапчастин, комплектуючих МТЗ/ЮМЗ та сантехніки Autoplamb.',
      noindex: true,
    });
  }, []);

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-16 bg-[#f5f6f8] dark:bg-[#111318]">
      <div className="max-w-lg w-full bg-white dark:bg-[#1a1d24] border border-slate-200 dark:border-zinc-800 rounded-3xl p-8 sm:p-10 text-center shadow-sm">
        <div className="w-16 h-16 rounded-2xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto mb-6">
          <Compass size={32} />
        </div>
        <p className="text-xs font-bold uppercase tracking-widest text-blue-600 dark:text-blue-400 mb-2">
          Помилка 404
        </p>
        <h1 className="text-2xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white mb-3">
          Сторінку не знайдено
        </h1>
        <p className="text-sm text-slate-600 dark:text-zinc-400 leading-relaxed mb-8">
          Можливо, посилання застаріло або товар був переміщений. Скористайтеся каталогом, щоб знайти потрібну запчастину чи сантехніку.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Link
            to="/"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold transition-colors"
          >
            <Home size={18} />
            <span>На головну</span>
          </Link>
          <Link
            to="/blog"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-800 dark:text-zinc-200 text-sm font-bold transition-colors"
          >
            <BookOpen size={18} />
            <span>Статті та поради</span>
          </Link>
        </div>
        <button
          type="button"
          onClick={() => window.history.back()}
          className="mt-6 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200 transition-colors cursor-pointer"
        >
          <ArrowLeft size={14} />
          <span>Повернутися назад</span>
        </button>
      </div>
    </div>
  );
};
