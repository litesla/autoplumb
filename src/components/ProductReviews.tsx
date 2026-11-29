import React, { useState, useEffect } from 'react';
import { Star, User, MessageSquare, Send, Loader2, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { useAuth } from '../context/AuthContext';
import { motion, AnimatePresence } from 'motion/react';
import { Link } from 'react-router-dom';

interface Review {
  id: string;
  productId: string;
  userId: string;
  userName: string;
  rating: number;
  comment: string;
  createdAt: any;
}

export const ProductReviews: React.FC<{ productId: string }> = ({ productId }) => {
  const { user, isAdmin } = useAuth();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reviewError, setReviewError] = useState<string | null>(null);

  useEffect(() => {
    const fetchReviews = async () => {
      const { data, error } = await supabase
        .from('reviews')
        .select('*')
        .eq('product_id', productId)
        .order('created_at', { ascending: false });
      
      if (data) {
        setReviews(data.map(r => ({
          ...r,
          productId: r.product_id,
          userId: r.user_id,
          userName: r.user_name,
          createdAt: r.created_at
        })) as unknown as Review[]);
      }
      setLoading(false);
    };

    fetchReviews();

    const channel = supabase
      .channel(`product_reviews_${productId}`)
      .on('postgres_changes', { 
        event: '*', 
        schema: 'public', 
        table: 'reviews',
        filter: `product_id=eq.${productId}`
      }, () => {
        fetchReviews();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [productId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !comment.trim() || isSubmitting) return;

    setIsSubmitting(true);
    setReviewError(null);
    try {
      const { error } = await supabase.from('reviews').insert({
        product_id: productId,
        user_id: user.uid,
        user_name: user.displayName || user.email?.split('@')[0] || 'Покупець',
        rating,
        comment: comment.trim()
      });
      if (error) throw error;
      setComment('');
      setRating(5);
    } catch (error) {
      console.error('Error adding review:', error);
      setReviewError('Не вдалося зберегти відгук. Спробуйте ще раз.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (reviewId: string) => {
    if (!isAdmin) return;
    try {
      const { error } = await supabase.from('reviews').delete().eq('id', reviewId);
      if (error) throw error;
    } catch (error) {
      console.error('Error deleting review:', error);
    }
  };

  const averageRating = reviews.length > 0 
    ? (reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length).toFixed(1)
    : 0;

  return (
    <div className="mt-10 sm:mt-16">
      <div className="flex flex-col md:flex-row items-baseline justify-between mb-6 sm:mb-8 gap-4">
        <div>
          <div className="flex items-center space-x-2 text-blue-600 dark:text-blue-400 mb-1.5">
            <MessageSquare size={17} />
            <span className="text-xs font-bold uppercase tracking-wider">Відгуки покупців</span>
          </div>
          <h2 className="text-xl sm:text-3xl font-display font-extrabold text-slate-900 dark:text-white tracking-tight">
            Відгуки та оцінки
          </h2>
        </div>
        {reviews.length > 0 && (
          <div className="flex items-center gap-3 bg-white dark:bg-[#181b22] px-4 py-2.5 rounded-2xl border border-slate-200/80 dark:border-zinc-800">
            <div className="text-2xl font-display font-extrabold text-slate-900 dark:text-white tabular-nums">{averageRating}</div>
            <div className="flex text-amber-400">
              {[1, 2, 3, 4, 5].map((star) => (
                <Star 
                  key={star} 
                  size={17} 
                  fill={star <= Math.round(Number(averageRating)) ? "currentColor" : "none"} 
                />
              ))}
            </div>
            <div className="text-xs font-semibold text-slate-500 dark:text-zinc-400">
              {reviews.length} відгуків
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 sm:gap-8">
        {/* Review Form */}
        <div className="lg:col-span-1">
          {user ? (
            <div className="bg-white dark:bg-[#181b22] p-5 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 lg:sticky lg:top-24">
              <h3 className="text-base sm:text-lg font-display font-bold text-slate-900 dark:text-white mb-4">Залишити відгук</h3>
              <form onSubmit={handleSubmit} className="space-y-4">
                {reviewError && (
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-600 dark:text-rose-300 font-medium">
                    {reviewError}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider mb-2">Ваша оцінка</label>
                  <div className="flex gap-1.5">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setRating(star)}
                        className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-all cursor-pointer ${rating >= star ? 'text-amber-400 bg-amber-50 dark:bg-amber-900/20' : 'text-slate-300 dark:text-zinc-600 bg-slate-50 dark:bg-zinc-800'}`}
                      >
                        <Star size={20} fill={rating >= star ? "currentColor" : "none"} />
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider mb-2">Ваш коментар</label>
                  <textarea
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder="Поділіться враженнями від товару..."
                    className="w-full bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700 rounded-xl p-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 dark:text-white transition-all min-h-[96px] resize-none"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSubmitting || !comment.trim()}
                  className="w-full min-h-[44px] bg-blue-600 text-white py-3 rounded-xl font-bold hover:bg-blue-700 transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50 text-sm cursor-pointer"
                >
                  {isSubmitting ? <Loader2 size={18} className="animate-spin" /> : <Send size={17} />}
                  <span>Надіслати відгук</span>
                </button>
              </form>
            </div>
          ) : (
            <div className="bg-white dark:bg-[#181b22] p-5 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 text-center">
              <div className="w-12 h-12 bg-slate-100 dark:bg-zinc-800 rounded-xl flex items-center justify-center mx-auto mb-3">
                <User size={22} className="text-slate-400" />
              </div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">Увійдіть, щоб залишити відгук</h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mb-4">Тільки авторизовані користувачі можуть ділитися враженнями.</p>
              <Link to="/auth" className="inline-flex items-center justify-center min-h-[44px] bg-slate-100 dark:bg-zinc-800 px-5 py-2.5 rounded-xl text-sm font-bold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors">
                Увійти в акаунт
              </Link>
            </div>
          )}
        </div>

        {/* Reviews List */}
        <div className="lg:col-span-2 space-y-3 sm:space-y-4">
          {loading ? (
            <div className="space-y-3">
              {[1, 2].map(i => (
                <div key={i} className="h-32 bg-slate-200/70 dark:bg-zinc-800 rounded-2xl animate-pulse" />
              ))}
            </div>
          ) : reviews.length === 0 ? (
            <div className="text-center py-10 sm:py-16 bg-white dark:bg-[#181b22] rounded-2xl border border-slate-200/80 dark:border-zinc-800">
              <MessageSquare size={36} className="mx-auto text-slate-300 dark:text-zinc-700 mb-2.5" />
              <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">Ще немає жодного відгуку</h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">Будьте першим, хто поділиться враженнями про цей товар.</p>
            </div>
          ) : (
            <AnimatePresence mode="popLayout">
              {reviews.map((review) => (
                <motion.div
                  key={review.id}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  className="bg-white dark:bg-[#181b22] p-4 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-zinc-800 group"
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-xl flex items-center justify-center font-bold text-sm">
                        {(review.userName?.[0] || 'К').toUpperCase()}
                      </div>
                      <div>
                        <div className="font-bold text-sm text-slate-900 dark:text-white">{review.userName || 'Покупець'}</div>
                        <div className="text-[11px] font-medium text-slate-400 dark:text-zinc-500">
                          {typeof review.createdAt?.toDate === 'function'
                            ? review.createdAt.toDate().toLocaleDateString('uk-UA')
                            : review.createdAt
                            ? new Date(review.createdAt).toLocaleDateString('uk-UA')
                            : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex text-amber-400">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <Star 
                            key={star} 
                            size={14} 
                            fill={star <= review.rating ? "currentColor" : "none"} 
                          />
                        ))}
                      </div>
                      {isAdmin && (
                        <button 
                          onClick={() => handleDelete(review.id)}
                          aria-label="Видалити відгук"
                          className="p-2 text-slate-400 hover:text-rose-500 transition-colors md:opacity-0 md:group-hover:opacity-100 cursor-pointer"
                        >
                          <Trash2 size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-slate-600 dark:text-zinc-300 leading-relaxed text-sm sm:text-base">
                    {review.comment}
                  </p>
                </motion.div>
              ))}
            </AnimatePresence>
          )}
        </div>
      </div>
    </div>
  );
};
