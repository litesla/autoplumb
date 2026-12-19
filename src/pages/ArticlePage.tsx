import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { Calendar, ArrowLeft, Share2, Check, ChevronRight, BookOpen } from 'lucide-react';
import Markdown from 'react-markdown';
import { BlogPost } from './BlogPage';
import { fallbackBlogPosts } from '../data/fallbackPosts';
import { triggerHaptic } from '../lib/telegram';
import { updatePageMeta } from '../lib/seo';

export const ArticlePage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [post, setPost] = useState<BlogPost | null>(null);
  const [relatedPosts, setRelatedPosts] = useState<BlogPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (!id) return;

    const fetchPost = async () => {
      try {
        let postData: BlogPost | null = null;

        const { data } = await supabase
          .from('blog')
          .select('*')
          .eq('id', id)
          .maybeSingle();

        if (data) {
          const rawPost = data as any;
          postData = {
            ...rawPost,
            image: rawPost.image_url || rawPost.image || '',
            readTime: rawPost.read_time || rawPost.readTime || '',
            createdAt: rawPost.created_at || rawPost.createdAt || new Date().toISOString()
          };
        } else {
          const fb = fallbackBlogPosts.find(p => p.id === id);
          if (fb) {
            postData = fb as BlogPost;
          }
        }

        if (postData) {
          setPost(postData);
          updatePageMeta({
            title: `${postData.title} — Блог Autoplamb`,
            description: (postData.excerpt || postData.title).slice(0, 160),
            ogType: 'article',
            ogImage: postData.image,
          });

          const { data: related } = await supabase
            .from('blog')
            .select('*')
            .eq('category', postData.category)
            .neq('id', id)
            .limit(3);

          if (related && related.length > 0) {
            setRelatedPosts(
              related.map(p => ({
                ...p,
                image: (p as any).image_url || (p as any).image || '',
                readTime: (p as any).read_time || (p as any).readTime || '',
                createdAt: (p as any).created_at || (p as any).createdAt || new Date().toISOString()
              })) as BlogPost[]
            );
          } else {
            setRelatedPosts(
              fallbackBlogPosts
                .filter(p => p.category === postData!.category && p.id !== id)
                .slice(0, 3) as BlogPost[]
            );
          }
        } else {
          navigate('/blog');
        }
      } catch (err) {
        console.error('Error fetching blog post:', err);
      } finally {
        setLoading(false);
      }
    };

    fetchPost();
    window.scrollTo(0, 0);
  }, [id, navigate]);

  const handleShare = async () => {
    triggerHaptic('selection');
    if (navigator.share) {
      try {
        await navigator.share({
          title: post?.title,
          text: post?.excerpt,
          url: window.location.href
        });
        return;
      } catch {}
    }

    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {}
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center bg-[#f5f6f8] dark:bg-[#111318]">
        <div className="animate-spin rounded-full h-10 w-10 border-2 border-slate-300 border-t-blue-600" />
      </div>
    );
  }

  if (!post) return null;

  return (
    <div className="min-h-[calc(100vh-52px)] bg-[#f5f6f8] dark:bg-[#111318] pb-24 md:pb-14 transition-colors">
      {/* Compact Hero Section */}
      <div className="relative h-56 sm:h-[380px] w-full overflow-hidden bg-gradient-to-br from-slate-900 to-blue-950">
        {post.image ? (
          <img
            src={post.image}
            alt={post.title}
            decoding="async"
            className="w-full h-full object-cover"
            referrerPolicy="no-referrer"
            onError={(e) => {
              if (!e.currentTarget.src.endsWith('/images/tools_wrench_clean.jpg')) {
                e.currentTarget.src = '/images/tools_wrench_clean.jpg';
              }
            }}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-white/15">
            <BookOpen size={72} />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/10" />

        <div className="absolute inset-0 flex flex-col justify-end p-4 sm:p-10">
          <div className="max-w-4xl mx-auto w-full">
            <div className="flex flex-wrap items-center gap-2 mb-2.5">
              <Link
                to="/blog"
                className="px-2.5 py-1 bg-white/20 backdrop-blur-md text-white text-[11px] font-bold rounded-lg uppercase tracking-wider hover:bg-white/30 transition-all"
              >
                {post.category}
              </Link>
              {post.readTime && (
                <span className="text-white/75 text-xs font-medium">· {post.readTime}</span>
              )}
            </div>

            <h1 className="text-xl sm:text-4xl font-display font-extrabold text-white mb-3 leading-tight text-balance">
              {post.title}
            </h1>

            <div className="flex items-center gap-4 text-white/80 text-xs">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 bg-blue-600 rounded-lg flex items-center justify-center text-white font-bold text-xs">
                  {(post.author?.[0] || 'A').toUpperCase()}
                </div>
                <span className="font-semibold">{post.author}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Calendar size={14} />
                <span>{new Date(post.createdAt).toLocaleDateString('uk-UA')}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Content Section */}
      <div className="container mx-auto px-3.5 sm:px-4 py-5 sm:py-10">
        <div className="max-w-4xl mx-auto bg-white dark:bg-[#181b22] rounded-2xl border border-slate-200/80 dark:border-zinc-800 p-4 sm:p-8">
          <div className="prose prose-sm sm:prose-lg dark:prose-invert max-w-none">
            <div className="markdown-body">
              <Markdown>{post.content}</Markdown>
            </div>
          </div>

          <div className="mt-8 pt-5 border-t border-slate-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleShare}
              className="min-h-[42px] inline-flex items-center gap-2 px-4 py-2 bg-slate-100 dark:bg-zinc-800 text-slate-800 dark:text-zinc-200 rounded-xl text-xs sm:text-sm font-bold hover:bg-slate-200 dark:hover:bg-zinc-700 transition-all cursor-pointer"
            >
              {copied ? <Check size={16} className="text-emerald-500" /> : <Share2 size={16} />}
              <span>{copied ? 'Посилання скопійовано' : 'Поділитися'}</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/blog')}
              className="min-h-[42px] inline-flex items-center gap-1.5 text-sm text-blue-600 dark:text-blue-400 font-bold hover:underline cursor-pointer"
            >
              <ArrowLeft size={16} />
              <span>Усі статті</span>
            </button>
          </div>
        </div>
      </div>

      {/* Related Posts */}
      {relatedPosts.length > 0 && (
        <div className="container mx-auto px-3.5 sm:px-4 pt-2 pb-6">
          <div className="max-w-4xl mx-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg sm:text-2xl font-display font-extrabold text-slate-900 dark:text-white">
                Схожі статті
              </h2>
              <Link
                to="/blog"
                className="flex items-center gap-1 text-xs sm:text-sm text-blue-600 dark:text-blue-400 font-bold hover:underline"
              >
                <span>Всі статті</span>
                <ChevronRight size={16} />
              </Link>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {relatedPosts.map(p => (
                <Link
                  key={p.id}
                  to={`/blog/${p.id}`}
                  className="group bg-white dark:bg-[#181b22] rounded-2xl overflow-hidden border border-slate-200/80 dark:border-zinc-800 hover:shadow-md transition-all"
                >
                  <div className="h-32 overflow-hidden bg-gradient-to-br from-slate-800 to-blue-900">
                    {p.image ? (
                      <img
                        src={p.image}
                        alt={p.title}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          if (!e.currentTarget.src.endsWith('/images/tools_wrench_clean.jpg')) {
                            e.currentTarget.src = '/images/tools_wrench_clean.jpg';
                          }
                        }}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-white/25">
                        <BookOpen size={32} />
                      </div>
                    )}
                  </div>
                  <div className="p-3.5">
                    <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1 line-clamp-2 group-hover:text-blue-600 transition-colors">
                      {p.title}
                    </h3>
                    <div className="text-[11px] text-slate-400 font-medium">
                      {new Date(p.createdAt).toLocaleDateString('uk-UA')}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
