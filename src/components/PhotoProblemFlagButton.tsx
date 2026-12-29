import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Flag, Check, Loader2, X } from 'lucide-react';
import {
  PHOTO_PROBLEM_OPTIONS,
  PhotoProblemReason,
  getPhotoProblemOption,
  getProductPhotoProblemFlag,
  saveProductPhotoProblemFlag,
} from '../services/photoProblemFlagService';

interface PhotoProblemFlagButtonProps {
  product: {
    id: string | number;
    name?: string;
    brand?: string;
    category?: string;
    type?: string;
    specs?: unknown;
  };
  onFlagSaved: (productId: string, nextSpecs: string) => void;
  onError?: (message: string) => void;
  compact?: boolean;
  className?: string;
}

export const PhotoProblemFlagButton: React.FC<PhotoProblemFlagButtonProps> = ({
  product,
  onFlagSaved,
  onError,
  compact = false,
  className = '',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; openUp: boolean }>({
    top: 0,
    left: 0,
    openUp: false,
  });

  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const currentFlag = getProductPhotoProblemFlag(product.specs);
  const activeOption = getPhotoProblemOption(currentFlag?.reason);

  const updateMenuPosition = () => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 236;
    const estimatedHeight = currentFlag ? 248 : 206;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estimatedHeight && rect.top > estimatedHeight;
    let left = rect.left;
    if (left + menuWidth > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - menuWidth - 12);
    }
    const top = openUp ? Math.max(12, rect.top - 6) : rect.bottom + 6;
    setMenuPos({ top, left, openUp });
  };

  useLayoutEffect(() => {
    if (!isOpen) return;
    updateMenuPosition();
  }, [isOpen, currentFlag?.reason]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        buttonRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setIsOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleScrollOrResize = () => {
      updateMenuPosition();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [isOpen]);

  const handleSelectReason = async (reason: PhotoProblemReason | null) => {
    if (isSaving) return;
    setLocalError(null);
    setIsSaving(true);
    try {
      const { specs } = await saveProductPhotoProblemFlag(product, reason);
      onFlagSaved(String(product.id), specs);
      setIsOpen(false);
    } catch (err: any) {
      const msg = err?.message || 'Не вдалося зберегти позначку проблеми.';
      setLocalError(msg);
      if (onError) onError(msg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={isSaving}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setLocalError(null);
          setIsOpen((prev) => !prev);
        }}
        title={
          activeOption
            ? `Позначена проблема: ${activeOption.label}. Натисніть, щоб змінити або зняти`
            : 'Позначити проблему з фото'
        }
        className={`inline-flex items-center gap-1 rounded-lg border font-bold transition-all cursor-pointer disabled:opacity-60 shrink-0 ${
          compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
        } ${
          activeOption
            ? activeOption.badgeClass
            : 'bg-white hover:bg-rose-50 text-gray-600 hover:text-rose-700 border-gray-200 hover:border-rose-300 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700 dark:hover:border-rose-600 dark:hover:text-rose-300'
        } ${className}`}
      >
        {isSaving ? (
          <Loader2 size={compact ? 11 : 12} className="animate-spin shrink-0" />
        ) : (
          <Flag
            size={compact ? 11 : 12}
            className={`shrink-0 ${activeOption ? 'fill-current' : ''}`}
          />
        )}
        <span className="whitespace-nowrap">
          {activeOption ? activeOption.label : 'Позначити проблему'}
        </span>
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              transform: menuPos.openUp ? 'translateY(-100%)' : undefined,
              zIndex: 9999,
            }}
            className="w-[236px] rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-2xl p-1.5 space-y-0.5"
          >
            <div className="flex items-center justify-between px-2 py-1 border-b border-gray-100 dark:border-gray-800 mb-1">
              <span className="text-[10px] font-black uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Причина проблеми
              </span>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-0.5 cursor-pointer"
                aria-label="Закрити"
              >
                <X size={12} />
              </button>
            </div>

            {PHOTO_PROBLEM_OPTIONS.map((opt) => {
              const isSelected = currentFlag?.reason === opt.reason;
              return (
                <button
                  key={opt.reason}
                  type="button"
                  disabled={isSaving}
                  onClick={() => handleSelectReason(opt.reason)}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                    isSelected
                      ? 'bg-gray-100 dark:bg-gray-800 text-gray-950 dark:text-white'
                      : `text-gray-700 dark:text-gray-200 ${opt.menuHoverClass}`
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${opt.dotClass}`} />
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {isSelected && <Check size={13} className="text-emerald-600 shrink-0" />}
                </button>
              );
            })}

            {currentFlag && (
              <div className="pt-1 mt-1 border-t border-gray-100 dark:border-gray-800">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => handleSelectReason(null)}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[11px] font-bold text-gray-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <X size={12} />
                  <span>Зняти позначку</span>
                </button>
              </div>
            )}

            {localError && (
              <div className="px-2 py-1.5 mt-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 text-[10px] font-semibold text-rose-700 dark:text-rose-300 leading-snug">
                {localError}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
};
