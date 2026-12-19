import React, { useState, useEffect } from 'react';
import { supabase } from '../lib/supabaseClient';
import { motion } from 'motion/react';
import { BookOpen, Calendar, User, ArrowRight, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { fallbackBlogPosts } from '../data/fallbackPosts';
import { updatePageMeta } from '../lib/seo';

export interface BlogPost {
  id: string;
  title: string;
  excerpt: string;
  content: string;
  author: string;
  category: string;
  image: string;
  createdAt: string;
  readTime: string;
}

export const BlogPage: React.FC = () => {
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

  useEffect(() => {
    updatePageMeta({
      title: 'Блог та поради — Autoplamb',
      description: 'Корисні статті про вибір автозапчастин, обслуговування МТЗ/ЮМЗ та монтаж сантехніки від експертів Autoplamb.',
      canonicalPath: '/blog',
    });

    const fetchBlog = async () => {
      const { data } = await supabase
        .from('blog')
        .select('*')
        .order('created_at', { ascending: false });

      if (data && data.length > 0) {
        setPosts(
          data.map(post => ({
            ...post,
            image: (post as any).image_url || (post as any).image || '',
            readTime: (post as any).read_time || (post as any).readTime || '',
            createdAt: (post as any).created_at || (post as any).createdAt || new Date().toISOString()
          })) as BlogPost[]
        );
      } else {
        setPosts(fallbackBlogPosts as BlogPost[]);
      }
      setLoading(false);
    };

    fetchBlog();
  }, []);

  const categories = ['Всі', ...Array.from(new Set(posts.map(p => p.category)))];

  const filteredPosts = posts.filter(post => {
    const matchesSearch =
      post.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      post.excerpt.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory = !selectedCategory || selectedCategory === 'Всі' || post.category === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center bg-[#f5f6f8] dark:bg-[#111318]">
        <div className="animate-spin rounded-full h-10 w-10 border-2 border-slate-300 border-t-blue-600" />
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100vh-52px)] bg-[#f5f6f8] dark:bg-[#111318] py-5 sm:py-12 px-3.5 sm:px-4 pb-24 md:pb-14 transition-colors">
      <div className="max-w-7xl mx-auto">
        <div className="text-left sm:text-center mb-5 sm:mb-10">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 rounded-xl text-xs font-bold mb-2.5">
            <BookOpen size={14} />
            <span>Корисні матеріали</span>
          </div>
          <h1 className="text-2xl sm:text-4xl font-display font-extrabold text-slate-900 dark:text-white mb-2 tracking-tight">
            Блог Autoplamb
          </h1>
          <p className="text-xs sm:text-base text-slate-500 dark:text-zinc-400 max-w-2xl sm:mx-auto">
            Практичні поради щодо підбору запчастин МТЗ/ЮМЗ, автотоварів та інженерної сантехніки.
          </p>
        </div>

        {/* Filters & Search */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 sm:gap-5 mb-6 sm:mb-8">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-0.5">
            {categories.map(cat => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 transition-all cursor-pointer border ${
                  selectedCategory === cat || (!selectedCategory && cat === 'Всі')
                    ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                    : 'bg-white dark:bg-[#181b22] text-slate-600 dark:text-zinc-300 border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-80">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input
              type="text"
              placeholder="Пошук статей..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full min-h-[42px] bg-white dark:bg-[#181b22] border border-slate-200/80 dark:border-zinc-800 rounded-xl py-2 pl-10 pr-4 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />
          </div>
        </div>

        {/* Blog Grid */}
        {filteredPosts.length === 0 ? (
          <div className="text-center py-12 bg-white dark:bg-[#181b22] rounded-2xl border border-slate-200/80 dark:border-zinc-800">
            <Search size={36} className="mx-auto text-slate-300 dark:text-zinc-600 mb-3" />
            <h3 className="text-lg font-bold text-slate-900 dark:text-white mb-1">Статей не знайдено</h3>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400">
              Спробуйте змінити параметри пошуку або категорію.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
            {filteredPosts.map((post, idx) => (
              <motion.article
                key={post.id}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(idx * 0.05, 0.25) }}
                className="group bg-white dark:bg-[#181b22] rounded-2xl overflow-hidden border border-slate-200/80 dark:border-zinc-800 hover:shadow-lg transition-all flex flex-col"
              >
                <Link to={`/blog/${post.id}`} className="block relative h-44 sm:h-52 overflow-hidden bg-gradient-to-br from-slate-800 to-blue-900">
                  {post.image ? (
                    <img
                      src={post.image}
                      alt={post.title}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        if (!e.currentTarget.src.endsWith('/images/tools_wrench_clean.jpg')) {
                          e.currentTarget.src = '/images/tools_wrench_clean.jpg';
                        }
                      }}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-white/30">
                      <BookOpen size={44} />
                    </div>
                  )}
                  <div className="absolute top-3 left-3">
                    <span className="px-2.5 py-1 bg-white/95 dark:bg-[#181b22]/95 text-blue-600 dark:text-blue-400 text-[10px] font-bold rounded-lg uppercase tracking-wider">
                      {post.category}
                    </span>
                  </div>
                </Link>
                <div className="p-4 sm:p-5 flex-1 flex flex-col">
                  <div className="flex items-center gap-3 text-[11px] text-slate-400 mb-2 font-medium">
                    <div className="flex items-center gap-1">
                      <Calendar size={12} />
                      <span>{new Date(post.createdAt).toLocaleDateString('uk-UA')}</span>
                    </div>
                    <div className="flex items-center gap-1 truncate">
                      <User size={12} />
                      <span className="truncate">{post.author}</span>
                    </div>
                  </div>
                  <Link to={`/blog/${post.id}`}>
                    <h2 className="text-base sm:text-lg font-display font-bold text-slate-900 dark:text-white mb-2 group-hover:text-blue-600 transition-colors line-clamp-2 leading-snug">
                      {post.title}
                    </h2>
                  </Link>
                  <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 mb-4 line-clamp-2 leading-relaxed flex-1">
                    {post.excerpt}
                  </p>
                  <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-zinc-800">
                    <span className="text-[11px] font-semibold text-slate-400">{post.readTime}</span>
                    <Link
                      to={`/blog/${post.id}`}
                      className="inline-flex items-center gap-1.5 text-xs sm:text-sm text-blue-600 dark:text-blue-400 font-bold"
                    >
                      <span>Читати</span>
                      <ArrowRight size={15} />
                    </Link>
                  </div>
                </div>
              </motion.article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
