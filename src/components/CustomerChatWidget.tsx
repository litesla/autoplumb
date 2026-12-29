import React, { useState, useEffect, useRef } from 'react';
import { db } from '../lib/firebase';
import { collection, doc, setDoc, addDoc, onSnapshot, query, orderBy, serverTimestamp } from 'firebase/firestore';
import { MessageSquare, X, Send, MessageCircle } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { BrandLogo } from './BrandLogo';
import { useLocation } from 'react-router-dom';

interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderType: 'customer' | 'admin';
  text: string;
  createdAt: any;
}

export const CustomerChatWidget: React.FC = () => {
  const location = useLocation();
  const isProductPage = location.pathname.startsWith('/product/');
  const hideFloatingToggle =
    location.pathname.startsWith('/checkout') ||
    location.pathname.startsWith('/auth');
  const [isOpen, setIsOpen] = useState(false);
  const [chatId, setChatId] = useState<string>('');
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [isRegistered, setIsRegistered] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const widgetRef = useRef<HTMLDivElement>(null);

  // Close when clicking outside of the active chat window
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (isOpen && widgetRef.current && !widgetRef.current.contains(event.target as Node)) {
        // Prevent closing if we are clicking on the toggle button
        const toggleBtn = document.getElementById('chat-toggle-btn');
        if (toggleBtn && toggleBtn.contains(event.target as Node)) {
          return;
        }
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // Initialize or restore session
  useEffect(() => {
    let storedChatId: string | null = null;
    let storedName = '';
    let storedPhone = '';
    try {
      storedChatId = window.localStorage.getItem('support_chat_id');
      storedName = window.localStorage.getItem('support_chat_name') || '';
      storedPhone = window.localStorage.getItem('support_chat_phone') || '';
    } catch {}

    if (!storedChatId) {
      const randId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
          : Math.random().toString(36).substring(2, 12) + Date.now().toString(36);
      storedChatId = 'chat_' + randId;
      try {
        window.localStorage.setItem('support_chat_id', storedChatId);
      } catch {}
    }

    setChatId(storedChatId);
    if (storedName) {
      setCustomerName(storedName);
      setCustomerPhone(storedPhone);
      setIsRegistered(true);
    }

    // Listen to global open chat event from header
    const handleOpenChat = () => {
      setIsOpen(true);
      setUnreadCount(0);
    };

    window.addEventListener('open-customer-chat', handleOpenChat);
    return () => {
      window.removeEventListener('open-customer-chat', handleOpenChat);
    };
  }, []);

  // Subscribe to real-time messages only when chat is registered AND opened (prevents idle quota consumption)
  useEffect(() => {
    if (!chatId || !isRegistered || !isOpen) return;

    const messagesCol = collection(db, 'chats', chatId, 'messages');
    const q = query(messagesCol, orderBy('createdAt', 'asc'));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      setChatNotice(null);
      const msgs: ChatMessage[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        msgs.push({
          id: docSnap.id,
          senderId: data.senderId,
          senderName: data.senderName,
          senderType: data.senderType,
          text: data.text,
          createdAt: data.createdAt,
        });
      });
      setMessages(msgs);

      if (!isOpen && msgs.length > 0) {
        const lastMsg = msgs[msgs.length - 1];
        if (lastMsg.senderType === 'admin') {
          setUnreadCount((prev) => prev + 1);
        }
      }
    }, (error) => {
      const msg = String(error?.code || error?.message || '').toLowerCase();
      if (msg.includes('resource-exhausted') || msg.includes('quota')) {
        console.warn('Firestore chat snapshot paused (quota limit):', error?.message);
        setChatNotice('Чат тимчасово недоступний (ліміт Firestore). Зателефонуйте нам: +380 68 918 0637');
        window.dispatchEvent(new CustomEvent('firestore-quota-exceeded'));
      } else {
        console.warn('Chat subscription unavailable:', error?.message);
        setChatNotice('Не вдалося підключитися до чату. Зателефонуйте: +380 68 918 0637');
      }
    });

    return () => unsubscribe();
  }, [chatId, isRegistered, isOpen]);

  // Scroll to bottom on updates
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerName.trim()) return;

    localStorage.setItem('support_chat_name', customerName);
    localStorage.setItem('support_chat_phone', customerPhone);
    setIsRegistered(true);

    try {
      const chatDocRef = doc(db, 'chats', chatId);
      await setDoc(chatDocRef, {
        customerName,
        customerPhone,
        lastMessage: 'Чат розпочато',
        lastMessageAt: serverTimestamp(),
        status: 'active',
        unreadCount: 0,
      }, { merge: true });
    } catch (err: any) {
      console.warn('Chat init note:', err?.message);
      setChatNotice('Чат тимчасово недоступний. Зателефонуйте нам: +380 68 918 0637');
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;

    const messageToSend = inputText.trim();
    setInputText('');

    try {
      const messagesCol = collection(db, 'chats', chatId, 'messages');
      await addDoc(messagesCol, {
        senderId: chatId,
        senderName: customerName,
        senderType: 'customer',
        text: messageToSend,
        createdAt: serverTimestamp(),
      });

      const chatDocRef = doc(db, 'chats', chatId);
      await setDoc(chatDocRef, {
        customerName,
        customerPhone,
        lastMessage: messageToSend,
        lastMessageAt: serverTimestamp(),
        status: 'active',
        unreadCount: 1,
      }, { merge: true });
    } catch (err: any) {
      console.warn('Chat message send failed:', err?.message);
      setChatNotice('Не вдалося надіслати повідомлення. Зателефонуйте: +380 68 918 0637');
    }
  };

  return (
    <div className="font-sans">
      <AnimatePresence>
        {/* Floating Toggle Button — stays clear of 56px BottomNav and ProductPage sticky buy bar */}
        {!isOpen && !hideFloatingToggle && (
          <motion.div
            className={`fixed right-3.5 md:bottom-6 md:right-6 z-50 ${
              isProductPage ? 'bottom-[78px] sm:bottom-6' : 'bottom-[70px]'
            }`}
            initial={{ scale: 0, opacity: 0, y: 16 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0, opacity: 0, y: 16 }}
            transition={{ type: 'spring', stiffness: 280, damping: 24 }}
          >
            <button
              id="chat-toggle-btn"
              type="button"
              onClick={() => {
                setIsOpen(true);
                setUnreadCount(0);
              }}
              aria-label="Чат підтримки"
              className="w-12 h-12 md:w-13 md:h-13 flex items-center justify-center bg-slate-900 dark:bg-blue-600 text-white rounded-2xl shadow-lg hover:bg-blue-600 dark:hover:bg-blue-500 transition-colors active:scale-95 relative group border border-white/15 cursor-pointer"
            >
              <MessageCircle size={22} strokeWidth={2} />
              {unreadCount > 0 && (
                <span className="absolute -top-1.5 -right-1.5 bg-rose-500 text-white text-[10px] font-bold min-w-[20px] h-[20px] px-1 rounded-full flex items-center justify-center border-2 border-white dark:border-[#111318] tabular-nums">
                  {unreadCount}
                </span>
              )}
              <span className="hidden md:block absolute right-full mr-3 bg-slate-900 text-white text-xs py-1.5 px-3 rounded-xl opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap shadow-md pointer-events-none font-medium">
                Напишіть нам
              </span>
            </button>
          </motion.div>
        )}

        {/* Support Chat Window & Backdrop */}
        {isOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsOpen(false)}
              className="fixed inset-0 bg-black/50 backdrop-blur-xs z-[110] sm:hidden"
            />

            <motion.div
              id="support-chat-window"
              ref={widgetRef}
              initial={{ opacity: 0, scale: 0.92, y: 30 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.92, y: 30 }}
              transition={{ type: 'spring', damping: 24, stiffness: 250 }}
              className="fixed inset-x-3 bottom-[72px] sm:inset-auto sm:bottom-6 sm:right-6 sm:w-96 h-[min(480px,72vh)] bg-white dark:bg-[#181b22] rounded-2xl shadow-2xl border border-slate-200/80 dark:border-zinc-800 flex flex-col overflow-hidden z-[120] origin-bottom-right"
            >
              {/* Header */}
              <div className="bg-slate-900 dark:bg-[#1f232c] px-4 py-3.5 text-white flex items-center justify-between border-b border-zinc-800">
                <div className="flex items-center gap-2.5">
                  <BrandLogo variant="icon" surface="dark" imgClassName="h-8 w-8" />
                  <div>
                    <h4 className="font-display font-bold text-sm tracking-tight">Autoplamb Підтримка</h4>
                    <p className="text-[11px] text-zinc-400">Менеджери на зв'язку</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="w-9 h-9 bg-white/10 hover:bg-white/20 text-white rounded-xl transition-colors cursor-pointer flex items-center justify-center active:scale-95"
                  aria-label="Закрити чат"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Body Content */}
              <div className="flex-1 overflow-y-auto p-4 bg-[#f5f6f8] dark:bg-[#111318]">
                {chatNotice && (
                  <div className="mb-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-800 dark:text-amber-200">
                    {chatNotice}
                  </div>
                )}
                {!isRegistered ? (
                  /* Registration Form */
                  <form onSubmit={handleRegister} className="h-full flex flex-col justify-center space-y-4 px-2">
                    <div className="text-center space-y-2 mb-2">
                      <div className="mx-auto w-12 h-12 bg-blue-100 dark:bg-blue-900/30 rounded-full flex items-center justify-center text-blue-600">
                        <MessageSquare size={24} />
                      </div>
                      <h5 className="font-black text-gray-900 dark:text-white text-base">Зв'яжіться з нами!</h5>
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Введіть Ваше ім'я та телефон, щоб розпочати живе листування
                      </p>
                    </div>
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-black text-gray-500 uppercase tracking-wider mb-1">
                          Ваше ім'я <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="text"
                          required
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="Олександр"
                          className="w-full px-4 py-3 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-medium transition-all text-gray-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-black text-gray-500 uppercase tracking-wider mb-1">
                          Номер телефону
                        </label>
                        <input
                          type="tel"
                          value={customerPhone}
                          onChange={(e) => setCustomerPhone(e.target.value)}
                          placeholder="+380"
                          className="w-full px-4 py-3 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-medium transition-all text-gray-900 dark:text-white"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold transition-all shadow-md shadow-blue-600/10 active:scale-95 text-sm"
                    >
                      Почати чат
                    </button>
                  </form>
                ) : (
                  /* Conversation Messages list */
                  <div className="space-y-3.5">
                    {messages.length === 0 && (
                      <div className="text-center py-8 text-xs text-gray-400 dark:text-gray-500 leading-relaxed font-medium">
                        Напишіть своє перше повідомлення тут. Наші менеджери дадуть відповідь якомога швидше!
                      </div>
                    )}
                    {messages.map((msg) => {
                      const isAdmin = msg.senderType === 'admin';
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isAdmin ? 'items-start' : 'items-end'}`}
                        >
                          <span className="text-[10px] text-gray-400 dark:text-gray-500 font-bold mb-1 px-1">
                            {isAdmin ? 'Менеджер' : msg.senderName}
                          </span>
                          <div
                            className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm font-medium shadow-sm transition-all break-words ${
                              isAdmin
                                ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white rounded-tl-none border border-gray-100 dark:border-gray-850'
                                : 'bg-blue-600 text-white rounded-tr-none'
                            }`}
                          >
                            {msg.text}
                          </div>
                        </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              {/* Message Input Box */}
              {isRegistered && (
                <form
                  onSubmit={handleSendMessage}
                  className="p-3 border-t border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-[#181b22] flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    placeholder="Введіть повідомлення..."
                    className="flex-1 min-h-[42px] px-3.5 py-2 bg-slate-100 dark:bg-[#111318] rounded-xl focus:outline-none text-sm text-slate-900 dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={!inputText.trim()}
                    aria-label="Надіслати"
                    className="w-10 h-10 bg-slate-900 dark:bg-blue-600 text-white rounded-xl disabled:opacity-40 hover:bg-blue-600 active:scale-95 transition-all flex items-center justify-center cursor-pointer shrink-0"
                  >
                    <Send size={16} />
                  </button>
                </form>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
};
