import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  getMetadata,
  list,
  ref,
  type StorageReference,
} from 'firebase/storage';
import {
  AdmissionApplication,
  BannerItem,
  BatchItem,
  CloudMonitoringResponse,
  FirestoreCollectionStat,
  GalleryItem,
  InstituteSettings,
  LiveStorageAuditResult,
  StorageCategory,
  StorageCategoryStat,
  StorageFileItem,
  StorageMetricsSnapshot,
  StudentRecord,
  TeacherBannerItem,
} from '../types';
import { getClientIstNow } from './attendanceUtils';
import { auth, db, storage } from './firebase';

const ALL_CATEGORIES: StorageCategory[] = [
  'Student Photos',
  'Admission Documents',
  'Student ID Cards',
  'Payment Receipts',
  'Batch Banners',
  'Gallery Images',
  'Other Files',
];

const MONITORED_FIRESTORE_COLLECTIONS: Array<{ name: string; label: string }> = [
  { name: 'students', label: 'Approved Students' },
  { name: 'applications', label: 'Admission Applications' },
  { name: 'payments', label: 'Fee Payments' },
  { name: 'batches', label: 'Batches' },
  { name: 'courses', label: 'Courses' },
  { name: 'fees', label: 'Fee Rules' },
  { name: 'attendance', label: 'Attendance Records' },
  { name: 'studentAttendancePublic', label: 'Public Attendance Ledgers' },
  { name: 'attendanceLookupIndex', label: 'Attendance Lookup Index' },
  { name: 'attendanceHolidays', label: 'Attendance Holidays' },
  { name: 'attendanceAuditLogs', label: 'Attendance Audit Logs' },
  { name: 'trackingIndex', label: 'Tracking Lookup Index' },
  { name: 'studentTrackingProfiles', label: 'Tracking Profiles' },
  { name: 'applicationStatus', label: 'Application Status Docs' },
  { name: 'banners', label: 'Homepage Banners' },
  { name: 'teacherBanners', label: 'Teacher Batch Banners' },
  { name: 'gallery', label: 'Gallery Photos' },
  { name: 'notices', label: 'Notices' },
  { name: 'teachers', label: 'Teachers' },
  { name: 'admins', label: 'Administrators' },
  { name: 'securityCodes', label: 'Security Code Locks' },
  { name: 'scanHistory', label: 'QR Scan History' },
  { name: 'feeAuditLogs', label: 'Fee Audit Logs' },
  { name: 'settings', label: 'Institute Settings' },
  { name: 'privateMedia', label: 'Firestore Private Media' },
  { name: 'publicMedia', label: 'Firestore Public Media' },
  { name: 'storageMetricsSnapshots', label: 'Storage History Snapshots' },
];

const CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes in-memory cache
let cachedAudit: { timestamp: number; result: LiveStorageAuditResult } | null = null;

export function clearStorageAuditCache(): void {
  cachedAudit = null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(3)} GB`;
}

export function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 MB';
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatGb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.000 GB';
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(3)} GB`;
}

function estimateBase64DataUrlBytes(dataUrl: string): number {
  if (!dataUrl || typeof dataUrl !== 'string') return 0;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return new TextEncoder().encode(dataUrl).length;
  const payload = dataUrl.slice(commaIdx + 1);
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

function estimateJsonUtf8Bytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return 0;
  }
}

function classifyByPathOrId(pathOrId: string): StorageCategory {
  const lower = pathOrId.toLowerCase();
  if (lower.includes('student_photo') || lower.includes('studentphoto')) {
    return 'Student Photos';
  }
  if (
    lower.includes('id_proof') ||
    lower.includes('marksheet') ||
    lower.includes('admission_doc') ||
    lower.includes('student_doc')
  ) {
    return 'Admission Documents';
  }
  if (lower.includes('id_card') || lower.includes('idcard')) {
    return 'Student ID Cards';
  }
  if (lower.includes('receipt') || lower.includes('payment_receipt') || lower.includes('rcpt')) {
    return 'Payment Receipts';
  }
  if (
    lower.includes('batch_banner') ||
    lower.includes('teacher_banner') ||
    lower.includes('banner')
  ) {
    return 'Batch Banners';
  }
  if (lower.includes('gallery')) {
    return 'Gallery Images';
  }
  return 'Other Files';
}

interface ReferenceContext {
  students: StudentRecord[];
  applications: AdmissionApplication[];
  batches: BatchItem[];
  banners: BannerItem[];
  teacherBanners: TeacherBannerItem[];
  gallery: GalleryItem[];
  settings: InstituteSettings;
}

interface ResolvedAssociation {
  category?: StorageCategory;
  studentId: string;
  applicationNumber: string;
  label: string;
  isProtected: boolean;
}

function buildReferenceLookup(ctx: ReferenceContext): Map<string, ResolvedAssociation> {
  const map = new Map<string, ResolvedAssociation>();

  const register = (key: string | undefined, assoc: ResolvedAssociation) => {
    if (!key) return;
    const trimmed = key.trim();
    if (!trimmed) return;
    map.set(trimmed, assoc);
    // Also index decoded path segment for Storage download URLs
    const match = trimmed.match(/\/o\/([^?]+)/);
    if (match?.[1]) {
      try {
        map.set(decodeURIComponent(match[1]), assoc);
      } catch {
        // Ignore decode failure
      }
    }
  };

  for (const stu of ctx.students) {
    const label = `${stu.studentName} (${stu.studentId})`;
    register(stu.photoMediaId, {
      category: 'Student Photos',
      studentId: stu.studentId,
      applicationNumber: stu.applicationNumber,
      label,
      isProtected: true,
    });
    register(stu.photoUrl, {
      category: 'Student Photos',
      studentId: stu.studentId,
      applicationNumber: stu.applicationNumber,
      label,
      isProtected: true,
    });
    register(stu.idProofMediaId, {
      category: 'Admission Documents',
      studentId: stu.studentId,
      applicationNumber: stu.applicationNumber,
      label: `${label} — ID Proof`,
      isProtected: true,
    });
    register(stu.idProofUrl, {
      category: 'Admission Documents',
      studentId: stu.studentId,
      applicationNumber: stu.applicationNumber,
      label: `${label} — ID Proof`,
      isProtected: true,
    });
    register(stu.marksheetMediaId, {
      category: 'Admission Documents',
      studentId: stu.studentId,
      applicationNumber: stu.applicationNumber,
      label: `${label} — Marksheet`,
      isProtected: true,
    });
    register(stu.marksheetUrl, {
      category: 'Admission Documents',
      studentId: stu.studentId,
      applicationNumber: stu.applicationNumber,
      label: `${label} — Marksheet`,
      isProtected: true,
    });
  }

  for (const app of ctx.applications) {
    const label = `${app.studentName} (${app.applicationNumber})`;
    const base = {
      studentId: app.studentId || '',
      applicationNumber: app.applicationNumber,
      isProtected: true,
    };
    if (app.photoMediaId && !map.has(app.photoMediaId)) {
      register(app.photoMediaId, { ...base, category: 'Student Photos', label });
    }
    if (app.photoUrl && !map.has(app.photoUrl)) {
      register(app.photoUrl, { ...base, category: 'Student Photos', label });
    }
    if (app.idProofMediaId && !map.has(app.idProofMediaId)) {
      register(app.idProofMediaId, {
        ...base,
        category: 'Admission Documents',
        label: `${label} — ID Proof`,
      });
    }
    if (app.idProofUrl && !map.has(app.idProofUrl)) {
      register(app.idProofUrl, {
        ...base,
        category: 'Admission Documents',
        label: `${label} — ID Proof`,
      });
    }
    if (app.marksheetMediaId && !map.has(app.marksheetMediaId)) {
      register(app.marksheetMediaId, {
        ...base,
        category: 'Admission Documents',
        label: `${label} — Marksheet`,
      });
    }
    if (app.marksheetUrl && !map.has(app.marksheetUrl)) {
      register(app.marksheetUrl, {
        ...base,
        category: 'Admission Documents',
        label: `${label} — Marksheet`,
      });
    }
  }

  for (const b of ctx.batches) {
    const label = `Batch: ${b.name}`;
    register(b.bannerMediaId, {
      category: 'Batch Banners',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
    register(b.bannerUrl, {
      category: 'Batch Banners',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
    register(b.logoMediaId, {
      category: 'Other Files',
      studentId: '',
      applicationNumber: '',
      label: `${label} Logo`,
      isProtected: false,
    });
    register(b.logoUrl, {
      category: 'Other Files',
      studentId: '',
      applicationNumber: '',
      label: `${label} Logo`,
      isProtected: false,
    });
  }

  for (const ban of ctx.banners) {
    const label = `Homepage Banner: ${ban.title}`;
    register(ban.mediaId, {
      category: 'Batch Banners',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
    register(ban.imageUrl, {
      category: 'Batch Banners',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
  }

  for (const tb of ctx.teacherBanners) {
    const label = `Teacher Banner: ${tb.title}`;
    register(tb.mediaId, {
      category: 'Batch Banners',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
    register(tb.imageUrl, {
      category: 'Batch Banners',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
  }

  for (const g of ctx.gallery) {
    const label = `Gallery: ${g.title}`;
    register(g.mediaId, {
      category: 'Gallery Images',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
    register(g.imageUrl, {
      category: 'Gallery Images',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
  }

  const settingsMediaPairs: Array<[string | undefined, string]> = [
    [ctx.settings.teacherPhotoMediaId, 'Teacher Profile Cutout'],
    [ctx.settings.teacherPhotoUrl, 'Teacher Profile Cutout'],
    [ctx.settings.teacherPhotoOriginalMediaId, 'Teacher Profile Original'],
    [ctx.settings.teacherPhotoOriginalUrl, 'Teacher Profile Original'],
    [ctx.settings.mainLogoMediaId, 'Institute Main Logo'],
    [ctx.settings.mainLogoUrl, 'Institute Main Logo'],
    [ctx.settings.appLogoMediaId, 'Institute App Logo'],
    [ctx.settings.appLogoUrl, 'Institute App Logo'],
    [ctx.settings.faviconMediaId, 'Website Favicon'],
    [ctx.settings.faviconUrl, 'Website Favicon'],
  ];
  for (const [key, label] of settingsMediaPairs) {
    register(key, {
      category: 'Other Files',
      studentId: '',
      applicationNumber: '',
      label,
      isProtected: false,
    });
  }

  return map;
}

/**
 * Recursively lists Firebase Cloud Storage items using paginated `list()` and reads ONLY
 * file metadata (`getMetadata()`) — never downloads file bytes.
 */
async function scanCloudStorageMetadata(
  refLookup: Map<string, ResolvedAssociation>
): Promise<{
  status: 'connected' | 'unavailable';
  error: string;
  files: StorageFileItem[];
  totalBytes: number;
}> {
  const collectedRefs: StorageReference[] = [];
  const visitedPrefixes = new Set<string>();
  const MAX_ITEMS = 600;
  const MAX_DEPTH = 4;

  const walkPrefix = async (prefixRef: StorageReference, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || collectedRefs.length >= MAX_ITEMS) return;
    if (visitedPrefixes.has(prefixRef.fullPath)) return;
    visitedPrefixes.add(prefixRef.fullPath);

    let pageToken: string | undefined;
    do {
      const page = await list(prefixRef, { maxResults: 100, pageToken });
      for (const item of page.items) {
        if (collectedRefs.length < MAX_ITEMS) {
          collectedRefs.push(item);
        }
      }
      for (const folder of page.prefixes) {
        if (collectedRefs.length < MAX_ITEMS) {
          await walkPrefix(folder, depth + 1);
        }
      }
      pageToken = page.nextPageToken;
    } while (pageToken && collectedRefs.length < MAX_ITEMS);
  };

  try {
    const rootRef = ref(storage, '');
    await Promise.race([
      walkPrefix(rootRef, 0),
      new Promise<never>((_, reject) =>
        window.setTimeout(
          () => reject(new Error('Cloud Storage metadata scan timed out after 12 seconds.')),
          12000
        )
      ),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? 'Unknown Storage error');
    return {
      status: 'unavailable',
      error: msg,
      files: [],
      totalBytes: 0,
    };
  }

  // Fetch metadata in small concurrent batches (metadata-only, zero file downloads)
  const files: StorageFileItem[] = [];
  let totalBytes = 0;
  const BATCH_SIZE = 15;

  for (let i = 0; i < collectedRefs.length; i += BATCH_SIZE) {
    const slice = collectedRefs.slice(i, i + BATCH_SIZE);
    const metaResults = await Promise.all(
      slice.map(async (itemRef) => {
        try {
          const meta = await getMetadata(itemRef);
          return { itemRef, meta };
        } catch {
          return null;
        }
      })
    );
    for (const entry of metaResults) {
      if (!entry) continue;
      const { itemRef, meta } = entry;
      const sizeBytes = Number(meta.size) || 0;
      totalBytes += sizeBytes;
      const assoc = refLookup.get(itemRef.fullPath);
      const inferredCategory = assoc?.category || classifyByPathOrId(itemRef.fullPath);
      const isProtected =
        assoc?.isProtected ||
        inferredCategory === 'Student Photos' ||
        inferredCategory === 'Admission Documents' ||
        inferredCategory === 'Student ID Cards' ||
        inferredCategory === 'Payment Receipts';

      files.push({
        id: `gcs:${itemRef.fullPath}`,
        source: 'cloud_storage',
        storagePath: itemRef.fullPath,
        fileName: meta.name || itemRef.name,
        mimeType: meta.contentType || 'application/octet-stream',
        sizeBytes,
        uploadedAtIso: meta.timeCreated || meta.updated || null,
        category: inferredCategory,
        associatedStudentId: assoc?.studentId || '',
        associatedApplicationNumber: assoc?.applicationNumber || '',
        associatedLabel: assoc?.label || '',
        isUnused: !assoc,
        isProtectedRecord: isProtected,
      });
    }
  }

  return { status: 'connected', error: '', files, totalBytes };
}

async function scanFirestoreMediaCollections(
  refLookup: Map<string, ResolvedAssociation>
): Promise<{
  files: StorageFileItem[];
  totalBinaryBytes: number;
  privateDocBytes: number;
  publicDocBytes: number;
}> {
  const [privSnap, pubSnap] = await Promise.all([
    getDocs(collection(db, 'privateMedia')).catch(() => null),
    getDocs(collection(db, 'publicMedia')).catch(() => null),
  ]);

  const files: StorageFileItem[] = [];
  let totalBinaryBytes = 0;
  let privateDocBytes = 0;
  let publicDocBytes = 0;

  const ingest = (
    snap: typeof privSnap,
    source: 'firestore_private_media' | 'firestore_public_media',
    colName: 'privateMedia' | 'publicMedia'
  ) => {
    if (!snap) return;
    for (const d of snap.docs) {
      const data = d.data() as {
        dataUrl?: string;
        mimeType?: string;
        fileName?: string;
        createdAt?: { toDate?: () => Date };
      };
      const rawDocBytes = estimateJsonUtf8Bytes(data);
      if (colName === 'privateMedia') privateDocBytes += rawDocBytes;
      else publicDocBytes += rawDocBytes;

      const binaryBytes = estimateBase64DataUrlBytes(data.dataUrl || '');
      totalBinaryBytes += binaryBytes;

      const assoc = refLookup.get(d.id);
      const category = assoc?.category || classifyByPathOrId(`${d.id} ${data.fileName || ''}`);
      const isProtected =
        assoc?.isProtected ||
        colName === 'privateMedia' ||
        category === 'Student Photos' ||
        category === 'Admission Documents' ||
        category === 'Student ID Cards' ||
        category === 'Payment Receipts';

      files.push({
        id: `${colName}:${d.id}`,
        source,
        storagePath: `${colName}/${d.id}`,
        fileName: data.fileName || d.id,
        mimeType: data.mimeType || 'image/jpeg',
        sizeBytes: binaryBytes,
        uploadedAtIso: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : null,
        category,
        associatedStudentId: assoc?.studentId || '',
        associatedApplicationNumber: assoc?.applicationNumber || '',
        associatedLabel: assoc?.label || '',
        isUnused: !assoc,
        isProtectedRecord: isProtected,
        previewDataUrl: data.dataUrl || '',
      });
    }
  };

  ingest(privSnap, 'firestore_private_media', 'privateMedia');
  ingest(pubSnap, 'firestore_public_media', 'publicMedia');

  return { files, totalBinaryBytes, privateDocBytes, publicDocBytes };
}

async function fetchBackendCloudMonitoring(): Promise<{
  data: CloudMonitoringResponse | null;
  error: string;
}> {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: 'Admin Firebase session required.' };
    }
    const idToken = await user.getIdToken();
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch('/api/admin/monitoring', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({}),
        signal: controller.signal,
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return {
          data: null,
          error: 'Backend monitoring endpoint returned a non-JSON response.',
        };
      }
      const json = (await res.json()) as CloudMonitoringResponse & { error?: string };
      if (!res.ok || !json.ok) {
        return {
          data: null,
          error: json.error || `Monitoring API returned HTTP ${res.status}`,
        };
      }
      return { data: json, error: '' };
    } finally {
      window.clearTimeout(timer);
    }
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : 'Unable to reach /api/admin/monitoring',
    };
  }
}

async function fetchAndSaveStorageSnapshot(snapshotInput: {
  cloudStorageBytes: number;
  cloudStorageFiles: number;
  firestoreMediaBytes: number;
  firestoreMediaFiles: number;
  totalMediaBytes: number;
  totalMediaFiles: number;
  totalFirestoreDocs: number;
}): Promise<StorageMetricsSnapshot[]> {
  const todayYmd = getClientIstNow().date;
  const docId = `snap_${todayYmd}`;

  try {
    await setDoc(doc(db, 'storageMetricsSnapshots', docId), {
      dateYmd: todayYmd,
      cloudStorageBytes: Math.max(0, Math.round(snapshotInput.cloudStorageBytes)),
      cloudStorageFiles: Math.max(0, Math.round(snapshotInput.cloudStorageFiles)),
      firestoreMediaBytes: Math.max(0, Math.round(snapshotInput.firestoreMediaBytes)),
      firestoreMediaFiles: Math.max(0, Math.round(snapshotInput.firestoreMediaFiles)),
      totalMediaBytes: Math.max(0, Math.round(snapshotInput.totalMediaBytes)),
      totalMediaFiles: Math.max(0, Math.round(snapshotInput.totalMediaFiles)),
      totalFirestoreDocs: Math.max(0, Math.round(snapshotInput.totalFirestoreDocs)),
      recordedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('[storage-monitor] Could not save daily usage snapshot:', err);
  }

  try {
    const snap = await getDocs(
      query(collection(db, 'storageMetricsSnapshots'), orderBy('dateYmd', 'desc'), limit(30))
    );
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        const recAt = data.recordedAt as { toDate?: () => Date } | undefined;
        return {
          id: d.id,
          dateYmd: String(data.dateYmd || ''),
          cloudStorageBytes: Number(data.cloudStorageBytes) || 0,
          cloudStorageFiles: Number(data.cloudStorageFiles) || 0,
          firestoreMediaBytes: Number(data.firestoreMediaBytes) || 0,
          firestoreMediaFiles: Number(data.firestoreMediaFiles) || 0,
          totalMediaBytes: Number(data.totalMediaBytes) || 0,
          totalMediaFiles: Number(data.totalMediaFiles) || 0,
          totalFirestoreDocs: Number(data.totalFirestoreDocs) || 0,
          recordedAtIso: recAt?.toDate ? recAt.toDate().toISOString() : new Date().toISOString(),
        };
      })
      .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.dateYmd))
      .sort((a, b) => a.dateYmd.localeCompare(b.dateYmd));
  } catch (err) {
    console.warn('[storage-monitor] Could not read usage snapshots:', err);
    return [];
  }
}

export async function runLiveStorageAndFirestoreAudit(
  ctx: ReferenceContext & {
    loadedCollectionsData?: Record<string, unknown[]>;
  },
  forceRefresh = false
): Promise<LiveStorageAuditResult> {
  if (!forceRefresh && cachedAudit && Date.now() - cachedAudit.timestamp < CACHE_TTL_MS) {
    return cachedAudit.result;
  }

  const refLookup = buildReferenceLookup(ctx);

  // Run all live metadata scans concurrently
  const [gcsScan, fsMediaScan, backendMonitoring, collectionCounts] = await Promise.all([
    scanCloudStorageMetadata(refLookup),
    scanFirestoreMediaCollections(refLookup),
    fetchBackendCloudMonitoring(),
    Promise.all(
      MONITORED_FIRESTORE_COLLECTIONS.map(async (col) => {
        try {
          const countSnap = await getCountFromServer(collection(db, col.name));
          return {
            collectionName: col.name,
            label: col.label,
            documentCount: countSnap.data().count,
            error: undefined,
          };
        } catch (err) {
          return {
            collectionName: col.name,
            label: col.label,
            documentCount: null,
            error: err instanceof Error ? err.message : 'Count unavailable',
          };
        }
      })
    ),
  ]);

  // Attach measured byte sizes for loaded collections + Firestore media collections
  const loadedData = ctx.loadedCollectionsData || {};
  let measuredFirestoreBytes = fsMediaScan.privateDocBytes + fsMediaScan.publicDocBytes;
  const firestoreCollections: FirestoreCollectionStat[] = collectionCounts.map((c) => {
    let measuredBytes: number | null = null;
    if (c.collectionName === 'privateMedia') {
      measuredBytes = fsMediaScan.privateDocBytes;
    } else if (c.collectionName === 'publicMedia') {
      measuredBytes = fsMediaScan.publicDocBytes;
    } else if (Array.isArray(loadedData[c.collectionName])) {
      measuredBytes = estimateJsonUtf8Bytes(loadedData[c.collectionName]);
      measuredFirestoreBytes += measuredBytes;
    }
    return {
      ...c,
      measuredBytes,
    };
  });

  const totalFirestoreDocuments = firestoreCollections.reduce(
    (sum, c) => sum + (c.documentCount ?? 0),
    0
  );

  // Combine Storage bucket + Firestore uploaded media files into unified catalog
  const allFiles: StorageFileItem[] = [...gcsScan.files, ...fsMediaScan.files].sort((a, b) => {
    const ta = a.uploadedAtIso ? Date.parse(a.uploadedAtIso) : 0;
    const tb = b.uploadedAtIso ? Date.parse(b.uploadedAtIso) : 0;
    return tb - ta;
  });

  const combinedMediaBytes = gcsScan.totalBytes + fsMediaScan.totalBinaryBytes;
  const combinedMediaFiles = allFiles.length;

  // Build exact 7-category analytics breakdown
  const catAccumulator = new Map<StorageCategory, { count: number; bytes: number }>();
  for (const cat of ALL_CATEGORIES) {
    catAccumulator.set(cat, { count: 0, bytes: 0 });
  }
  for (const file of allFiles) {
    const cur = catAccumulator.get(file.category) || { count: 0, bytes: 0 };
    cur.count += 1;
    cur.bytes += file.sizeBytes;
    catAccumulator.set(file.category, cur);
  }
  const categoryStats: StorageCategoryStat[] = ALL_CATEGORIES.map((cat) => {
    const cur = catAccumulator.get(cat) || { count: 0, bytes: 0 };
    return {
      category: cat,
      fileCount: cur.count,
      sizeBytes: cur.bytes,
      percentage:
        combinedMediaBytes > 0 ? Number(((cur.bytes / combinedMediaBytes) * 100).toFixed(1)) : 0,
    };
  });

  const unusedFiles = allFiles.filter((f) => f.isUnused);
  const unusedBytes = unusedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);

  const snapshots = await fetchAndSaveStorageSnapshot({
    cloudStorageBytes: gcsScan.totalBytes,
    cloudStorageFiles: gcsScan.files.length,
    firestoreMediaBytes: fsMediaScan.totalBinaryBytes,
    firestoreMediaFiles: fsMediaScan.files.length,
    totalMediaBytes: combinedMediaBytes,
    totalMediaFiles: combinedMediaFiles,
    totalFirestoreDocs: totalFirestoreDocuments,
  });

  const result: LiveStorageAuditResult = {
    syncedAtIso: new Date().toISOString(),
    projectId: backendMonitoring.data?.projectId || storage.app.options.projectId || '',
    databaseId: backendMonitoring.data?.databaseId || '(default)',
    storageBucket:
      backendMonitoring.data?.storageBucket || storage.app.options.storageBucket || '',
    cloudStorageStatus: gcsScan.status,
    cloudStorageError: gcsScan.error,
    cloudStorageTotalBytes: gcsScan.totalBytes,
    cloudStorageFileCount: gcsScan.files.length,
    firestoreMediaTotalBytes: fsMediaScan.totalBinaryBytes,
    firestoreMediaFileCount: fsMediaScan.files.length,
    combinedMediaBytes,
    combinedMediaFiles,
    verifiedCapacityBytes: backendMonitoring.data?.verifiedCapacityBytes ?? null,
    capacitySource: backendMonitoring.data?.capacitySource ?? null,
    categoryStats,
    files: allFiles,
    unusedFileCount: unusedFiles.length,
    unusedBytes,
    firestoreCollections,
    totalFirestoreDocuments,
    measuredFirestoreBytes,
    snapshots,
    cloudMonitoring: backendMonitoring.data,
    cloudMonitoringFetchError: backendMonitoring.error,
  };

  cachedAudit = { timestamp: Date.now(), result };
  return result;
}

export async function resolveStorageFilePreviewUrl(file: StorageFileItem): Promise<string> {
  if (file.previewDataUrl) return file.previewDataUrl;
  if (file.source === 'cloud_storage') {
    return getDownloadURL(ref(storage, file.storagePath));
  }
  return '';
}

/**
 * Deletes a single explicitly confirmed file. Never performs automatic deletion.
 */
export async function deleteManagedStorageFile(file: StorageFileItem): Promise<void> {
  if (file.source === 'cloud_storage') {
    await deleteObject(ref(storage, file.storagePath));
  } else if (file.source === 'firestore_private_media') {
    const docId = file.storagePath.replace(/^privateMedia\//, '');
    await deleteDoc(doc(db, 'privateMedia', docId));
  } else if (file.source === 'firestore_public_media') {
    const docId = file.storagePath.replace(/^publicMedia\//, '');
    await deleteDoc(doc(db, 'publicMedia', docId));
  }
  clearStorageAuditCache();
}
