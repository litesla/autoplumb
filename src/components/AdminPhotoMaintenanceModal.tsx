import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  GitMerge,
  HardDrive,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, signInWithGoogle } from '../lib/firebase';
import {
  isAuthorizedMaintenanceAdmin,
  MAINTENANCE_ADMIN_EMAILS,
  mergePhotoArrayDuplicates,
  PhotoArrayCluster,
  PhotoArrayScanReport,
  PhotoMergeResult,
  PhotoMergeStrategy,
  scanFirestorePhotoArrayDuplicates,
} from '../services/photoMaintenanceService';

interface AdminPhotoMaintenanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCompleted?: () => Promise<void> | void;
}

const SOURCE_BADGE_MAP: Record<
  PhotoArrayCluster['sourceType'],
  { label: string; className: string }
> = {
  storage: {
    label: 'Firebase Storage',
    className: 'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-200 dark:border-indigo-800',
  },
  local: {
    label: 'Студійне сховище',
    className: 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800',
  },
  inline: {
    label: 'Inline Data URL',
    className: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800',
  },
  external: {
    label: 'Зовнішнє посилання',
    className: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  mixed: {
    label: 'Змішані джерела',
    className: 'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950/60 dark:text-purple-200 dark:border-purple-800',
  },
};

export const AdminPhotoMaintenanceModal: React.FC<AdminPhotoMaintenanceModalProps> = ({
  isOpen,
  onClose,
  onCompleted,
}) => {
  const [adminEmail, setAdminEmail] = useState<string | null>(() => auth.currentUser?.email || null);
  const [isSigningIn, setIsSigningIn] = useState(false);

  const [isScanning, setIsScanning] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [statusText, setStatusText] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [scanReport, setScanReport] = useState<PhotoArrayScanReport | null>(null);
  const [mergeResult, setMergeResult] = useState<PhotoMergeResult | null>(null);
  const [strategy, setStrategy] = useState<PhotoMergeStrategy>('diversify_and_clean');
  const [deleteOrphanedStorage, setDeleteOrphanedStorage] = useState(true);
  const [expandedClusterKey, setExpandedClusterKey] = useState<string | null>(null);
  const [visibleClustersCount, setVisibleClustersCount] = useState(25);

  const stopRef = useRef({ current: false });

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setAdminEmail(fbUser?.email || null);
    });
    return () => unsub();
  }, []);

  const hasAdminAuth = isAuthorizedMaintenanceAdmin(adminEmail);

  const handleRunScan = async () => {
    stopRef.current.current = false;
    setIsScanning(true);
    setErrorMsg(null);
    setMergeResult(null);
    setProgressPct(5);
    setStatusText('Підключення до колекції Firestore products...');
    setVisibleClustersCount(25);

    try {
      const report = await scanFirestorePhotoArrayDuplicates({
        onProgress: (pct, status) => {
          setProgressPct(pct);
          setStatusText(status);
        },
        stopRef: stopRef.current,
      });
      setScanReport(report);
      if (report.identicalClusters.length > 0) {
        setExpandedClusterKey(report.identicalClusters[0].clusterKey);
      } else {
        setExpandedClusterKey(null);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Не вдалося просканувати колекцію products.');
    } finally {
      setIsScanning(false);
    }
  };

  // Auto-scan when modal opens if no report exists yet
  useEffect(() => {
    if (isOpen && !scanReport && !isScanning && !mergeResult) {
      handleRunScan();
    }
  }, [isOpen]);

  const handleSignInAdmin = async (): Promise<boolean> => {
    setIsSigningIn(true);
    setErrorMsg(null);
    try {
      await signInWithGoogle();
      const email = auth.currentUser?.email || null;
      setAdminEmail(email);
      if (!isAuthorizedMaintenanceAdmin(email)) {
        setErrorMsg(
          `Ви увійшли як ${email || 'гість'}, але для очищення Firestore та Storage потрібен акаунт адміністратора (${MAINTENANCE_ADMIN_EMAILS[0]}).`
        );
        return false;
      }
      return true;
    } catch (err: any) {
      setErrorMsg('Не вдалося авторизуватися через Google: ' + (err?.message || 'Скасовано'));
      return false;
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleMergeDuplicates = async () => {
    if (!scanReport) return;
    setErrorMsg(null);

    if (!hasAdminAuth) {
      const ok = await handleSignInAdmin();
      if (!ok) return;
    }

    stopRef.current.current = false;
    setIsMerging(true);
    setProgressPct(5);
    setStatusText('Підготовка до обʼєднання та очищення посилань...');

    try {
      const result = await mergePhotoArrayDuplicates(scanReport, {
        strategy,
        deleteOrphanedStorage,
        markApproved: false,
        onProgress: (pct, status) => {
          setProgressPct(pct);
          setStatusText(status);
        },
        stopRef: stopRef.current,
      });
      setMergeResult(result);
      if (onCompleted) {
        await onCompleted();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Помилка під час Merge Duplicates.');
    } finally {
      setIsMerging(false);
    }
  };

  const totalActionableCount = scanReport
    ? scanReport.identicalClusters.length +
      scanReport.internalCleanupDocs.length +
      scanReport.duplicateStorageHashGroups.length
    : 0;

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-5">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => !isScanning && !isMerging && onClose()}
            className="absolute inset-0 bg-slate-950/65 backdrop-blur-sm"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 16 }}
            className="relative w-full max-w-4xl max-h-[90vh] flex flex-col bg-white dark:bg-gray-900 rounded-[28px] shadow-2xl border border-gray-200 dark:border-gray-800 overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 sm:px-7 py-5 border-b border-gray-100 dark:border-gray-800 flex items-start justify-between gap-4 bg-gradient-to-r from-indigo-950 via-slate-900 to-blue-950 text-white">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-white/10 text-[11px] font-bold uppercase tracking-wider text-indigo-200">
                  <Database size={12} />
                  <span>Firestore & Storage Maintenance</span>
                </div>
                <h2 className="text-lg sm:text-xl font-black tracking-tight flex items-center gap-2">
                  <Layers size={20} className="text-amber-400 shrink-0" />
                  <span>Сканер дублікатів фото-масивів (Merge Duplicates)</span>
                </h2>
                <p className="text-xs text-slate-300 max-w-2xl">
                  Сканує колекцію <code className="bg-white/10 px-1.5 py-0.5 rounded text-indigo-200">products</code>,
                  знаходить товари з ідентичними масивами фото, дублями всередині карток та зайвими копіями у Firebase Storage.
                </p>
              </div>
              <button
                type="button"
                disabled={isScanning || isMerging}
                onClick={onClose}
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition-colors disabled:opacity-40 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-7 space-y-5">
              {/* Admin Auth Check */}
              {!hasAdminAuth && (
                <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <ShieldAlert className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" size={18} />
                    <div className="text-xs text-amber-900 dark:text-amber-200">
                      <p className="font-bold">Потрібен вхід адміністратора Google для запису змін</p>
                      <p className="text-amber-700 dark:text-amber-300/90 mt-0.5">
                        Сканування доступне одразу, але для виконання Merge Duplicates увійдіть як{' '}
                        <span className="font-mono font-bold">{MAINTENANCE_ADMIN_EMAILS[0]}</span>.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleSignInAdmin}
                    disabled={isSigningIn}
                    className="shrink-0 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-extrabold transition-all cursor-pointer disabled:opacity-60"
                  >
                    {isSigningIn ? 'Вхід...' : 'Увійти через Google Адмін'}
                  </button>
                </div>
              )}

              {/* Error Alert */}
              {errorMsg && (
                <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-2xl p-4 flex items-start gap-3 text-rose-800 dark:text-rose-200 text-xs sm:text-sm">
                  <AlertCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
                  <div className="flex-1 space-y-1">
                    <div className="font-bold">Помилка обслуговування</div>
                    <div>{errorMsg}</div>
                  </div>
                </div>
              )}

              {/* Progress Box during Scan or Merge */}
              {(isScanning || isMerging) && (
                <div className="bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-5 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 text-sm font-bold text-indigo-950 dark:text-indigo-100">
                      <Loader2 size={18} className="animate-spin text-indigo-600" />
                      <span>{statusText || 'Виконується операція...'}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-black text-indigo-700 dark:text-indigo-300 tabular-nums">
                        {progressPct}%
                      </span>
                      {isMerging && (
                        <button
                          type="button"
                          onClick={() => {
                            stopRef.current.current = true;
                            setStatusText('Зупинка після поточного пакету...');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold cursor-pointer"
                        >
                          <StopCircle size={13} />
                          <span>Стоп</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="w-full h-2.5 bg-indigo-100 dark:bg-indigo-900 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-600 transition-all duration-300"
                      style={{ width: `${Math.max(4, progressPct)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Completed Merge Result Banner */}
              {mergeResult && (
                <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-2xl p-5 space-y-3">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 size={22} className="text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h4 className="text-sm sm:text-base font-black text-emerald-950 dark:text-emerald-100">
                        {mergeResult.stopped
                          ? 'Операцію частково виконано та зупинено'
                          : 'Merge Duplicates успішно завершено!'}
                      </h4>
                      <p className="text-xs text-emerald-800 dark:text-emerald-300">
                        Кеш каталогу оновлено. Повторно запустіть сканування для перевірки поточного стану.
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                    <div className="bg-white dark:bg-gray-900/70 rounded-xl p-3 border border-emerald-100 dark:border-emerald-900">
                      <div className="text-[11px] font-bold text-gray-500">Оновлено товарів</div>
                      <div className="text-lg font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {mergeResult.updatedDocs.toLocaleString('uk-UA')}
                      </div>
                    </div>
                    <div className="bg-white dark:bg-gray-900/70 rounded-xl p-3 border border-emerald-100 dark:border-emerald-900">
                      <div className="text-[11px] font-bold text-gray-500">Оброблено груп</div>
                      <div className="text-lg font-black text-indigo-700 dark:text-indigo-400 tabular-nums">
                        {mergeResult.cleanedClusters.toLocaleString('uk-UA')}
                      </div>
                    </div>
                    <div className="bg-white dark:bg-gray-900/70 rounded-xl p-3 border border-emerald-100 dark:border-emerald-900">
                      <div className="text-[11px] font-bold text-gray-500">Очищено посилань</div>
                      <div className="text-lg font-black text-amber-700 dark:text-amber-400 tabular-nums">
                        {mergeResult.removedDuplicateRefs.toLocaleString('uk-UA')}
                      </div>
                    </div>
                    <div className="bg-white dark:bg-gray-900/70 rounded-xl p-3 border border-emerald-100 dark:border-emerald-900">
                      <div className="text-[11px] font-bold text-gray-500">Видалено зі Storage</div>
                      <div className="text-lg font-black text-rose-700 dark:text-rose-400 tabular-nums">
                        {mergeResult.deletedStoragePaths.length.toLocaleString('uk-UA')}
                      </div>
                    </div>
                  </div>
                  {mergeResult.storageWarnings.length > 0 && (
                    <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-100/70 dark:bg-amber-900/40 rounded-xl p-2.5">
                      Попередження Storage ({mergeResult.storageWarnings.length}):{' '}
                      {mergeResult.storageWarnings.slice(0, 2).join(' | ')}
                    </div>
                  )}
                </div>
              )}

              {/* Scan Report Section */}
              {scanReport && !isScanning && (
                <>
                  {/* Stats Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3.5 bg-slate-50 dark:bg-gray-800 rounded-2xl border border-slate-200 dark:border-gray-700">
                      <div className="text-[11px] font-bold text-slate-500 dark:text-gray-400">Проскановано</div>
                      <div className="text-xl font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                        {scanReport.totalScanned.toLocaleString('uk-UA')}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        З фото: {scanReport.productsWithPhotos.toLocaleString('uk-UA')}
                      </div>
                    </div>

                    <div className="p-3.5 bg-indigo-50 dark:bg-indigo-950/30 rounded-2xl border border-indigo-200 dark:border-indigo-800">
                      <div className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">Ідентичних масивів</div>
                      <div className="text-xl font-black text-indigo-800 dark:text-indigo-200 tabular-nums mt-0.5">
                        {scanReport.identicalClusters.length.toLocaleString('uk-UA')}
                      </div>
                      <div className="text-[10px] text-indigo-500 dark:text-indigo-400">
                        Груп з 2+ товарами
                      </div>
                    </div>

                    <div className="p-3.5 bg-amber-50 dark:bg-amber-950/30 rounded-2xl border border-amber-200 dark:border-amber-800">
                      <div className="text-[11px] font-bold text-amber-600 dark:text-amber-400">Дубльованих карток</div>
                      <div className="text-xl font-black text-amber-800 dark:text-amber-200 tabular-nums mt-0.5">
                        {scanReport.affectedDuplicateProducts.toLocaleString('uk-UA')}
                      </div>
                      <div className="text-[10px] text-amber-600/80 dark:text-amber-400">
                        Внутрішніх дублів: {scanReport.internalCleanupDocs.length}
                      </div>
                    </div>

                    <div className="p-3.5 bg-rose-50 dark:bg-rose-950/30 rounded-2xl border border-rose-200 dark:border-rose-800">
                      <div className="text-[11px] font-bold text-rose-600 dark:text-rose-400">Зайвих посилань</div>
                      <div className="text-xl font-black text-rose-800 dark:text-rose-200 tabular-nums mt-0.5">
                        {scanReport.totalRedundantRefs.toLocaleString('uk-UA')}
                      </div>
                      <div className="text-[10px] text-rose-600/80 dark:text-rose-400">
                        Storage-копій (хеш): {scanReport.duplicateStorageHashGroups.length}
                      </div>
                    </div>
                  </div>

                  {/* Merge Options */}
                  {totalActionableCount > 0 && (
                    <div className="bg-slate-50 dark:bg-gray-800/70 border border-slate-200 dark:border-gray-700 rounded-2xl p-4 space-y-3">
                      <div className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-gray-300">
                        Режим очищення посилань (Merge Strategy)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={isMerging}
                          onClick={() => setStrategy('diversify_and_clean')}
                          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                            strategy === 'diversify_and_clean'
                              ? 'bg-white dark:bg-gray-900 border-indigo-500 ring-2 ring-indigo-500/20 shadow-xs'
                              : 'bg-white/60 dark:bg-gray-900/40 border-slate-200 dark:border-gray-700 hover:border-indigo-300'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-xs font-black text-slate-900 dark:text-white">
                            <Sparkles size={14} className="text-indigo-600" />
                            <span>Унікалізувати фото + очистити Storage</span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-gray-400 mt-1 leading-snug">
                            Залишає масив на головній картці, інші картки групи переводить на унікальні студійні фото по категорії, прибирає дублі у полях та видаляє невикористані файли Storage.
                          </p>
                        </button>

                        <button
                          type="button"
                          disabled={isMerging}
                          onClick={() => setStrategy('consolidate_only')}
                          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                            strategy === 'consolidate_only'
                              ? 'bg-white dark:bg-gray-900 border-indigo-500 ring-2 ring-indigo-500/20 shadow-xs'
                              : 'bg-white/60 dark:bg-gray-900/40 border-slate-200 dark:border-gray-700 hover:border-indigo-300'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-xs font-black text-slate-900 dark:text-white">
                            <GitMerge size={14} className="text-emerald-600" />
                            <span>Консолідувати Storage-посилання</span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-gray-400 mt-1 leading-snug">
                            Зводить однакові хеш-копії Firebase Storage до одного канонічного URL, обрізає зайві дублі у масивах, синхронізує <code className="font-mono">image</code>/<code className="font-mono">image_url</code>/<code className="font-mono">images</code>.
                          </p>
                        </button>
                      </div>

                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-gray-300 cursor-pointer pt-1">
                        <input
                          type="checkbox"
                          checked={deleteOrphanedStorage}
                          disabled={isMerging}
                          onChange={(e) => setDeleteOrphanedStorage(e.target.checked)}
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <HardDrive size={14} className="text-slate-500" />
                        <span>Видаляти невикористані дублікати файлів з Firebase Storage (після перелінкування)</span>
                      </label>
                    </div>
                  )}

                  {/* Clusters List */}
                  {totalActionableCount === 0 ? (
                    <div className="p-8 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-center space-y-2">
                      <CheckCircle2 size={32} className="text-emerald-600 mx-auto" />
                      <div className="text-sm font-black text-emerald-950 dark:text-emerald-100">
                        Усі фото-масиви в базі чисті!
                      </div>
                      <p className="text-xs text-emerald-700 dark:text-emerald-300 max-w-md mx-auto">
                        Не виявлено товарів з ідентичними повторюваними фото-масивами або розсинхронізованими посиланнями у сховищі.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs sm:text-sm font-black text-slate-800 dark:text-gray-200 uppercase tracking-wider flex items-center gap-2">
                          <Copy size={15} className="text-indigo-600" />
                          <span>
                            Знайдені групи з ідентичними фото-масивами ({scanReport.identicalClusters.length})
                          </span>
                        </h3>
                        {scanReport.internalCleanupDocs.length > 0 && (
                          <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            +{scanReport.internalCleanupDocs.length} карток з розсинхронізованими полями
                          </span>
                        )}
                      </div>

                      {scanReport.identicalClusters.slice(0, visibleClustersCount).map((cluster) => {
                        const isExpanded = expandedClusterKey === cluster.clusterKey;
                        const badge = SOURCE_BADGE_MAP[cluster.sourceType];

                        return (
                          <div
                            key={cluster.clusterKey}
                            className="border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden bg-white dark:bg-gray-800/60"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedClusterKey(isExpanded ? null : cluster.clusterKey)
                              }
                              className="w-full p-3.5 sm:p-4 flex items-center gap-3.5 text-left hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors cursor-pointer"
                            >
                              {/* Thumbnail preview of the photo array */}
                              <div className="flex -space-x-2 shrink-0">
                                {cluster.photoArray.slice(0, 3).map((url, i) => (
                                  <div
                                    key={i}
                                    className="w-11 h-11 rounded-xl border-2 border-white dark:border-gray-900 bg-gray-100 dark:bg-gray-700 overflow-hidden flex items-center justify-center shadow-xs"
                                  >
                                    <img
                                      src={url}
                                      alt=""
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                      onError={(e) => {
                                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                                      }}
                                    />
                                  </div>
                                ))}
                              </div>

                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-black text-slate-900 dark:text-white">
                                    {cluster.entries.length} товарів з однаковим масивом ({cluster.photoArray.length} фото)
                                  </span>
                                  <span
                                    className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${badge.className}`}
                                  >
                                    {badge.label}
                                  </span>
                                </div>
                                <div className="text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate">
                                  {cluster.storagePaths.length > 0
                                    ? cluster.storagePaths.join(', ')
                                    : cluster.photoArray.join(', ')}
                                </div>
                              </div>

                              <div className="shrink-0 text-gray-400">
                                {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                              </div>
                            </button>

                            {isExpanded && (
                              <div className="px-4 pb-4 pt-2 border-t border-gray-100 dark:border-gray-700 bg-slate-50/70 dark:bg-gray-900/40 space-y-2.5">
                                <div className="text-[11px] font-bold text-slate-500 dark:text-gray-400">
                                  Посилання у масиві:
                                </div>
                                <div className="space-y-1">
                                  {cluster.photoArray.map((url, idx) => (
                                    <div
                                      key={idx}
                                      className="text-[11px] font-mono bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg px-2.5 py-1.5 text-slate-700 dark:text-gray-300 break-all"
                                    >
                                      [{idx + 1}] {url}
                                    </div>
                                  ))}
                                </div>

                                <div className="text-[11px] font-bold text-slate-500 dark:text-gray-400 pt-1">
                                  Зачеплені товари ({cluster.entries.length}):
                                </div>
                                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                                  {cluster.entries.map((entry, idx) => {
                                    const isPrimary = idx === 0;
                                    return (
                                      <div
                                        key={entry.id}
                                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs border ${
                                          isPrimary
                                            ? 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800'
                                            : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700'
                                        }`}
                                      >
                                        <div className="min-w-0">
                                          <div className="font-bold text-slate-900 dark:text-white truncate">
                                            {entry.name}
                                          </div>
                                          <div className="text-[10px] text-slate-500 dark:text-gray-400">
                                            ID: <span className="font-mono">{entry.id}</span>
                                            {entry.article ? ` · Арт: ${entry.article}` : ''}
                                            {entry.category ? ` · ${entry.category}` : ''}
                                          </div>
                                        </div>
                                        <span
                                          className={`shrink-0 text-[10px] font-black px-2 py-0.5 rounded-md ${
                                            isPrimary
                                              ? 'bg-emerald-600 text-white'
                                              : 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                                          }`}
                                        >
                                          {isPrimary
                                            ? 'Основна картка'
                                            : strategy === 'diversify_and_clean'
                                            ? 'Оновиться фото'
                                            : 'Зведеться посилання'}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {scanReport.identicalClusters.length > visibleClustersCount && (
                        <button
                          type="button"
                          onClick={() => setVisibleClustersCount((c) => c + 25)}
                          className="w-full py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded-xl text-xs font-bold text-gray-700 dark:text-gray-300 cursor-pointer"
                        >
                          Показати ще ({scanReport.identicalClusters.length - visibleClustersCount} груп)
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer Actions */}
            <div className="px-5 sm:px-7 py-4 border-t border-gray-100 dark:border-gray-800 bg-gray-50 dark:bg-gray-950/60 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={isScanning || isMerging}
                onClick={handleRunScan}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-slate-700 dark:text-gray-200 transition-all cursor-pointer disabled:opacity-50"
              >
                <RefreshCw size={14} className={isScanning ? 'animate-spin' : ''} />
                <span>{isScanning ? 'Сканування...' : 'Пересканувати Firestore'}</span>
              </button>

              <div className="flex items-center gap-2.5 ml-auto">
                <button
                  type="button"
                  disabled={isScanning || isMerging}
                  onClick={onClose}
                  className="px-4 py-2.5 bg-gray-200/80 dark:bg-gray-800 hover:bg-gray-300/80 dark:hover:bg-gray-700 text-gray-800 dark:text-gray-200 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                >
                  Закрити
                </button>

                <button
                  type="button"
                  disabled={isScanning || isMerging || !scanReport || totalActionableCount === 0}
                  onClick={handleMergeDuplicates}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white rounded-xl text-xs sm:text-sm font-black shadow-lg shadow-indigo-600/20 active:scale-95 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isMerging ? (
                    <>
                      <Loader2 size={15} className="animate-spin" />
                      <span>Merge Duplicates ({progressPct}%)...</span>
                    </>
                  ) : (
                    <>
                      <GitMerge size={15} />
                      <span>Merge Duplicates</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
