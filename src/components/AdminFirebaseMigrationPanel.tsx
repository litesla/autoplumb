import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FileJson,
  Loader2,
  ShieldCheck,
  Upload,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  LogIn,
  ArrowRightLeft,
} from 'lucide-react';
import { auth, firebaseConfig, signInWithGoogle } from '../lib/firebase';
import {
  ADMIN_EMAILS,
  formatAdminEmailsLabel,
  generateFirestoreRulesForAdmins,
  getRecommendedAuthorizedDomains,
  isAdminEmail,
  isValidEmailAddress,
} from '../config/adminConfig';
import {
  BACKUP_COLLECTION_META,
  BackupCollectionKey,
  BackupProgressState,
  BackupSummaryCounts,
  downloadLegacyCacheAsJson,
  exportFullFirestoreBackup,
  importFirestoreBackup,
  inspectLegacyBrowserCache,
  LegacyCacheInspection,
  migrateDirectlyFromLegacyCloudDb,
  migrateLegacyCacheProductsToActiveDb,
  parseBackupFile,
  ParsedBackupPreview,
  triggerBackupJsonDownload,
} from '../services/firebaseMigrationService';

interface AdminFirebaseMigrationPanelProps {
  products: Array<Record<string, any>>;
  onImportCompleted: () => Promise<void> | void;
}

const CHECKLIST_STORAGE_KEY = 'autoplumb_firebase_migration_checklist_v1';

function loadChecklistState(): Record<number, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

export const AdminFirebaseMigrationPanel: React.FC<AdminFirebaseMigrationPanelProps> = ({
  products,
  onImportCompleted,
}) => {
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showRulesPreview, setShowRulesPreview] = useState(false);
  const [checkedSteps, setCheckedSteps] = useState<Record<number, boolean>>(() => loadChecklistState());

  // Export state
  const [usePreloadedProducts, setUsePreloadedProducts] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<BackupProgressState | null>(null);
  const [exportResult, setExportResult] = useState<{
    fileName: string;
    counts: BackupSummaryCounts;
    warnings: string[];
  } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Import state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [backupPreview, setBackupPreview] = useState<ParsedBackupPreview | null>(null);
  const [selectedCollections, setSelectedCollections] = useState<Record<BackupCollectionKey, boolean>>({
    products: true,
    product_internal: true,
    orders: true,
    reviews: true,
    blog: true,
    user_profiles: true,
    settings: true,
    content: true,
    chats: true,
  });
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<BackupProgressState | null>(null);
  const [importResult, setImportResult] = useState<{
    totalImported: number;
    importedByCollection: Record<string, number>;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // One-click legacy transfer state (Browser IndexedDB cache OR direct old cloud DB)
  const [legacyCache, setLegacyCache] = useState<LegacyCacheInspection | null>(null);
  const [isTransferringLegacy, setIsTransferringLegacy] = useState(false);
  const [legacyProgress, setLegacyProgress] = useState<BackupProgressState | null>(null);
  const [legacySuccessMsg, setLegacySuccessMsg] = useState<string | null>(null);
  const [legacyError, setLegacyError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    inspectLegacyBrowserCache().then((res) => {
      if (active) setLegacyCache(res);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleTransferFromBrowserCache = async () => {
    if (!legacyCache?.found || legacyCache.items.length === 0) return;
    setLegacyError(null);
    setLegacySuccessMsg(null);
    setIsTransferringLegacy(true);
    setLegacyProgress(null);
    try {
      const { totalImported } = await migrateLegacyCacheProductsToActiveDb(
        legacyCache.items,
        (p) => setLegacyProgress(p)
      );
      setLegacySuccessMsg(
        `Успішно перенесено ${totalImported.toLocaleString('uk-UA')} товарів у нову базу ${firebaseConfig.projectId}!`
      );
      await onImportCompleted();
    } catch (err: any) {
      setLegacyError(err?.message || 'Не вдалося перенести товари з кешу браузера.');
    } finally {
      setIsTransferringLegacy(false);
    }
  };

  const handleTransferFromOldCloudDb = async () => {
    setLegacyError(null);
    setLegacySuccessMsg(null);
    setIsTransferringLegacy(true);
    setLegacyProgress(null);
    try {
      const { totalImported } = await migrateDirectlyFromLegacyCloudDb((p) => setLegacyProgress(p));
      setLegacySuccessMsg(
        `Успішно скопійовано ${totalImported.toLocaleString('uk-UA')} документів зі старої хмарної бази у ${firebaseConfig.projectId}!`
      );
      await onImportCompleted();
    } catch (err: any) {
      setLegacyError(err?.message || 'Не вдалося скопіювати дані зі старої бази.');
    } finally {
      setIsTransferringLegacy(false);
    }
  };

  const currentGoogleUser = auth.currentUser;
  const hasAdminGoogleAuth = Boolean(
    currentGoogleUser?.email &&
      currentGoogleUser.emailVerified &&
      isAdminEmail(currentGoogleUser.email)
  );

  const authorizedDomains = useMemo(() => getRecommendedAuthorizedDomains(), []);
  const trimmedNewEmail = newAdminEmail.trim().toLowerCase();
  const isNewEmailValid = !trimmedNewEmail || isValidEmailAddress(trimmedNewEmail);

  const generatedRules = useMemo(
    () => generateFirestoreRulesForAdmins(isNewEmailValid ? trimmedNewEmail : ''),
    [trimmedNewEmail, isNewEmailValid]
  );

  const toggleStep = (stepNumber: number) => {
    setCheckedSteps((prev) => {
      const next = { ...prev, [stepNumber]: !prev[stepNumber] };
      try {
        window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota issues
      }
      return next;
    });
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      // Fallback copy via temporary textarea
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        setCopiedKey(key);
        setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
      } finally {
        document.body.removeChild(ta);
      }
    }
  };

  const handleGoogleConnect = async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      await signInWithGoogle();
    } catch (err: any) {
      setAuthError(err?.message || 'Не вдалося виконати вхід через Google.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleExportBackup = async () => {
    setExportError(null);
    setExportResult(null);
    setIsExporting(true);
    setExportProgress(null);

    try {
      const { payload, counts, warnings } = await exportFullFirestoreBackup({
        preloadedProducts: products,
        usePreloadedProducts: usePreloadedProducts && products.length > 0,
        onProgress: (p) => setExportProgress(p),
      });
      const fileName = triggerBackupJsonDownload(payload);
      setExportResult({ fileName, counts, warnings });
    } catch (err: any) {
      setExportError(err?.message || 'Не вдалося сформувати резервну копію бази.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSelectBackupFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setImportError(null);
    setImportResult(null);
    setBackupPreview(null);

    try {
      const parsed = await parseBackupFile(file);
      setBackupPreview(parsed);
      setSelectedCollections({
        products: parsed.counts.products > 0,
        product_internal: parsed.counts.product_internal > 0,
        orders: parsed.counts.orders > 0,
        reviews: parsed.counts.reviews > 0,
        blog: parsed.counts.blog > 0,
        user_profiles: parsed.counts.user_profiles > 0,
        settings: parsed.counts.settings > 0,
        content: parsed.counts.content > 0,
        chats: parsed.counts.chats > 0,
      });
    } catch (err: any) {
      setImportError(err?.message || 'Не вдалося прочитати файл бекапу.');
    }
  };

  const handleRunImport = async () => {
    if (!backupPreview) return;
    setImportError(null);
    setImportResult(null);
    setIsImporting(true);
    setImportProgress(null);

    const chosen = (Object.keys(selectedCollections) as BackupCollectionKey[]).filter(
      (k) => selectedCollections[k]
    );

    try {
      const result = await importFirestoreBackup({
        payload: backupPreview.payload,
        selectedCollections: chosen,
        onProgress: (p) => setImportProgress(p),
      });
      setImportResult(result);
      await onImportCompleted();
    } catch (err: any) {
      setImportError(
        err?.message || 'Помилка запису в нову базу. Перевірте, що правила безпеки опубліковані та виконано вхід через Google.'
      );
    } finally {
      setIsImporting(false);
    }
  };

  const activeSelectedCount = useMemo(() => {
    if (!backupPreview) return 0;
    return BACKUP_COLLECTION_META.reduce((sum, meta) => {
      if (!selectedCollections[meta.key]) return sum;
      if (meta.key === 'chats') {
        return sum + backupPreview.counts.chats + backupPreview.counts.chatMessages;
      }
      return sum + backupPreview.counts[meta.key];
    }, 0);
  }, [backupPreview, selectedCollections]);

  const completedStepsCount = [1, 2, 3, 4, 5].filter((n) => checkedSteps[n]).length;

  return (
    <section className="mt-8 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden">
      {/* Header Bar */}
      <div className="px-6 py-5 border-b border-gray-200 dark:border-gray-700 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2.5">
            <Database size={19} className="text-blue-600 dark:text-blue-400 shrink-0" />
            <span>Перенесення бази Firebase на іншу пошту та резервне копіювання</span>
          </h3>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            Проєкт <span className="font-mono text-gray-900 dark:text-gray-200">{firebaseConfig.projectId}</span>
            <span aria-hidden="true" className="mx-2">·</span>
            База <span className="font-mono text-gray-900 dark:text-gray-200">{firebaseConfig.firestoreDatabaseId || '(default)'}</span>
            <span aria-hidden="true" className="mx-2">·</span>
            Кроків виконано <span className="font-mono tabular-nums text-gray-900 dark:text-gray-200">{completedStepsCount}/5</span>
          </p>
        </div>

        {!hasAdminGoogleAuth ? (
          <button
            type="button"
            onClick={handleGoogleConnect}
            disabled={authLoading}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {authLoading ? <Loader2 size={16} className="animate-spin" /> : <LogIn size={16} />}
            <span>Увійти Google-адміном</span>
          </button>
        ) : (
          <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-400 shrink-0">
            <ShieldCheck size={16} />
            <span>Підтверджено: {currentGoogleUser?.email}</span>
          </div>
        )}
      </div>

      {authError && (
        <div className="mx-6 mt-5 px-4 py-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-sm text-red-700 dark:text-red-300 flex items-start gap-2.5">
          <AlertCircle size={16} className="shrink-0 mt-0.5" />
          <span>{authError}</span>
        </div>
      )}

      {/* One-Click Direct Transfer Bar (Legacy IndexedDB Cache + Direct Old Cloud Copy) */}
      <div className="px-6 py-5 bg-blue-50/70 dark:bg-blue-950/30 border-b border-gray-200 dark:border-gray-700 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <ArrowRightLeft size={16} className="text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Швидкий перенос товарів зі старої бази у «{firebaseConfig.projectId}»</span>
            </h4>
            {legacyCache?.found ? (
              <p className="text-xs text-gray-700 dark:text-gray-300">
                У кеші вашого браузера знайдено{' '}
                <strong className="font-mono tabular-nums text-gray-900 dark:text-white">
                  {legacyCache.count.toLocaleString('uk-UA')} товарів
                </strong>{' '}
                зі старої бази — їх можна перенести прямо зараз в 1 клік (навіть якщо на старій базі вичерпано денний ліміт).
              </p>
            ) : (
              <p className="text-xs text-gray-600 dark:text-gray-400">
                Можна скопіювати товари напряму зі старої хмарної бази (працює одразу після оновлення її денної квоти о 10:00 за Києвом) або завантажити через JSON/Excel.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {legacyCache?.found && (
              <>
                <button
                  type="button"
                  onClick={handleTransferFromBrowserCache}
                  disabled={isTransferringLegacy || isImporting || isExporting}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {isTransferringLegacy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                  <span>
                    Перенести {legacyCache.count.toLocaleString('uk-UA')} товарів зараз
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadLegacyCacheAsJson(legacyCache.items)}
                  disabled={isTransferringLegacy}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-800 dark:text-gray-200 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  <Download size={14} />
                  <span>Зберегти JSON</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleTransferFromOldCloudDb}
              disabled={isTransferringLegacy || isImporting || isExporting}
              className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                legacyCache?.found
                  ? 'border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-800 dark:text-gray-200'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
              }`}
            >
              {isTransferringLegacy ? <Loader2 size={15} className="animate-spin" /> : <ArrowRightLeft size={15} />}
              <span>Скопіювати зі старої хмарної бази</span>
            </button>
          </div>
        </div>

        {isTransferringLegacy && legacyProgress && (
          <div className="pt-2">
            <div className="flex items-center justify-between text-xs text-gray-700 dark:text-gray-300">
              <span>
                {legacyProgress.phase === 'reading' ? 'Читання' : 'Запис'}: {legacyProgress.collectionLabel}
              </span>
              <span className="font-mono tabular-nums">
                {legacyProgress.overallDone.toLocaleString('uk-UA')} / {legacyProgress.overallTotal.toLocaleString('uk-UA')}
              </span>
            </div>
            <div className="mt-1.5 h-2 w-full rounded-full bg-white/80 dark:bg-gray-800 overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-200"
                style={{
                  width: `${Math.max(
                    4,
                    Math.round((legacyProgress.overallDone / Math.max(1, legacyProgress.overallTotal)) * 100)
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {legacyError && (
          <div className="px-3.5 py-2.5 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
            <AlertCircle size={15} className="shrink-0 mt-0.5" />
            <span>{legacyError}</span>
          </div>
        )}

        {legacySuccessMsg && (
          <div className="px-3.5 py-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 flex items-start gap-2">
            <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
            <span className="font-semibold">{legacySuccessMsg}</span>
          </div>
        )}
      </div>

      {/* Main Two-Column Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-gray-200 dark:divide-gray-700">
        {/* Left Column: Export & Import Backup */}
        <div className="xl:col-span-6 p-6 space-y-8">
          {/* Export Block */}
          <div>
            <div className="flex items-baseline justify-between gap-4">
              <h4 className="text-base font-bold text-gray-900 dark:text-white">
                01. Експорт поточної бази в JSON
              </h4>
              <span className="text-xs font-mono tabular-nums text-gray-500 dark:text-gray-400">
                {products.length.toLocaleString('uk-UA')} товарів у кеші
              </span>
            </div>
            <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
              Зберігає одним файлом усі товари, закупівельні ціни, місця на складі, замовлення, відгуки, блог, чати та налаштування.
            </p>

            <label className="mt-4 flex items-start gap-2.5 text-sm text-gray-700 dark:text-gray-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={usePreloadedProducts}
                onChange={(e) => setUsePreloadedProducts(e.target.checked)}
                disabled={isExporting || products.length === 0}
                className="mt-0.5 rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <span>
                Використати вже завантажений каталог товарів (економить квоту читання старої бази)
              </span>
            </label>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleExportBackup}
                disabled={isExporting || isImporting}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                {isExporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                <span>{isExporting ? 'Експортуємо базу...' : 'Експортувати повну базу (JSON)'}</span>
              </button>
              {!hasAdminGoogleAuth && (
                <span className="text-xs text-amber-700 dark:text-amber-400">
                  Потрібен вхід через Google ({formatAdminEmailsLabel()})
                </span>
              )}
            </div>

            {isExporting && exportProgress && (
              <div className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-700">
                <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-300">
                  <span>Читання: {exportProgress.collectionLabel}</span>
                  <span className="font-mono tabular-nums">
                    {exportProgress.overallDone}/{exportProgress.overallTotal} колекцій
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-200"
                    style={{
                      width: `${Math.max(
                        8,
                        Math.round((exportProgress.overallDone / Math.max(1, exportProgress.overallTotal)) * 100)
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {exportError && (
              <div className="mt-4 px-3.5 py-2.5 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span>{exportError}</span>
              </div>
            )}

            {exportResult && (
              <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700 space-y-2.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 size={16} className="shrink-0" />
                  <span>
                    Бекап збережено: <span className="font-mono text-xs">{exportResult.fileName}</span>
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-xs text-gray-600 dark:text-gray-300">
                  <div>Товари: <span className="font-mono tabular-nums font-semibold text-gray-900 dark:text-white">{exportResult.counts.products.toLocaleString('uk-UA')}</span></div>
                  <div>Закупівля/склад: <span className="font-mono tabular-nums font-semibold text-gray-900 dark:text-white">{exportResult.counts.product_internal.toLocaleString('uk-UA')}</span></div>
                  <div>Замовлення: <span className="font-mono tabular-nums font-semibold text-gray-900 dark:text-white">{exportResult.counts.orders.toLocaleString('uk-UA')}</span></div>
                  <div>Відгуки: <span className="font-mono tabular-nums font-semibold text-gray-900 dark:text-white">{exportResult.counts.reviews.toLocaleString('uk-UA')}</span></div>
                  <div>Блог: <span className="font-mono tabular-nums font-semibold text-gray-900 dark:text-white">{exportResult.counts.blog.toLocaleString('uk-UA')}</span></div>
                  <div>Чати / повід.: <span className="font-mono tabular-nums font-semibold text-gray-900 dark:text-white">{exportResult.counts.chats}/{exportResult.counts.chatMessages}</span></div>
                </div>
                {exportResult.warnings.length > 0 && (
                  <div className="text-xs text-amber-700 dark:text-amber-400 space-y-1">
                    {exportResult.warnings.map((w, idx) => (
                      <div key={idx}>{w}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <hr className="border-gray-200 dark:border-gray-700" />

          {/* Import Block */}
          <div>
            <h4 className="text-base font-bold text-gray-900 dark:text-white">
              02. Імпорт бекапу в активну (нову) базу
            </h4>
            <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
              Після перемикання застосунку на ваш новий Firebase-проєкт завантажте збережений JSON-файл — дані запишуться пакетами зі збереженням усіх ID та дат.
            </p>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleSelectBackupFile}
              className="hidden"
            />

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isImporting || isExporting}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <FileJson size={16} />
                <span>Вибрати JSON-бекап</span>
              </button>
              {backupPreview && (
                <span className="text-xs text-gray-500 dark:text-gray-400 font-mono">
                  {backupPreview.fileName} · {formatBytes(backupPreview.fileSizeBytes)}
                </span>
              )}
            </div>

            {backupPreview && (
              <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
                <div className="text-xs text-gray-600 dark:text-gray-400">
                  Джерело: <span className="font-mono text-gray-900 dark:text-gray-200">{backupPreview.payload.sourceProjectId}</span>
                  <span aria-hidden="true" className="mx-2">·</span>
                  Експортовано: <span className="font-mono tabular-nums text-gray-900 dark:text-gray-200">{new Date(backupPreview.payload.exportedAt).toLocaleString('uk-UA')}</span>
                </div>

                <div className="divide-y divide-gray-100 dark:divide-gray-700/70 border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
                  {BACKUP_COLLECTION_META.map((meta) => {
                    const count =
                      meta.key === 'chats'
                        ? backupPreview.counts.chats + backupPreview.counts.chatMessages
                        : backupPreview.counts[meta.key];
                    return (
                      <label
                        key={meta.key}
                        className={`flex items-center justify-between gap-3 px-3.5 py-2 text-xs ${
                          count === 0
                            ? 'opacity-50 cursor-not-allowed'
                            : 'cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedCollections[meta.key]) && count > 0}
                            disabled={count === 0 || isImporting}
                            onChange={(e) =>
                              setSelectedCollections((prev) => ({
                                ...prev,
                                [meta.key]: e.target.checked,
                              }))
                            }
                            className="rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
                          />
                          <span className="font-medium text-gray-800 dark:text-gray-200 truncate">
                            {meta.label}
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-gray-700 dark:text-gray-300 shrink-0">
                          {meta.key === 'chats'
                            ? `${backupPreview.counts.chats} чатів (${backupPreview.counts.chatMessages} повід.)`
                            : `${count.toLocaleString('uk-UA')} док.`}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-gray-600 dark:text-gray-400">
                    Буде записано в <span className="font-mono text-gray-900 dark:text-gray-200">{firebaseConfig.projectId}</span>:{' '}
                    <strong className="font-mono tabular-nums text-gray-900 dark:text-white">
                      {activeSelectedCount.toLocaleString('uk-UA')}
                    </strong>{' '}
                    документів
                  </span>
                  <button
                    type="button"
                    onClick={handleRunImport}
                    disabled={isImporting || activeSelectedCount === 0}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    {isImporting ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                    <span>{isImporting ? 'Запис у Firestore...' : 'Імпортувати у базу'}</span>
                  </button>
                </div>
              </div>
            )}

            {isImporting && importProgress && (
              <div className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-700">
                <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-300">
                  <span>Запис: {importProgress.collectionLabel}</span>
                  <span className="font-mono tabular-nums">
                    {importProgress.overallDone.toLocaleString('uk-UA')} / {importProgress.overallTotal.toLocaleString('uk-UA')}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-200"
                    style={{
                      width: `${Math.max(
                        4,
                        Math.round((importProgress.overallDone / Math.max(1, importProgress.overallTotal)) * 100)
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {importError && (
              <div className="mt-4 px-3.5 py-2.5 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span>{importError}</span>
              </div>
            )}

            {importResult && (
              <div className="mt-4 px-3.5 py-3 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 flex items-start gap-2">
                <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">
                    Імпорт завершено: записано{' '}
                    <span className="font-mono tabular-nums">
                      {importResult.totalImported.toLocaleString('uk-UA')}
                    </span>{' '}
                    документів.
                  </span>{' '}
                  Локальний кеш оновлено автоматично.
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: 5-Step New Project Guide & Dynamic Rules Generator */}
        <div className="xl:col-span-6 p-6 space-y-6">
          <div>
            <h4 className="text-base font-bold text-gray-900 dark:text-white">
              Інструкція: як створити окрему базу на другій пошті
            </h4>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              Пароль від пошти не потрібен — виконайте 5 кроків під новим Google-акаунтом, щоб усі квоти й ліміти йшли лише на нього.
            </p>
          </div>

          <ol className="space-y-4">
            {/* Step 1 */}
            <li className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={Boolean(checkedSteps[1])}
                onChange={() => toggleStep(1)}
                aria-label="Крок 1 виконано"
                className="mt-1 rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold text-gray-900 dark:text-white">
                  1. Створіть проєкт під другою Google-поштою
                </div>
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
                  Увійдіть на <span className="font-mono text-gray-800 dark:text-gray-200">console.firebase.google.com</span> саме під другою поштою → <b>Add project</b> → вкажіть назву (наприклад, <span className="font-mono">autoplamb-db</span>) і завершіть створення.
                </p>
              </div>
            </li>

            {/* Step 2 */}
            <li className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={Boolean(checkedSteps[2])}
                onChange={() => toggleStep(2)}
                aria-label="Крок 2 виконано"
                className="mt-1 rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold text-gray-900 dark:text-white">
                  2. Увімкніть Cloud Firestore
                </div>
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
                  У лівому меню: <b>Build → Firestore Database → Create database</b>. Оберіть стандартну базу <span className="font-mono">(default)</span>, регіон <b>eur3 (Europe)</b> або <b>europe-west3</b>, режим <b>Production mode</b>.
                </p>
              </div>
            </li>

            {/* Step 3 */}
            <li className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={Boolean(checkedSteps[3])}
                onChange={() => toggleStep(3)}
                aria-label="Крок 3 виконано"
                className="mt-1 rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold text-gray-900 dark:text-white">
                  3. Увімкніть Google-вхід і додайте домени сайту
                </div>
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
                  <b>Build → Authentication → Get started → Sign-in method → Google → Enable</b>. Далі відкрийте вкладку <b>Settings → Authorized domains → Add domain</b> і додайте обидва домени:
                </p>
                <div className="mt-2 space-y-1.5">
                  {authorizedDomains.map((domain) => (
                    <div
                      key={domain}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700"
                    >
                      <span className="font-mono text-[11px] text-gray-800 dark:text-gray-200 truncate">
                        {domain}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(`domain:${domain}`, domain)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 whitespace-nowrap shrink-0"
                      >
                        {copiedKey === `domain:${domain}` ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedKey === `domain:${domain}` ? 'Скопійовано' : 'Копіювати'}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </li>

            {/* Step 4 */}
            <li className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={Boolean(checkedSteps[4])}
                onChange={() => toggleStep(4)}
                aria-label="Крок 4 виконано"
                className="mt-1 rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold text-gray-900 dark:text-white">
                  4. Опублікуйте правила безпеки Firestore з обома адмін-поштами
                </div>
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
                  Вкажіть нову другу пошту нижче — правила автоматично включать її разом із поточними адмінами (<span className="font-mono">{ADMIN_EMAILS.join(', ')}</span>). Вставте їх у <b>Firestore Database → Rules → Publish</b>.
                </p>

                <div className="mt-2.5 flex flex-col sm:flex-row gap-2">
                  <input
                    type="email"
                    value={newAdminEmail}
                    onChange={(e) => setNewAdminEmail(e.target.value)}
                    placeholder="nova.poshta@gmail.com"
                    className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy('rules', generatedRules)}
                    disabled={!isNewEmailValid}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {copiedKey === 'rules' ? <Check size={14} /> : <Copy size={14} />}
                    <span>{copiedKey === 'rules' ? 'Правила скопійовано' : 'Копіювати правила'}</span>
                  </button>
                </div>

                {!isNewEmailValid && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    Введіть коректну електронну адресу (наприклад, name@gmail.com).
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => setShowRulesPreview((prev) => !prev)}
                  className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200"
                >
                  {showRulesPreview ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  <span>{showRulesPreview ? 'Сховати текст правил' : 'Переглянути згенеровані firestore.rules'}</span>
                </button>

                {showRulesPreview && (
                  <pre className="mt-2 p-3 rounded-lg bg-gray-950 text-gray-100 text-[11px] font-mono overflow-x-auto max-h-56 leading-relaxed">
                    {generatedRules}
                  </pre>
                )}
              </div>
            </li>

            {/* Step 5 */}
            <li className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={Boolean(checkedSteps[5])}
                onChange={() => toggleStep(5)}
                aria-label="Крок 5 виконано"
                className="mt-1 rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold text-gray-900 dark:text-white">
                  5. Скопіюйте firebaseConfig і надішліть у чат
                </div>
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
                  У Firebase Console відкрийте <b>Project settings (шестерня) → General → Your apps → Web (`&lt;/&gt;`) → Register app</b>. Скопіюйте блок <span className="font-mono">const firebaseConfig = &#123; ... &#125;</span> та надішліть його разом із новою поштою в чат — я перемкну весь магазин і сервер на нову базу, після чого ви імпортуєте JSON-бекап кнопкою ліворуч.
                </p>
              </div>
            </li>
          </ol>
        </div>
      </div>
    </section>
  );
};
