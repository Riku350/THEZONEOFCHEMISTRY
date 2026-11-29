import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  Database,
  Eye,
  FileImage,
  FileText,
  FolderOpen,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  deleteManagedStorageFile,
  formatBytes,
  formatGb,
  formatMb,
  resolveStorageFilePreviewUrl,
  runLiveStorageAndFirestoreAudit,
} from '../lib/storageMonitorService';
import {
  AdmissionApplication,
  AttendanceRecord,
  BannerItem,
  BatchItem,
  CourseItem,
  GalleryItem,
  InstituteSettings,
  LiveStorageAuditResult,
  NoticeItem,
  PaymentRecord,
  StorageCategory,
  StorageFileItem,
  StudentRecord,
  TeacherBannerItem,
  TeacherRecord,
} from '../types';

interface AdminStorageMonitorProps {
  students: StudentRecord[];
  applications: AdmissionApplication[];
  payments: PaymentRecord[];
  batches: BatchItem[];
  courses: CourseItem[];
  banners: BannerItem[];
  teacherBanners: TeacherBannerItem[];
  gallery: GalleryItem[];
  notices: NoticeItem[];
  teachers: TeacherRecord[];
  attendance: AttendanceRecord[];
  settings: InstituteSettings;
  onToast: (msg: string) => void;
}

const PAGE_SIZE = 15;

const CATEGORY_COLORS: Record<StorageCategory, string> = {
  'Student Photos': 'bg-violet-600',
  'Admission Documents': 'bg-indigo-600',
  'Student ID Cards': 'bg-fuchsia-600',
  'Payment Receipts': 'bg-emerald-600',
  'Batch Banners': 'bg-purple-500',
  'Gallery Images': 'bg-sky-500',
  'Other Files': 'bg-gray-400',
};

function formatDateTimeIst(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

export const AdminStorageMonitor: React.FC<AdminStorageMonitorProps> = ({
  students,
  applications,
  payments,
  batches,
  courses,
  banners,
  teacherBanners,
  gallery,
  notices,
  teachers,
  attendance,
  settings,
  onToast,
}) => {
  const [audit, setAudit] = useState<LiveStorageAuditResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  // File Manager state
  const [fileSearch, setFileSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [page, setPage] = useState(1);

  // Preview Modal state
  const [previewFile, setPreviewFile] = useState<StorageFileItem | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  // Explicit Delete Confirmation state
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<StorageFileItem | null>(null);
  const [deleteAckText, setDeleteAckText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const loadAudit = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      else setLoading(true);
      setLoadError('');
      try {
        const res = await runLiveStorageAndFirestoreAudit(
          {
            students,
            applications,
            batches,
            banners,
            teacherBanners,
            gallery,
            settings,
            loadedCollectionsData: {
              students,
              applications,
              payments,
              batches,
              courses,
              banners,
              teacherBanners,
              gallery,
              notices,
              teachers,
              attendance,
              settings: [settings],
            },
          },
          forceRefresh
        );
        setAudit(res);
      } catch (err) {
        console.error('Storage & Firestore audit failed:', err);
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load live Firebase Storage & Firestore metrics.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [
      students,
      applications,
      payments,
      batches,
      courses,
      banners,
      teacherBanners,
      gallery,
      notices,
      teachers,
      attendance,
      settings,
    ]
  );

  useEffect(() => {
    void loadAudit(false);
  }, [loadAudit]);

  const filteredFiles = useMemo(() => {
    if (!audit) return [];
    const q = fileSearch.trim().toLowerCase();
    return audit.files.filter((f) => {
      if (categoryFilter !== 'ALL' && f.category !== categoryFilter) return false;
      if (sourceFilter !== 'ALL' && f.source !== sourceFilter) return false;
      if (unusedOnly && !f.isUnused) return false;
      if (q) {
        const haystack = [
          f.fileName,
          f.storagePath,
          f.category,
          f.associatedStudentId,
          f.associatedApplicationNumber,
          f.associatedLabel,
          f.mimeType,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [audit, fileSearch, categoryFilter, sourceFilter, unusedOnly]);

  const totalPages = Math.max(1, Math.ceil(filteredFiles.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedFiles = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredFiles.slice(start, start + PAGE_SIZE);
  }, [filteredFiles, safePage]);

  useEffect(() => {
    setPage(1);
  }, [fileSearch, categoryFilter, sourceFilter, unusedOnly]);

  const handleOpenPreview = async (file: StorageFileItem) => {
    setPreviewFile(file);
    setPreviewUrl('');
    setPreviewError('');
    setPreviewLoading(true);
    try {
      const url = await resolveStorageFilePreviewUrl(file);
      if (!url) {
        setPreviewError('Preview URL is unavailable for this file.');
      } else {
        setPreviewUrl(url);
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Unable to load file preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteFile || deleting) return;
    if (confirmDeleteFile.isProtectedRecord && deleteAckText.trim().toUpperCase() !== 'DELETE') {
      return;
    }
    setDeleting(true);
    try {
      await deleteManagedStorageFile(confirmDeleteFile);
      onToast(`Deleted file: ${confirmDeleteFile.fileName}`);
      setConfirmDeleteFile(null);
      setDeleteAckText('');
      await loadAudit(true);
    } catch (err) {
      onToast(
        `Delete failed: ${err instanceof Error ? err.message : 'Insufficient permissions or network error.'}`
      );
    } finally {
      setDeleting(false);
    }
  };

  const maxSnapshotBytes = useMemo(() => {
    if (!audit || audit.snapshots.length === 0) return 1;
    return Math.max(1, ...audit.snapshots.map((s) => s.totalMediaBytes));
  }, [audit]);

  const capacityUsedPct = useMemo(() => {
    if (!audit || audit.verifiedCapacityBytes === null || audit.verifiedCapacityBytes <= 0) {
      return null;
    }
    return Math.min(
      100,
      Number(((audit.combinedMediaBytes / audit.verifiedCapacityBytes) * 100).toFixed(2))
    );
  }, [audit]);

  if (loading && !audit) {
    return (
      <div className="rounded-2xl bg-white border border-gray-200 p-10 flex flex-col items-center justify-center gap-3 text-center">
        <Loader2 className="w-7 h-7 text-violet-600 animate-spin" />
        <div>
          <p className="text-sm font-semibold text-gray-900">
            Scanning Live Firebase Storage &amp; Firestore Usage
          </p>
          <p className="text-xs text-gray-500 mt-1">
            Reading live metadata, server-side collection counts, and Cloud Monitoring status...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Header & Refresh Bar */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-xl bg-violet-100 text-violet-700 flex items-center justify-center">
              <HardDrive className="w-4 h-4" />
            </span>
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-gray-900">
                Firebase Storage &amp; Database Monitoring
              </h2>
              <p className="text-xs text-gray-500">
                100% live Firebase metadata &amp; server-side collection counts — zero mock or estimated placeholders.
              </p>
            </div>
          </div>
          {audit && (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-gray-500">
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-violet-600" />
                Last Synced: <strong className="text-gray-800">{formatDateTimeIst(audit.syncedAtIso)}</strong>
              </span>
              <span className="font-mono">
                Project: <strong className="text-gray-800">{audit.projectId || '—'}</strong>
              </span>
              <span className="font-mono">
                Bucket: <strong className="text-gray-800">{audit.storageBucket || '—'}</strong>
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void loadAudit(true)}
          className="self-start sm:self-center inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer shadow-xs whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Refreshing Live Data...' : 'Refresh Live Metrics'}
        </button>
      </div>

      {loadError && (
        <div className="rounded-xl bg-red-50 border border-red-200 p-4 flex items-start gap-2.5 text-xs sm:text-sm text-red-700">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{loadError}</span>
        </div>
      )}

      {audit && (
        <>
          {/* =============================================================== */}
          {/* SECTION A: FIREBASE CLOUD STORAGE + UPLOADED MEDIA MONITORING   */}
          {/* =============================================================== */}
          <section className="rounded-2xl bg-white border border-gray-200 p-4 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
              <div className="flex items-center gap-2">
                <Cloud className="w-4 h-4 text-violet-600" />
                <h3 className="font-display text-sm sm:text-base font-bold text-gray-900">
                  A. Firebase Cloud Storage &amp; Uploaded Media Usage
                </h3>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                  audit.cloudStorageStatus === 'connected'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {audit.cloudStorageStatus === 'connected' ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Storage Bucket Connected
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Storage Bucket Metadata Unavailable (Firestore Media Active)
                  </>
                )}
              </span>
            </div>

            {audit.cloudStorageStatus === 'unavailable' && (
              <div className="rounded-xl bg-amber-50/80 border border-amber-200 p-3.5 flex items-start gap-2.5 text-xs text-amber-900">
                <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    Firebase Cloud Storage Bucket listing returned an error — showing live Firestore uploaded media (`privateMedia` + `publicMedia`) below.
                  </p>
                  <p className="mt-0.5 text-amber-800/90 font-mono text-[11px]">
                    {audit.cloudStorageError}
                  </p>
                </div>
              </div>
            )}

            {/* KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="rounded-xl bg-violet-50/60 border border-violet-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-violet-700">
                  Total Uploaded Media
                </p>
                <p className="font-mono text-2xl font-bold text-gray-900 mt-1 tabular-nums">
                  {formatMb(audit.combinedMediaBytes)}
                </p>
                <p className="font-mono text-xs text-gray-600 mt-0.5 tabular-nums">
                  {formatGb(audit.combinedMediaBytes)} · {audit.combinedMediaFiles.toLocaleString('en-IN')} files
                </p>
              </div>

              <div className="rounded-xl bg-gray-50 border border-gray-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  Cloud Storage Bucket
                </p>
                <p className="font-mono text-xl font-bold text-gray-900 mt-1 tabular-nums">
                  {audit.cloudStorageStatus === 'connected'
                    ? formatBytes(audit.cloudStorageTotalBytes)
                    : 'Unavailable'}
                </p>
                <p className="text-xs text-gray-500 mt-0.5 tabular-nums">
                  {audit.cloudStorageStatus === 'connected'
                    ? `${audit.cloudStorageFileCount.toLocaleString('en-IN')} objects scanned`
                    : 'Using Firestore media storage'}
                </p>
              </div>

              <div className="rounded-xl bg-gray-50 border border-gray-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  Firestore Uploaded Media
                </p>
                <p className="font-mono text-xl font-bold text-gray-900 mt-1 tabular-nums">
                  {formatBytes(audit.firestoreMediaTotalBytes)}
                </p>
                <p className="text-xs text-gray-500 mt-0.5 tabular-nums">
                  {audit.firestoreMediaFileCount.toLocaleString('en-IN')} files (`privateMedia` + `publicMedia`)
                </p>
              </div>

              <div className="rounded-xl bg-gray-50 border border-gray-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  Storage Capacity / Quota
                </p>
                {audit.verifiedCapacityBytes !== null &&
                audit.verifiedCapacityBytes > 0 &&
                capacityUsedPct !== null ? (
                  <>
                    <p className="font-mono text-xl font-bold text-gray-900 mt-1 tabular-nums">
                      {capacityUsedPct}% Used
                    </p>
                    <p className="font-mono text-[11px] text-gray-600 mt-0.5 tabular-nums">
                      Remaining:{' '}
                      {formatBytes(Math.max(0, audit.verifiedCapacityBytes - audit.combinedMediaBytes))}{' '}
                      / {formatBytes(audit.verifiedCapacityBytes)}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-bold text-gray-900 mt-1">
                      Total Capacity: Not Available
                    </p>
                    <p className="text-[11px] text-gray-500 mt-0.5 leading-snug">
                      Verified Google Cloud Storage quota is unavailable. Usage percentage and remaining space are not estimated.
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* Verified Capacity Progress Bar (Rendered ONLY when actual verified quota is returned by Google Cloud APIs) */}
            {audit.verifiedCapacityBytes !== null &&
              audit.verifiedCapacityBytes > 0 &&
              capacityUsedPct !== null && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-gray-700">
                      Verified Firebase Storage Capacity
                      {audit.capacitySource ? ` (${audit.capacitySource})` : ''}
                    </span>
                    <span className="font-mono text-violet-700 font-semibold tabular-nums">
                      {formatBytes(audit.combinedMediaBytes)} /{' '}
                      {formatBytes(audit.verifiedCapacityBytes)} ({capacityUsedPct}%)
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full bg-gray-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        capacityUsedPct >= 85
                          ? 'bg-red-500'
                          : capacityUsedPct >= 65
                          ? 'bg-amber-500'
                          : 'bg-violet-600'
                      }`}
                      style={{ width: `${Math.max(2, capacityUsedPct)}%` }}
                    />
                  </div>
                </div>
              )}

            {/* Usage Growth Over Time (From Real Persisted Daily Snapshots Only) */}
            <div className="rounded-xl bg-gray-50 border border-gray-200 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-violet-600" />
                  <h4 className="text-xs sm:text-sm font-bold text-gray-900">
                    Real Storage Usage Growth Over Time
                  </h4>
                </div>
                <span className="text-[11px] text-gray-500">
                  {audit.snapshots.length} recorded daily snapshot{audit.snapshots.length === 1 ? '' : 's'}
                </span>
              </div>

              {audit.snapshots.length > 0 ? (
                <div className="flex items-end gap-2 h-28 pt-2 overflow-x-auto">
                  {audit.snapshots.map((snap) => {
                    const pct = Math.max(8, Math.round((snap.totalMediaBytes / maxSnapshotBytes) * 100));
                    return (
                      <div
                        key={snap.id}
                        className="flex flex-col items-center gap-1 min-w-[46px] flex-1 max-w-[72px]"
                        title={`${snap.dateYmd}: ${formatBytes(snap.totalMediaBytes)} (${snap.totalMediaFiles} files)`}
                      >
                        <span className="font-mono text-[10px] text-gray-600 tabular-nums">
                          {formatMb(snap.totalMediaBytes).replace(' MB', '')}
                        </span>
                        <div className="w-full h-16 bg-white border border-gray-200 rounded-lg flex items-end p-1">
                          <div
                            className="w-full rounded-md bg-violet-600 transition-all"
                            style={{ height: `${pct}%` }}
                          />
                        </div>
                        <span className="font-mono text-[10px] text-gray-500">
                          {snap.dateYmd.slice(5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-gray-500">
                  Today&apos;s baseline snapshot will appear here as live daily measurements accumulate.
                </p>
              )}
            </div>
          </section>

          {/* =============================================================== */}
          {/* SECTION B: FIRESTORE DATABASE MONITORING (SEPARATE FROM STORAGE) */}
          {/* =============================================================== */}
          <section className="rounded-2xl bg-white border border-gray-200 p-4 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-violet-600" />
                <h3 className="font-display text-sm sm:text-base font-bold text-gray-900">
                  B. Firestore Database Monitoring (Separate from Cloud Storage)
                </h3>
              </div>
              <span className="font-mono text-[11px] text-gray-500">
                Database ID: <strong className="text-gray-800">{audit.databaseId}</strong>
              </span>
            </div>

            {/* Live Firestore Document Totals + Cloud Monitoring Read/Write/Delete */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="rounded-xl bg-violet-50/60 border border-violet-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-violet-700">
                  Total Live Documents
                </p>
                <p className="font-mono text-2xl font-bold text-gray-900 mt-1 tabular-nums">
                  {audit.totalFirestoreDocuments.toLocaleString('en-IN')}
                </p>
                <p className="text-xs text-gray-600 mt-0.5">
                  Across {audit.firestoreCollections.length} collections (`getCountFromServer`)
                </p>
              </div>

              <div className="rounded-xl bg-gray-50 border border-gray-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  Measured Document Payload
                </p>
                <p className="font-mono text-xl font-bold text-gray-900 mt-1 tabular-nums">
                  {formatBytes(audit.measuredFirestoreBytes)}
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  Serialized UTF-8 size of active collections &amp; media docs
                </p>
              </div>

              <div className="rounded-xl bg-gray-50 border border-gray-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  Firestore Reads / Writes (24h)
                </p>
                {audit.cloudMonitoring?.cloudMonitoringAvailable && audit.cloudMonitoring.firestoreOps ? (
                  <>
                    <p className="font-mono text-lg font-bold text-gray-900 mt-1 tabular-nums">
                      {(audit.cloudMonitoring.firestoreOps.reads24h ?? 0).toLocaleString('en-IN')} R /{' '}
                      {(audit.cloudMonitoring.firestoreOps.writes24h ?? 0).toLocaleString('en-IN')} W
                    </p>
                    <p className="font-mono text-xs text-gray-500 mt-0.5 tabular-nums">
                      Deletes (24h): {(audit.cloudMonitoring.firestoreOps.deletes24h ?? 0).toLocaleString('en-IN')}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-bold text-amber-700 mt-1">
                      Data Temporarily Unavailable
                    </p>
                    <p className="text-[11px] text-gray-500 mt-0.5">
                      Requires Cloud Monitoring API
                    </p>
                  </>
                )}
              </div>

              <div className="rounded-xl bg-gray-50 border border-gray-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  Firestore Operations (30 Days)
                </p>
                {audit.cloudMonitoring?.cloudMonitoringAvailable && audit.cloudMonitoring.firestoreOps ? (
                  <>
                    <p className="font-mono text-lg font-bold text-gray-900 mt-1 tabular-nums">
                      {(audit.cloudMonitoring.firestoreOps.reads30d ?? 0).toLocaleString('en-IN')} R /{' '}
                      {(audit.cloudMonitoring.firestoreOps.writes30d ?? 0).toLocaleString('en-IN')} W
                    </p>
                    <p className="font-mono text-xs text-gray-500 mt-0.5 tabular-nums">
                      Deletes (30d): {(audit.cloudMonitoring.firestoreOps.deletes30d ?? 0).toLocaleString('en-IN')}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-bold text-amber-700 mt-1">
                      Data Temporarily Unavailable
                    </p>
                    <p className="text-[11px] text-gray-500 mt-0.5">
                      Not simulated — see setup note below
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* Honest Cloud Monitoring Status Banner when unavailable */}
            {(!audit.cloudMonitoring || !audit.cloudMonitoring.cloudMonitoringAvailable) && (
              <div className="rounded-xl bg-amber-50/70 border border-amber-200 p-4 space-y-2 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <Activity className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      Official Firestore Read / Write / Delete Operation Metrics: Data Temporarily Unavailable
                    </p>
                    <p className="mt-0.5 text-amber-800">
                      {audit.cloudMonitoringFetchError ||
                        audit.cloudMonitoring?.cloudMonitoringReason ||
                        'Google Cloud Monitoring API is not currently accessible from this runtime.'}
                    </p>
                  </div>
                </div>
                {audit.cloudMonitoring?.requiredSetup && audit.cloudMonitoring.requiredSetup.length > 0 && (
                  <ul className="list-disc pl-6 space-y-1 text-[11px] text-amber-900/90">
                    {audit.cloudMonitoring.requiredSetup.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Live Per-Collection Server Document Counts Table */}
            <div className="overflow-x-auto rounded-xl border border-gray-200">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200 text-gray-500 font-semibold uppercase tracking-wider text-[10px]">
                    <th className="px-3.5 py-2.5">Collection</th>
                    <th className="px-3.5 py-2.5">Firestore Path</th>
                    <th className="px-3.5 py-2.5 text-right">Live Document Count</th>
                    <th className="px-3.5 py-2.5 text-right">Measured Size</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {audit.firestoreCollections.map((col) => (
                    <tr key={col.collectionName} className="hover:bg-violet-50/30">
                      <td className="px-3.5 py-2 font-medium text-gray-900">{col.label}</td>
                      <td className="px-3.5 py-2 font-mono text-gray-500">/{col.collectionName}</td>
                      <td className="px-3.5 py-2 text-right font-mono font-semibold text-gray-900 tabular-nums">
                        {col.documentCount !== null ? (
                          col.documentCount.toLocaleString('en-IN')
                        ) : (
                          <span className="text-amber-600" title={col.error}>
                            Unavailable
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-2 text-right font-mono text-gray-600 tabular-nums">
                        {col.measuredBytes !== null ? formatBytes(col.measuredBytes) : 'Count only'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* =============================================================== */}
          {/* SECTION C: STORAGE CATEGORY ANALYTICS (7 EXACT CATEGORIES)      */}
          {/* =============================================================== */}
          <section className="rounded-2xl bg-white border border-gray-200 p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-violet-600" />
                <h3 className="font-display text-sm sm:text-base font-bold text-gray-900">
                  C. Storage Category Analytics
                </h3>
              </div>
              <span className="font-mono text-xs text-gray-600 tabular-nums">
                Total Categorized: <strong>{formatBytes(audit.combinedMediaBytes)}</strong> ({audit.combinedMediaFiles} files)
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {audit.categoryStats.map((cat) => (
                <div
                  key={cat.category}
                  className="rounded-xl bg-gray-50 border border-gray-200 p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs sm:text-sm font-semibold text-gray-900">
                      {cat.category}
                    </span>
                    <span className="font-mono text-xs font-bold text-violet-700 tabular-nums">
                      {formatBytes(cat.sizeBytes)} ({cat.percentage}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-white border border-gray-200 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${CATEGORY_COLORS[cat.category]}`}
                      style={{ width: `${cat.sizeBytes > 0 ? Math.max(3, cat.percentage) : 0}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-gray-500">
                    <span>{cat.fileCount.toLocaleString('en-IN')} file{cat.fileCount === 1 ? '' : 's'}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryFilter(cat.category);
                        setUnusedOnly(false);
                      }}
                      className="text-violet-700 hover:underline font-medium cursor-pointer"
                    >
                      Filter in File Manager
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* =============================================================== */}
          {/* SECTION D: STORAGE FILE MANAGER (PAGINATED, PREVIEW, SAFE DEL)  */}
          {/* =============================================================== */}
          <section className="rounded-2xl bg-white border border-gray-200 p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
              <div>
                <h3 className="font-display text-sm sm:text-base font-bold text-gray-900">
                  D. Storage File Manager
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Admin-only file inventory with preview, orphan detection, and explicit delete confirmation.
                </p>
              </div>
              {audit.unusedFileCount > 0 && (
                <button
                  type="button"
                  onClick={() => setUnusedOnly((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                    unusedOnly
                      ? 'bg-amber-600 text-white border-amber-600'
                      : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {audit.unusedFileCount} Unused File{audit.unusedFileCount === 1 ? '' : 's'} ({formatBytes(audit.unusedBytes)})
                </button>
              )}
            </div>

            {/* Search & Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="relative lg:col-span-2">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={fileSearch}
                  onChange={(e) => setFileSearch(e.target.value)}
                  placeholder="Search by file name, Student ID, App Ref, or path..."
                  className="w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 pl-9 pr-3 py-2 text-xs sm:text-sm text-gray-900 focus:outline-none"
                />
              </div>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3 py-2 text-xs sm:text-sm text-gray-900 focus:outline-none"
              >
                <option value="ALL">All Categories</option>
                {audit.categoryStats.map((c) => (
                  <option key={c.category} value={c.category}>
                    {c.category} ({c.fileCount})
                  </option>
                ))}
              </select>
              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3 py-2 text-xs sm:text-sm text-gray-900 focus:outline-none"
              >
                <option value="ALL">All Storage Backends</option>
                <option value="cloud_storage">Cloud Storage Bucket</option>
                <option value="firestore_private_media">Firestore Private Media</option>
                <option value="firestore_public_media">Firestore Public Media</option>
              </select>
            </div>

            {/* File Table */}
            <div className="overflow-x-auto rounded-xl border border-gray-200">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200 text-gray-500 font-semibold uppercase tracking-wider text-[10px]">
                    <th className="px-3.5 py-2.5">File Name</th>
                    <th className="px-3.5 py-2.5">Category</th>
                    <th className="px-3.5 py-2.5">Linked Student / Record</th>
                    <th className="px-3.5 py-2.5 text-right">Size</th>
                    <th className="px-3.5 py-2.5">Uploaded</th>
                    <th className="px-3.5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pagedFiles.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                        No files match the current filter.
                      </td>
                    </tr>
                  ) : (
                    pagedFiles.map((file) => (
                      <tr key={file.id} className="hover:bg-violet-50/30">
                        <td className="px-3.5 py-2.5 max-w-[240px]">
                          <div className="flex items-center gap-2 min-w-0">
                            {file.mimeType.startsWith('image/') ? (
                              <FileImage className="w-4 h-4 text-violet-600 shrink-0" />
                            ) : (
                              <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <p className="font-medium text-gray-900 truncate" title={file.fileName}>
                                {file.fileName}
                              </p>
                              <p className="font-mono text-[10px] text-gray-400 truncate" title={file.storagePath}>
                                {file.source === 'cloud_storage' ? 'GCS' : file.source === 'firestore_private_media' ? 'Private Media' : 'Public Media'} · {file.mimeType}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-violet-50 border border-violet-200 text-violet-800 text-[11px] font-medium">
                            {file.category}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 max-w-[220px]">
                          {file.isUnused ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold">
                              <AlertTriangle className="w-3 h-3" />
                              Unused / Unreferenced
                            </span>
                          ) : (
                            <div className="min-w-0">
                              <p className="text-gray-800 font-medium truncate" title={file.associatedLabel}>
                                {file.associatedLabel || 'Linked Record'}
                              </p>
                              {(file.associatedStudentId || file.associatedApplicationNumber) && (
                                <p className="font-mono text-[10px] text-violet-700 truncate">
                                  {file.associatedStudentId || file.associatedApplicationNumber}
                                </p>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-mono font-semibold text-gray-900 tabular-nums whitespace-nowrap">
                          {formatBytes(file.sizeBytes)}
                        </td>
                        <td className="px-3.5 py-2.5 text-gray-600 whitespace-nowrap">
                          {formatDateTimeIst(file.uploadedAtIso)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenPreview(file)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-gray-100 hover:bg-violet-100 text-gray-700 hover:text-violet-800 text-[11px] font-semibold cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              Preview
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteFile(file);
                                setDeleteAckText('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-[11px] font-semibold cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
              <span>
                Showing {filteredFiles.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1}–
                {Math.min(safePage * PAGE_SIZE, filteredFiles.length)} of {filteredFiles.length} file
                {filteredFiles.length === 1 ? '' : 's'}
              </span>
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Prev
                </button>
                <span className="font-mono px-2">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 disabled:opacity-40 cursor-pointer"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </section>
        </>
      )}

      {/* Preview Modal (Images & PDFs) */}
      {previewFile && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-gray-200 max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 border-b border-gray-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-gray-900 truncate">{previewFile.fileName}</p>
                <p className="text-[11px] text-gray-500 font-mono truncate">
                  {previewFile.category} · {formatBytes(previewFile.sizeBytes)} · {previewFile.storagePath}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewFile(null)}
                className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-auto flex-1 flex items-center justify-center bg-gray-50 min-h-[260px]">
              {previewLoading ? (
                <div className="flex items-center gap-2 text-xs text-gray-600">
                  <Loader2 className="w-4 h-4 animate-spin text-violet-600" />
                  Loading preview...
                </div>
              ) : previewError ? (
                <p className="text-xs text-red-600">{previewError}</p>
              ) : previewFile.mimeType === 'application/pdf' ? (
                <iframe
                  src={previewUrl}
                  title={previewFile.fileName}
                  className="w-full h-[60vh] rounded-xl border border-gray-200 bg-white"
                />
              ) : (
                <img
                  src={previewUrl}
                  alt={previewFile.fileName}
                  className="max-w-full max-h-[60vh] rounded-xl border border-gray-200 object-contain bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Explicit Admin Confirmation Modal Before Deletion */}
      {confirmDeleteFile && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-gray-200 max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-display text-sm sm:text-base font-bold text-gray-900">
                  Confirm Permanent File Deletion
                </h4>
                <p className="text-xs text-gray-600 mt-1">
                  This permanently removes <strong className="text-gray-900">{confirmDeleteFile.fileName}</strong> ({formatBytes(confirmDeleteFile.sizeBytes)}) from Firebase.
                </p>
              </div>
            </div>

            {confirmDeleteFile.isProtectedRecord && (
              <div className="rounded-xl bg-red-50 border border-red-200 p-3 space-y-2 text-xs text-red-800">
                <p className="font-semibold">
                  Protected Student / Official Document Warning
                </p>
                <p>
                  This file belongs to <strong>{confirmDeleteFile.associatedLabel || confirmDeleteFile.category}</strong>. Deleting student documents, ID cards, or payment receipts cannot be undone. Type <strong className="font-mono">DELETE</strong> below to explicitly confirm.
                </p>
                <input
                  type="text"
                  value={deleteAckText}
                  onChange={(e) => setDeleteAckText(e.target.value)}
                  placeholder="Type DELETE to confirm"
                  className="w-full rounded-lg bg-white border border-red-300 px-3 py-1.5 text-xs font-mono text-gray-900 focus:outline-none focus:border-red-500"
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setConfirmDeleteFile(null);
                  setDeleteAckText('');
                }}
                className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  deleting ||
                  (confirmDeleteFile.isProtectedRecord &&
                    deleteAckText.trim().toUpperCase() !== 'DELETE')
                }
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {deleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    Permanently Delete
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
