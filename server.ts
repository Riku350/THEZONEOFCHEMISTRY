import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveServerPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) return envPort;
  return 3000;
}

const PORT = resolveServerPort();
const DIST_INDEX_PATH = path.resolve(__dirname, 'dist', 'index.html');
const IS_PRODUCTION =
  process.env.NODE_ENV === 'production' ||
  (process.env.NODE_ENV !== 'development' && fs.existsSync(DIST_INDEX_PATH));

const ATTENDANCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

// ---------------------------------------------------------------------------
// Sliding-Window Guard for Attendance Report Endpoints (In-Memory, TTL-bounded)
// Student Admission Tracking (/api/tracking/search) has NO rate-limit or OTP dependency.
// ---------------------------------------------------------------------------
const SEARCH_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const ATTENDANCE_SEARCH_MAX_ATTEMPTS = 30;
const ATTENDANCE_REPORT_MAX_ATTEMPTS = 60;

const searchBuckets = new Map<string, number[]>();

// ---------------------------------------------------------------------------
// Admin System Health & Sanitized Operational Error Telemetry (No Secrets/PII)
// ---------------------------------------------------------------------------
const SERVER_BOOT_TIME_MS = Date.now();
const MAX_RECENT_ERRORS = 30;

interface HealthErrorLogEntry {
  id: string;
  timestampIso: string;
  component: string;
  code: string;
  message: string;
  statusCode?: number;
}

interface HealthLastAttendanceInfo {
  type: 'ENTRY' | 'EXIT';
  studentId: string;
  studentName: string;
  batchTiming: string;
  attendanceDate: string;
  timestampIso: string;
  recordedBy: string;
}

const systemHealthState = {
  studentSearchApi: {
    totalRequests: 0,
    successCount: 0,
    errorCount: 0,
    rateLimitedCount: 0,
    lastSuccessAt: null as string | null,
    lastErrorAt: null as string | null,
    lastErrorMessage: '',
  },
  qrScanner: {
    status: 'idle' as 'active' | 'idle' | 'error',
    lastActiveAt: null as string | null,
    lastCameraFacing: 'environment',
    lastErrorMessage: '',
  },
  entryApi: {
    totalCount: 0,
    successCount: 0,
    errorCount: 0,
    lastSuccessAt: null as string | null,
    lastErrorAt: null as string | null,
    lastErrorMessage: '',
  },
  exitApi: {
    totalCount: 0,
    successCount: 0,
    errorCount: 0,
    lastSuccessAt: null as string | null,
    lastErrorAt: null as string | null,
    lastErrorMessage: '',
  },
  lastSuccessfulAttendance: null as HealthLastAttendanceInfo | null,
  recentErrors: [] as HealthErrorLogEntry[],
};

function sanitizeTelemetryMessage(raw: unknown): string {
  const str = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw ?? '');
  return str
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/key=[A-Za-z0-9_\-]+/gi, 'key=[REDACTED]')
    .replace(/\b(?:\+?91[\s-]?)?[6-9][0-9]{9}\b/g, '[MOBILE_REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL_REDACTED]')
    .slice(0, 260);
}

function recordSystemHealthError(
  component: string,
  code: string,
  rawMessage: unknown,
  statusCode?: number
): void {
  const entry: HealthErrorLogEntry = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestampIso: new Date().toISOString(),
    component: component.slice(0, 60),
    code: code.slice(0, 60),
    message: sanitizeTelemetryMessage(rawMessage) || 'Unknown error',
    statusCode,
  };
  systemHealthState.recentErrors.unshift(entry);
  if (systemHealthState.recentErrors.length > MAX_RECENT_ERRORS) {
    systemHealthState.recentErrors.length = MAX_RECENT_ERRORS;
  }
}

interface CachedBatchSummary {
  id: string;
  name: string;
  timing: string;
}
let publicBatchesCache: { fetchedAt: number; items: CachedBatchSummary[] } | null = null;

// ---------------------------------------------------------------------------
// Public Firebase Web Config (Read from firebase-applet-config.json;
// Firestore REST calls remain 100% subject to deployed firestore.rules)
// ---------------------------------------------------------------------------
interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig | null {
  const candidatePaths = [
    path.resolve(__dirname, 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ];
  for (const cfgPath of candidatePaths) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<FirebaseAppletConfig>;
      if (!parsed.projectId || !parsed.apiKey || parsed.projectId === 'remixed-project-id') {
        continue;
      }
      return {
        projectId: parsed.projectId,
        apiKey: parsed.apiKey,
        firestoreDatabaseId: parsed.firestoreDatabaseId || '(default)',
        storageBucket: parsed.storageBucket || `${parsed.projectId}.firebasestorage.app`,
      };
    } catch (err) {
      console.error(`[attendance-api] Failed to parse ${cfgPath}:`, err instanceof Error ? err.message : err);
    }
  }
  console.error('[attendance-api] firebase-applet-config.json not found or incomplete.');
  return null;
}

const FIREBASE_CONFIG = loadFirebaseAppletConfig();
if (FIREBASE_CONFIG) {
  console.info(
    `[attendance-api] Firebase Firestore configured (project=${FIREBASE_CONFIG.projectId}, db=${FIREBASE_CONFIG.firestoreDatabaseId})`
  );
}

function sha256HexServer(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function getCurrentIstInfo() {
  const now = new Date();
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(now);

  const yearStr = dateParts.find((p) => p.type === 'year')?.value || '2026';
  const monthStr = dateParts.find((p) => p.type === 'month')?.value || '01';
  const dayStr = dateParts.find((p) => p.type === 'day')?.value || '01';
  const weekdayShort = dateParts.find((p) => p.type === 'weekday')?.value || 'Mon';
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  const timeStr = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(now);

  return {
    date: `${yearStr}-${monthStr}-${dayStr}`,
    time: timeStr,
    iso: now.toISOString(),
    epochMs: now.getTime(),
    year: Number(yearStr),
    month: Number(monthStr),
    day: Number(dayStr),
    weekday: weekdayMap[weekdayShort] ?? 1,
    timezone: 'Asia/Kolkata',
  };
}

function stripInvisibleChars(str: string): string {
  return str.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
}

function normalizeIndianMobileServer(
  raw: unknown
): { ok: true; mobile10: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return {
      ok: false,
      error: 'Invalid Mobile Number. Please enter a valid 10-digit Indian mobile number.',
    };
  }
  const str = stripInvisibleChars(String(raw)).trim();
  if (!str) {
    return {
      ok: false,
      error: 'Invalid Mobile Number. Please enter a valid 10-digit Indian mobile number.',
    };
  }
  // Remove spaces, non-breaking spaces, hyphens, parentheses, dots
  let compact = str.replace(/[\s\-().]+/g, '');
  if (compact.startsWith('+')) {
    compact = compact.slice(1);
  }
  if (compact.startsWith('00')) {
    compact = compact.slice(2);
  }
  if (compact.startsWith('091') && compact.length >= 13) {
    compact = compact.slice(3);
  } else if (compact.startsWith('91') && (compact.length === 12 || (compact.length === 13 && compact[2] === '0'))) {
    compact = compact.slice(2);
  }
  if (compact.startsWith('0') && compact.length === 11) {
    compact = compact.slice(1);
  }

  if (!/^[6-9][0-9]{9}$/.test(compact)) {
    return {
      ok: false,
      error: 'Invalid Mobile Number. Please enter a valid 10-digit Indian mobile number (e.g., 6299475970 or +91 6299475970).',
    };
  }
  return { ok: true, mobile10: compact };
}

function buildIndianMobileQueryVariants(mobile10: string): string[] {
  const first5 = mobile10.slice(0, 5);
  const last5 = mobile10.slice(5);
  return Array.from(
    new Set([
      mobile10,
      `+91${mobile10}`,
      `+91 ${mobile10}`,
      `+91-${mobile10}`,
      `91${mobile10}`,
      `0${mobile10}`,
      `${first5} ${last5}`,
      `+91 ${first5} ${last5}`,
    ])
  );
}

function normalizeStudentIdServer(
  raw: unknown
): { ok: true; studentId: string } | { ok: false; isApplicationNumber?: boolean; error: string } {
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return {
      ok: false,
      error: 'Invalid Student ID. Please enter your Student ID (e.g., ZOC-2026-123456).',
    };
  }
  let cleaned = stripInvisibleChars(String(raw)).trim().toUpperCase().replace(/\s+/g, '');
  if (cleaned.startsWith('ZOC:')) {
    cleaned = cleaned.slice(4).trim();
  }
  if (!cleaned || cleaned.length < 4 || cleaned.length > 64 || !/^[A-Z0-9_\-]+$/.test(cleaned)) {
    return {
      ok: false,
      error: 'Invalid Student ID. Please enter your Student ID (e.g., ZOC-2026-123456).',
    };
  }
  // Explicitly reject Application Numbers (e.g., ZOC2026-37460) so they are never confused with Student IDs
  if (/^ZOC[0-9]{4}-[0-9]+$/.test(cleaned)) {
    return {
      ok: false,
      isApplicationNumber: true,
      error:
        'Invalid Student ID. You entered an Application Number — please enter your official Student ID (e.g., ZOC-2026-123456).',
    };
  }
  return { ok: true, studentId: cleaned };
}

function normalizeApplicationRefServer(
  raw: unknown
): { ok: true; applicationRef: string } | { ok: false; isStudentId?: boolean; error: string } {
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return {
      ok: false,
      error: 'Invalid Application Reference Number. Example: ZOC2026-37460.',
    };
  }
  let cleaned = stripInvisibleChars(String(raw)).trim().toUpperCase().replace(/\s+/g, '');
  if (cleaned.startsWith('ZOC:')) {
    cleaned = cleaned.slice(4).trim();
  }
  if (!cleaned || cleaned.length < 4 || cleaned.length > 64 || !/^[A-Z0-9_\-]+$/.test(cleaned)) {
    return {
      ok: false,
      error: 'Invalid Application Reference Number. Example: ZOC2026-37460.',
    };
  }
  if (/^ZOC-[0-9]{4}-[0-9]+$/.test(cleaned)) {
    return {
      ok: false,
      isStudentId: true,
      error:
        'You entered a Student ID — please switch to the Student ID tab or enter your Application Reference (e.g., ZOC2026-37460).',
    };
  }
  return { ok: true, applicationRef: cleaned };
}

interface SanitizedPublicTrackingRecord {
  applicationNumber: string;
  studentId: string;
  studentName: string;
  fatherName: string;
  studentClass: string;
  course: string;
  batch: string;
  batchName: string;
  batchTiming: string;
  academicSession: string;
  status: 'pending' | 'approved' | 'rejected';
  admissionStage:
    | 'Application Submitted'
    | 'Under Review'
    | 'Approved'
    | 'Rejected'
    | 'Student ID Generated';
  studentStatus: '' | 'active' | 'suspended';
  maskedMobile: string;
  photoUrl: string;
  photoDataUrl: string;
  remarks: string;
  submittedAt: string | null;
  updatedAt: string | null;
}

function sanitizePublicTrackingRecord(
  raw: Record<string, unknown>,
  fallbackMaskedMobile = ''
): SanitizedPublicTrackingRecord {
  const applicationNumber =
    typeof raw.applicationNumber === 'string' && raw.applicationNumber.trim().length > 0
      ? raw.applicationNumber.trim().toUpperCase().slice(0, 64)
      : '';
  const studentId =
    typeof raw.studentId === 'string' && raw.studentId.trim().length > 0
      ? raw.studentId.trim().toUpperCase().slice(0, 64)
      : '';
  const rawStatus = typeof raw.status === 'string' ? raw.status.toLowerCase() : 'pending';
  const status: 'pending' | 'approved' | 'rejected' =
    rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : 'pending';

  const validStages = new Set([
    'Application Submitted',
    'Under Review',
    'Approved',
    'Rejected',
    'Student ID Generated',
  ]);
  const rawStage = typeof raw.admissionStage === 'string' ? raw.admissionStage : '';
  const admissionStage = (
    validStages.has(rawStage)
      ? rawStage
      : status === 'rejected'
      ? 'Rejected'
      : status === 'approved'
      ? studentId
        ? 'Student ID Generated'
        : 'Approved'
      : 'Application Submitted'
  ) as SanitizedPublicTrackingRecord['admissionStage'];

  const rawStuStatus = typeof raw.studentStatus === 'string' ? raw.studentStatus : '';
  const studentStatus: '' | 'active' | 'suspended' =
    rawStuStatus === 'active' || rawStuStatus === 'suspended' ? rawStuStatus : '';

  const batchRaw =
    typeof raw.batch === 'string' && raw.batch.trim().length > 0
      ? raw.batch.trim().slice(0, 80)
      : 'Regular Batch';

  return {
    applicationNumber,
    studentId,
    studentName:
      typeof raw.studentName === 'string' && raw.studentName.trim().length > 0
        ? raw.studentName.trim().slice(0, 120)
        : 'Student',
    fatherName:
      typeof raw.fatherName === 'string' && raw.fatherName.trim().length > 0
        ? raw.fatherName.trim().slice(0, 120)
        : '—',
    studentClass:
      typeof raw.studentClass === 'string' && raw.studentClass.trim().length > 0
        ? raw.studentClass.trim().slice(0, 40)
        : '—',
    course:
      typeof raw.course === 'string' && raw.course.trim().length > 0
        ? raw.course.trim().slice(0, 100)
        : 'Chemistry',
    batch: batchRaw,
    batchName:
      typeof raw.batchName === 'string' && raw.batchName.trim().length > 0
        ? raw.batchName.trim().slice(0, 80)
        : batchRaw,
    batchTiming:
      typeof raw.batchTiming === 'string' && raw.batchTiming.trim().length > 0
        ? raw.batchTiming.trim().slice(0, 80)
        : batchRaw,
    academicSession:
      typeof raw.academicSession === 'string' && raw.academicSession.trim().length > 0
        ? raw.academicSession.trim().slice(0, 40)
        : '2026–2027',
    status,
    admissionStage,
    studentStatus,
    maskedMobile:
      typeof raw.maskedMobile === 'string' && raw.maskedMobile.trim().length > 0
        ? raw.maskedMobile.trim().slice(0, 20)
        : fallbackMaskedMobile || '******',
    photoUrl: typeof raw.photoUrl === 'string' ? raw.photoUrl.trim().slice(0, 2000) : '',
    photoDataUrl:
      typeof raw.photoDataUrl === 'string' && raw.photoDataUrl.startsWith('data:image/')
        ? raw.photoDataUrl.slice(0, 250000)
        : '',
    remarks: typeof raw.remarks === 'string' ? raw.remarks.trim().slice(0, 500) : '',
    submittedAt: typeof raw.submittedAt === 'string' ? raw.submittedAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

async function fetchPublicBatchesCached(): Promise<CachedBatchSummary[]> {
  if (publicBatchesCache && Date.now() - publicBatchesCache.fetchedAt < 60_000) {
    return publicBatchesCache.items;
  }
  if (!FIREBASE_CONFIG) return [];
  const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_CONFIG.projectId
  )}/databases/${dbId}/documents/batches?pageSize=100&key=${encodeURIComponent(
    FIREBASE_CONFIG.apiKey
  )}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return publicBatchesCache?.items || [];
    const json = (await res.json()) as {
      documents?: Array<{ name?: string; fields?: Record<string, FirestoreRestValue> }>;
    };
    const items: CachedBatchSummary[] = (Array.isArray(json.documents) ? json.documents : [])
      .map((d) => {
        const decoded = decodeFirestoreDocument(d);
        return {
          id: decoded.id,
          name: typeof decoded.data.name === 'string' ? decoded.data.name.trim() : '',
          timing: typeof decoded.data.timing === 'string' ? decoded.data.timing.trim() : '',
        };
      })
      .filter((b) => b.name || b.timing);
    publicBatchesCache = { fetchedAt: Date.now(), items };
    return items;
  } catch {
    return publicBatchesCache?.items || [];
  } finally {
    clearTimeout(timer);
  }
}

function enrichBatchDetails(
  record: SanitizedPublicTrackingRecord,
  batches: CachedBatchSummary[]
): SanitizedPublicTrackingRecord {
  const norm = record.batch.trim().toLowerCase();
  const matched = batches.find(
    (b) =>
      b.timing.toLowerCase() === norm ||
      b.name.toLowerCase() === norm ||
      b.id.toLowerCase() === norm
  );
  if (!matched) return record;
  return {
    ...record,
    batchName: matched.name || record.batchName,
    batchTiming: matched.timing || record.batchTiming,
  };
}

async function resolveTrackingProfileServer(params: {
  applicationNumber?: string;
  studentIdHint?: string;
  knownMobile10?: string;
  maskedMobile?: string;
}): Promise<SanitizedPublicTrackingRecord | null> {
  const appNo = params.applicationNumber
    ? sanitizeDocKeySegment(params.applicationNumber.trim().toUpperCase())
    : '';
  const stuId = params.studentIdHint
    ? sanitizeDocKeySegment(params.studentIdHint.trim().toUpperCase())
    : '';
  const mobile10 = params.knownMobile10 || '';
  const fallbackMask =
    params.maskedMobile || (mobile10.length === 10 ? `******${mobile10.slice(-4)}` : '******');

  // 1. Deterministic composite key (works immediately for ALL existing records when mobile is known)
  if (appNo && mobile10.length === 10) {
    const profKey = `prof_${sha256HexServer(`${appNo}:${mobile10}`)}`;
    const profDoc = await fetchFirestorePublicDoc('studentTrackingProfiles', profKey);
    if (profDoc.exists) {
      return sanitizePublicTrackingRecord(profDoc.data, fallbackMask);
    }
    const statusKey = sanitizeDocKeySegment(`${appNo}_${mobile10}`);
    const statusDoc = await fetchFirestorePublicDoc('applicationStatus', statusKey);
    if (statusDoc.exists) {
      return sanitizePublicTrackingRecord(statusDoc.data, fallbackMask);
    }
  }

  // 2. Deterministic Application Reference profile key (new + backfilled records)
  if (appNo) {
    const appKey = `app_${sha256HexServer(appNo)}`;
    const appProfDoc = await fetchFirestorePublicDoc('studentTrackingProfiles', appKey);
    if (appProfDoc.exists) {
      return sanitizePublicTrackingRecord(appProfDoc.data, fallbackMask);
    }
  }

  // 3. Deterministic Student ID profile key (new + backfilled approved records)
  if (stuId) {
    const stuKey = `stu_${sha256HexServer(stuId)}`;
    const stuProfDoc = await fetchFirestorePublicDoc('studentTrackingProfiles', stuKey);
    if (stuProfDoc.exists) {
      return sanitizePublicTrackingRecord(stuProfDoc.data, fallbackMask);
    }
  }

  // 4. Direct raw document key fallback (legacy manual documents if any)
  if (appNo) {
    const rawDoc = await fetchFirestorePublicDoc('studentTrackingProfiles', appNo);
    if (rawDoc.exists) {
      return sanitizePublicTrackingRecord(rawDoc.data, fallbackMask);
    }
  }

  // 5. Fallback to attendanceLookupIndex for approved students already backfilled into attendance index
  if (stuId) {
    const attIdKey = `attid_${sha256HexServer(stuId)}`;
    const attDoc = await fetchFirestorePublicDoc('attendanceLookupIndex', attIdKey);
    if (attDoc.exists && Array.isArray(attDoc.data.entries)) {
      const match = (attDoc.data.entries as Array<Record<string, unknown>>).find(
        (e) => typeof e?.studentId === 'string' && e.studentId.trim().toUpperCase() === stuId
      );
      if (match) {
        return sanitizePublicTrackingRecord(
          {
            applicationNumber: appNo || stuId,
            studentId: stuId,
            studentName: match.studentName,
            fatherName: match.fatherName,
            studentClass: match.studentClass,
            course: match.course,
            batch: match.batch,
            academicSession: '2026–2027',
            status: 'approved',
            admissionStage: 'Student ID Generated',
            studentStatus: 'active',
            maskedMobile: match.maskedMobile || fallbackMask,
            photoUrl: match.photoUrl || '',
            photoDataUrl: match.photoDataUrl || '',
          },
          fallbackMask
        );
      }
    }
  }

  return null;
}

/**
 * Converts an authoritative Firestore `students` document into a strictly sanitized
 * public tracking DTO. Never exposes private PII (raw mobile, address, parent phones,
 * fees, payment details) or ID card credentials (securityCode, qrToken).
 */
function mapStudentDocToPublicTrackingRecord(
  docId: string,
  data: Record<string, unknown>,
  fallbackMaskedMobile = ''
): SanitizedPublicTrackingRecord {
  const sid =
    typeof data.studentId === 'string' && data.studentId.trim().length > 0
      ? data.studentId.trim().toUpperCase()
      : docId.trim().toUpperCase();
  const appNo =
    typeof data.applicationNumber === 'string' && data.applicationNumber.trim().length > 0
      ? data.applicationNumber.trim().toUpperCase()
      : sid;
  const rawMob =
    typeof data.studentMobile === 'string' || typeof data.studentMobile === 'number'
      ? normalizeIndianMobileServer(data.studentMobile)
      : { ok: false as const, error: '' };
  const masked = rawMob.ok
    ? `******${rawMob.mobile10.slice(-4)}`
    : fallbackMaskedMobile || '******';

  return sanitizePublicTrackingRecord(
    {
      applicationNumber: appNo,
      studentId: sid,
      studentName: data.studentName,
      fatherName: data.fatherName,
      studentClass: data.studentClass,
      course: data.course,
      batch: data.batch,
      academicSession: data.academicSession || '2026–2027',
      status: 'approved',
      admissionStage: sid ? 'Student ID Generated' : 'Approved',
      studentStatus: data.status === 'suspended' ? 'suspended' : 'active',
      maskedMobile: masked,
      photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : '',
      photoDataUrl: '',
      remarks: '',
      submittedAt: typeof data.approvedAt === 'string' ? data.approvedAt : null,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
    },
    masked
  );
}

/**
 * Simple, secure, parameterized lookup directly against the Firestore `students` collection.
 * Uses an authorized Bearer token (caller's staff ID token or server IAM token when granted).
 * Never loosens `firestore.rules`: if the caller is unauthenticated and server IAM is not granted
 * (e.g. Starter Tier), gracefully returns `[]` so the route resolves from the rules-protected
 * SHA-256 public projection collections without ever exposing raw student PII or ID card secrets.
 */
async function queryStudentsCollectionServer(params: {
  mode: 'mobile' | 'studentId' | 'applicationRef';
  mobile10?: string;
  studentId?: string;
  applicationRef?: string;
  authHeader?: string;
}): Promise<SanitizedPublicTrackingRecord[]> {
  if (!FIREBASE_CONFIG) return [];

  let bearerToken: string | null = null;
  if (params.authHeader && params.authHeader.startsWith('Bearer ')) {
    const candidate = params.authHeader.slice('Bearer '.length).trim();
    if (candidate.length >= 20) {
      bearerToken = candidate;
    }
  }
  if (!bearerToken) {
    bearerToken = await fetchGcpMetadataAccessToken();
  }
  if (!bearerToken) return [];

  const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
  const baseDocsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_CONFIG.projectId
  )}/databases/${dbId}/documents`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${bearerToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  const results = new Map<string, SanitizedPublicTrackingRecord>();

  const runStructuredStudentsQuery = async (structuredQuery: Record<string, unknown>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`${baseDocsUrl}:runQuery`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ structuredQuery }),
        signal: controller.signal,
      });
      if (!res.ok) return;
      const rows = (await res.json()) as Array<{
        document?: { name?: string; fields?: Record<string, FirestoreRestValue> };
      }>;
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (!row?.document) continue;
        const decoded = decodeFirestoreDocument(row.document);
        const mapped = mapStudentDocToPublicTrackingRecord(
          decoded.id,
          decoded.data,
          params.mobile10 ? `******${params.mobile10.slice(-4)}` : '******'
        );
        results.set(mapped.studentId || mapped.applicationNumber || decoded.id, mapped);
      }
    } catch {
      // Non-fatal: fallback to rules-protected tracking projections
    } finally {
      clearTimeout(timer);
    }
  };

  if (params.mode === 'studentId' && params.studentId) {
    const safeId = sanitizeDocKeySegment(params.studentId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${baseDocsUrl}/students/${encodeURIComponent(safeId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${bearerToken}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.ok) {
        const json = (await res.json()) as {
          name?: string;
          fields?: Record<string, FirestoreRestValue>;
        };
        const decoded = decodeFirestoreDocument(json);
        const mapped = mapStudentDocToPublicTrackingRecord(decoded.id, decoded.data);
        results.set(mapped.studentId || decoded.id, mapped);
      }
    } catch {
      // Non-fatal fallback
    } finally {
      clearTimeout(timer);
    }
    return Array.from(results.values());
  }

  if (params.mode === 'applicationRef' && params.applicationRef) {
    await runStructuredStudentsQuery({
      from: [{ collectionId: 'students' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'applicationNumber' },
          op: 'EQUAL',
          value: { stringValue: params.applicationRef },
        },
      },
      limit: 5,
    });
    return Array.from(results.values());
  }

  if (params.mode === 'mobile' && params.mobile10) {
    const variants = buildIndianMobileQueryVariants(params.mobile10);
    const arrayValues = variants.map((v) => ({ stringValue: v }));

    await Promise.all([
      runStructuredStudentsQuery({
        from: [{ collectionId: 'students' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'studentMobile' },
            op: 'IN',
            value: { arrayValue: { values: arrayValues } },
          },
        },
        limit: 10,
      }),
      runStructuredStudentsQuery({
        from: [{ collectionId: 'students' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'studentWhatsapp' },
            op: 'IN',
            value: { arrayValue: { values: arrayValues } },
          },
        },
        limit: 10,
      }),
    ]);

    // Legacy numeric mobile field support (if an older record stored studentMobile as integer)
    if (results.size === 0) {
      await runStructuredStudentsQuery({
        from: [{ collectionId: 'students' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'studentMobile' },
            op: 'EQUAL',
            value: { integerValue: params.mobile10 },
          },
        },
        limit: 10,
      });
    }
  }

  return Array.from(results.values());
}

const OWNER_ADMIN_EMAIL_SERVER = 'rikudatabackup@gmail.com';

async function verifyAdminBearerToken(
  authHeader: string | undefined
): Promise<
  | { ok: true; uid: string; email: string; idToken: string }
  | { ok: false; status: number; error: string }
> {
  if (!FIREBASE_CONFIG) {
    return { ok: false, status: 503, error: 'Firebase configuration missing on server.' };
  }
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Admin authorization token is required.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || idToken.length < 20) {
    return { ok: false, status: 401, error: 'Invalid authorization token.' };
  }

  // 1. Verify Firebase ID token via Identity Toolkit REST API (works on all tiers without IAM keys)
  const lookupUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
    FIREBASE_CONFIG.apiKey
  )}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(lookupUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ idToken }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: 401, error: 'Invalid or expired Firebase session token.' };
    }
    const json = (await res.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = Array.isArray(json.users) ? json.users[0] : null;
    if (!user?.localId || !user.email || !user.emailVerified) {
      return { ok: false, status: 403, error: 'Verified admin email is required.' };
    }

    if (user.email.toLowerCase() === OWNER_ADMIN_EMAIL_SERVER.toLowerCase()) {
      return { ok: true, uid: user.localId, email: user.email, idToken };
    }

    // 2. Check /admins/{uid} in Firestore using the caller's own Firebase ID token (subject to firestore.rules)
    const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
    const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_CONFIG.projectId
    )}/databases/${dbId}/documents/admins/${encodeURIComponent(user.localId)}`;
    const adminRes = await fetch(adminDocUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (adminRes.ok) {
      return { ok: true, uid: user.localId, email: user.email, idToken };
    }
    return { ok: false, status: 403, error: 'Administrator privileges are required.' };
  } catch (err) {
    console.error('[admin-auth] Token verification error:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Authentication verification temporarily unavailable.' };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyStaffBearerToken(
  authHeader: string | undefined
): Promise<
  | { ok: true; uid: string; email: string; role: 'admin' | 'teacher'; idToken: string }
  | { ok: false; status: number; error: string }
> {
  if (!FIREBASE_CONFIG) {
    return { ok: false, status: 503, error: 'Firebase configuration missing on server.' };
  }
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Authorized Admin or Teacher login is required.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || idToken.length < 20) {
    return { ok: false, status: 401, error: 'Invalid authorization token.' };
  }

  const lookupUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
    FIREBASE_CONFIG.apiKey
  )}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(lookupUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ idToken }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: 401, error: 'Invalid or expired Firebase session token.' };
    }
    const json = (await res.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = Array.isArray(json.users) ? json.users[0] : null;
    if (!user?.localId || !user.email || !user.emailVerified) {
      return { ok: false, status: 403, error: 'Verified Admin or Teacher account is required.' };
    }

    const lowerEmail = user.email.toLowerCase();
    if (lowerEmail === OWNER_ADMIN_EMAIL_SERVER.toLowerCase()) {
      return { ok: true, uid: user.localId, email: user.email, role: 'admin', idToken };
    }

    const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
    const baseDocsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_CONFIG.projectId
    )}/databases/${dbId}/documents`;

    // 1. Check /admins/{uid}
    const adminRes = await fetch(`${baseDocsUrl}/admins/${encodeURIComponent(user.localId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (adminRes.ok) {
      return { ok: true, uid: user.localId, email: user.email, role: 'admin', idToken };
    }

    // 2. Check active teacher in /teachers/{uid} or /teachers/t_{normalizedEmail}
    const teacherEmailDocId = `t_${lowerEmail.replace(/[^a-z0-9]/g, '_').slice(0, 100)}`;
    const candidateTeacherIds = [user.localId, teacherEmailDocId];
    for (const tid of candidateTeacherIds) {
      const tRes = await fetch(`${baseDocsUrl}/teachers/${encodeURIComponent(tid)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${idToken}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (tRes.ok) {
        const tJson = (await tRes.json()) as {
          name?: string;
          fields?: Record<string, FirestoreRestValue>;
        };
        const decoded = decodeFirestoreDocument(tJson);
        if (decoded.data.active === true) {
          return { ok: true, uid: user.localId, email: user.email, role: 'teacher', idToken };
        }
      }
    }

    return {
      ok: false,
      status: 403,
      error: 'Student ID Card access is restricted strictly to authorized Admins and Teachers.',
    };
  } catch (err) {
    console.error('[staff-auth] Token verification error:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Authentication verification temporarily unavailable.' };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGcpMetadataAccessToken(): Promise<string | null> {
  if (process.env.GCP_MONITORING_ACCESS_TOKEN && process.env.GCP_MONITORING_ACCESS_TOKEN.trim().length > 20) {
    return process.env.GCP_MONITORING_ACCESS_TOKEN.trim();
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        method: 'GET',
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal,
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string };
    return typeof json.access_token === 'string' && json.access_token.length > 10
      ? json.access_token
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface CloudMonitoringSeriesPoint {
  interval?: { endTime?: string; startTime?: string };
  value?: { int64Value?: string; doubleValue?: number };
}

async function queryCloudMonitoringMetric(params: {
  projectId: string;
  accessToken: string;
  metricType: string;
  startTimeIso: string;
  endTimeIso: string;
  alignmentPeriodSeconds: number;
  aligner: 'ALIGN_SUM' | 'ALIGN_MEAN';
  extraFilter?: string;
}): Promise<{
  ok: true;
  total: number;
  latest: number | null;
  dailySeries: Array<{ date: string; value: number }>;
} | { ok: false; status: number; message: string }> {
  const filterParts = [`metric.type="${params.metricType}"`];
  if (params.extraFilter) filterParts.push(params.extraFilter);
  const qs = new URLSearchParams({
    filter: filterParts.join(' AND '),
    'interval.startTime': params.startTimeIso,
    'interval.endTime': params.endTimeIso,
    'aggregation.alignmentPeriod': `${params.alignmentPeriodSeconds}s`,
    'aggregation.perSeriesAligner': params.aligner,
    'aggregation.crossSeriesReducer': 'REDUCE_SUM',
  });
  const url = `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(
    params.projectId
  )}/timeSeries?${qs.toString()}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        message: errBody.slice(0, 240) || `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as {
      timeSeries?: Array<{ points?: CloudMonitoringSeriesPoint[] }>;
    };
    const seriesList = Array.isArray(json.timeSeries) ? json.timeSeries : [];
    const byDate = new Map<string, number>();
    let total = 0;
    let latest: number | null = null;
    let latestMs = -1;

    for (const s of seriesList) {
      const points = Array.isArray(s.points) ? s.points : [];
      for (const p of points) {
        const rawNum =
          p.value?.int64Value !== undefined
            ? Number(p.value.int64Value)
            : p.value?.doubleValue !== undefined
            ? Number(p.value.doubleValue)
            : 0;
        const val = Number.isFinite(rawNum) ? rawNum : 0;
        total += val;
        const endIso = p.interval?.endTime || '';
        const endMs = endIso ? Date.parse(endIso) : 0;
        if (endMs >= latestMs) {
          latestMs = endMs;
          latest = val;
        }
        if (endIso) {
          const dayKey = endIso.slice(0, 10);
          byDate.set(dayKey, (byDate.get(dayKey) || 0) + val);
        }
      }
    }

    const dailySeries = Array.from(byDate.entries())
      .map(([date, value]) => ({ date, value: Math.round(value) }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return { ok: true, total: Math.round(total), latest: latest !== null ? Math.round(latest) : null, dailySeries };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      message: err instanceof Error ? err.message : 'Monitoring API request failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseQuotaUnitToBytes(value: number, unitRaw: string): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  // Ignore GCP unlimited quota sentinels (e.g. -1 or 2^63-1 / >= 1e17)
  if (value >= 1e17) return null;
  const u = (unitRaw || '').toLowerCase();
  if (u.includes('gib') || u.includes('giby')) return Math.round(value * 1024 * 1024 * 1024);
  if (u.includes('gb') || u.includes('gby')) return Math.round(value * 1000 * 1000 * 1000);
  if (u.includes('mib') || u.includes('miby')) return Math.round(value * 1024 * 1024);
  if (u.includes('mb') || u.includes('mby')) return Math.round(value * 1000 * 1000);
  if (u.includes('kib') || u.includes('kiby')) return Math.round(value * 1024);
  if (u.includes('kb') || u.includes('kby')) return Math.round(value * 1000);
  if (u === 'by' || u === 'byte' || u === 'bytes' || u.includes('by/')) return Math.round(value);
  return null;
}

/**
 * Automatically retrieves verified Firebase Storage quota capacity from official
 * Google Cloud Monitoring Quota API and Google Cloud Service Usage Consumer Quota API.
 * Returns null if no finite verified capacity is available (e.g. pay-as-you-go unlimited
 * quota or Monitoring/Service Usage APIs unavailable). Never hardcodes or invents a limit.
 */
async function queryVerifiedStorageQuotaFromGoogleCloud(
  projectId: string,
  accessToken: string
): Promise<{ verifiedCapacityBytes: number | null; capacitySource: string | null }> {
  // 1. Attempt Google Cloud Monitoring Quota Limit timeSeries (serviceruntime.googleapis.com/quota/limit)
  const now = new Date();
  const endIso = now.toISOString();
  const startIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

  for (const serviceName of ['firebasestorage.googleapis.com', 'storage.googleapis.com']) {
    const qs = new URLSearchParams({
      filter: `metric.type="serviceruntime.googleapis.com/quota/limit" AND resource.type="consumer_quota" AND resource.labels.service="${serviceName}"`,
      'interval.startTime': startIso,
      'interval.endTime': endIso,
    });
    const url = `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(
      projectId
    )}/timeSeries?${qs.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.ok) {
        const json = (await res.json()) as {
          timeSeries?: Array<{
            metric?: { labels?: Record<string, string> };
            unit?: string;
            points?: CloudMonitoringSeriesPoint[];
          }>;
        };
        const seriesList = Array.isArray(json.timeSeries) ? json.timeSeries : [];
        for (const s of seriesList) {
          const quotaMetric = (s.metric?.labels?.quota_metric || '').toLowerCase();
          const limitName = (s.metric?.labels?.limit_name || '').toLowerCase();
          const unit = (s.unit || '').toLowerCase();
          const isStorageCapacityMetric =
            (quotaMetric.includes('storage') || limitName.includes('storage')) &&
            (quotaMetric.includes('byte') ||
              limitName.includes('byte') ||
              limitName.includes('gb') ||
              unit.includes('by'));
          if (!isStorageCapacityMetric) continue;

          const latestPoint = Array.isArray(s.points) ? s.points[0] : undefined;
          const rawVal =
            latestPoint?.value?.int64Value !== undefined
              ? Number(latestPoint.value.int64Value)
              : latestPoint?.value?.doubleValue !== undefined
              ? Number(latestPoint.value.doubleValue)
              : NaN;
          const bytes = parseQuotaUnitToBytes(rawVal, unit || (limitName.includes('gb') ? 'gb' : 'by'));
          if (bytes && bytes > 0) {
            return {
              verifiedCapacityBytes: bytes,
              capacitySource: `Google Cloud Monitoring Quota API (${serviceName})`,
            };
          }
        }
      }
    } catch {
      // Fall through to Service Usage Quota API
    } finally {
      clearTimeout(timer);
    }
  }

  // 2. Attempt Google Cloud Service Usage Consumer Quota API (v1beta1)
  for (const serviceName of ['firebasestorage.googleapis.com', 'storage.googleapis.com']) {
    const url = `https://serviceusage.googleapis.com/v1beta1/projects/${encodeURIComponent(
      projectId
    )}/services/${encodeURIComponent(serviceName)}/consumerQuotaMetrics`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        metrics?: Array<{
          metric?: string;
          displayName?: string;
          unit?: string;
          consumerQuotaLimits?: Array<{
            metric?: string;
            unit?: string;
            quotaBuckets?: Array<{
              effectiveLimit?: string | number;
              defaultLimit?: string | number;
            }>;
          }>;
        }>;
      };
      const metrics = Array.isArray(json.metrics) ? json.metrics : [];
      for (const m of metrics) {
        const mName = `${m.metric || ''} ${m.displayName || ''}`.toLowerCase();
        const isStorageCapacity =
          (mName.includes('storage') || mName.includes('stored')) &&
          (mName.includes('byte') || mName.includes('gb') || (m.unit || '').toLowerCase().includes('by'));
        if (!isStorageCapacity) continue;

        const limits = Array.isArray(m.consumerQuotaLimits) ? m.consumerQuotaLimits : [];
        for (const lim of limits) {
          const limUnit = lim.unit || m.unit || '';
          const buckets = Array.isArray(lim.quotaBuckets) ? lim.quotaBuckets : [];
          for (const bucket of buckets) {
            const rawLim = Number(bucket.effectiveLimit ?? bucket.defaultLimit ?? NaN);
            const bytes = parseQuotaUnitToBytes(rawLim, limUnit);
            if (bytes && bytes > 0) {
              return {
                verifiedCapacityBytes: bytes,
                capacitySource: `Google Cloud Service Usage Quota API (${serviceName})`,
              };
            }
          }
        }
      }
    } catch {
      // Ignore and try next service
    } finally {
      clearTimeout(timer);
    }
  }

  return { verifiedCapacityBytes: null, capacitySource: null };
}

function sanitizeDocKeySegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 120);
}

function signAttendanceReportToken(studentId: string, mobile10: string): string {
  const legacyPairHash = sha256HexServer(`${studentId}:${mobile10}`);
  const exp = Date.now() + 15 * 60 * 1000;
  const payload = `${studentId}.${legacyPairHash}.${exp}`;
  const sig = crypto.createHmac('sha256', ATTENDANCE_SIGNING_KEY).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyAttendanceReportToken(
  token: string,
  expectedStudentId: string
): { legacyPairHash: string } | null {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [stuId, legacyPairHash, expStr, sigHex] = parts;
  if (
    stuId !== expectedStudentId ||
    !/^[a-f0-9]{64}$/.test(legacyPairHash) ||
    !/^[0-9]+$/.test(expStr) ||
    !/^[a-f0-9]{64}$/.test(sigHex)
  ) {
    return null;
  }
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return null;
  const payload = `${stuId}.${legacyPairHash}.${expStr}`;
  const expectedSig = crypto.createHmac('sha256', ATTENDANCE_SIGNING_KEY).update(payload).digest('hex');
  const matches = crypto.timingSafeEqual(
    Buffer.from(expectedSig, 'hex'),
    Buffer.from(sigHex, 'hex')
  );
  return matches ? { legacyPairHash } : null;
}

// Firestore REST JSON Value Decoder
type FirestoreRestValue = {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  nullValue?: null;
  timestampValue?: string;
  arrayValue?: { values?: FirestoreRestValue[] };
  mapValue?: { fields?: Record<string, FirestoreRestValue> };
};

function decodeFirestoreValue(val: FirestoreRestValue | undefined): unknown {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue ?? '';
  if ('integerValue' in val) return Number(val.integerValue ?? 0);
  if ('doubleValue' in val) return Number(val.doubleValue ?? 0);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue ?? null;
  if ('arrayValue' in val) {
    const items = val.arrayValue?.values;
    return Array.isArray(items) ? items.map((v) => decodeFirestoreValue(v)) : [];
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields;
    if (!fields || typeof fields !== 'object') return {};
    const obj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      obj[k] = decodeFirestoreValue(v);
    }
    return obj;
  }
  return null;
}

function decodeFirestoreDocument(docJson: {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
}): { id: string; data: Record<string, unknown> } {
  const name = typeof docJson.name === 'string' ? docJson.name : '';
  const id = name.split('/').pop() || '';
  const data: Record<string, unknown> = {};
  if (docJson.fields && typeof docJson.fields === 'object') {
    for (const [k, v] of Object.entries(docJson.fields)) {
      data[k] = decodeFirestoreValue(v);
    }
  }
  return { id, data };
}

class FirestoreUpstreamError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

async function fetchFirestorePublicDoc(
  collectionName: string,
  docId: string
): Promise<{ exists: true; id: string; data: Record<string, unknown> } | { exists: false }> {
  if (!FIREBASE_CONFIG) {
    throw new FirestoreUpstreamError('Firebase configuration is missing on the server.', 503);
  }
  const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_CONFIG.projectId
  )}/databases/${dbId}/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(
    docId
  )}?key=${encodeURIComponent(FIREBASE_CONFIG.apiKey)}`;

  const maxAttempts = 2;
  let lastError: FirestoreUpstreamError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.status === 404) {
        return { exists: false };
      }
      if (!res.ok) {
        const status = res.status >= 500 ? 503 : res.status;
        lastError = new FirestoreUpstreamError(
          `Firestore read failed for ${collectionName} (HTTP ${res.status}).`,
          status
        );
        if (res.status >= 500 && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        throw lastError;
      }
      const json = (await res.json()) as {
        name?: string;
        fields?: Record<string, FirestoreRestValue>;
      };
      const decoded = decodeFirestoreDocument(json);
      return { exists: true, id: decoded.id, data: decoded.data };
    } catch (err) {
      if (err instanceof FirestoreUpstreamError) {
        if (err.status < 500 || attempt >= maxAttempts) throw err;
        lastError = err;
      } else {
        lastError = new FirestoreUpstreamError('Unable to reach Firebase Firestore right now.', 503);
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        throw lastError;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || new FirestoreUpstreamError('Unable to reach Firebase Firestore right now.', 503);
}

async function fetchFirestorePublicHolidays(): Promise<
  Array<{
    id: string;
    date: string;
    title: string;
    batchId: string;
    dayType: 'Holiday' | 'NotScheduled';
  }>
> {
  if (!FIREBASE_CONFIG) return [];
  const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_CONFIG.projectId
  )}/databases/${dbId}/documents/attendanceHolidays?pageSize=200&key=${encodeURIComponent(
    FIREBASE_CONFIG.apiKey
  )}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      documents?: Array<{ name?: string; fields?: Record<string, FirestoreRestValue> }>;
    };
    if (!Array.isArray(json.documents)) return [];
    return json.documents
      .map((d) => {
        const { id, data } = decodeFirestoreDocument(d);
        return {
          id,
          date: typeof data.date === 'string' ? data.date : '',
          title: typeof data.title === 'string' ? data.title : 'Holiday',
          batchId: typeof data.batchId === 'string' ? data.batchId : 'ALL',
          dayType: (data.dayType === 'NotScheduled' ? 'NotScheduled' : 'Holiday') as
            | 'Holiday'
            | 'NotScheduled',
        };
      })
      .filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h.date))
      .sort((a, b) => b.date.localeCompare(a.date));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

interface SanitizedAttendanceStudent {
  studentId: string;
  studentName: string;
  fatherName: string;
  studentClass: string;
  course: string;
  batch: string;
  maskedMobile: string;
  photoUrl: string;
  photoDataUrl: string;
  enrolledDate: string;
  attendanceKeyHash: string;
  reportToken?: string;
}

function sanitizeAttendanceLookupEntry(
  raw: Record<string, unknown>,
  mobile10ForToken?: string
): SanitizedAttendanceStudent | null {
  const rawId = typeof raw.studentId === 'string' ? raw.studentId.trim().toUpperCase() : '';
  const idCheck = normalizeStudentIdServer(rawId);
  if (!idCheck.ok) return null;

  const studentId = idCheck.studentId;
  const studentName =
    typeof raw.studentName === 'string' && raw.studentName.trim().length > 0
      ? raw.studentName.trim().slice(0, 120)
      : 'Student';
  const fatherName =
    typeof raw.fatherName === 'string' && raw.fatherName.trim().length > 0
      ? raw.fatherName.trim().slice(0, 120)
      : '—';
  const studentClass =
    typeof raw.studentClass === 'string' && raw.studentClass.trim().length > 0
      ? raw.studentClass.trim().slice(0, 40)
      : '—';
  const course =
    typeof raw.course === 'string' && raw.course.trim().length > 0
      ? raw.course.trim().slice(0, 100)
      : 'Chemistry';
  const batch =
    typeof raw.batch === 'string' && raw.batch.trim().length > 0
      ? raw.batch.trim().slice(0, 80)
      : 'Regular Batch';
  const maskedMobile =
    typeof raw.maskedMobile === 'string' && raw.maskedMobile.trim().length > 0
      ? raw.maskedMobile.trim().slice(0, 20)
      : mobile10ForToken
      ? `******${mobile10ForToken.slice(-4)}`
      : '******';
  const photoUrl = typeof raw.photoUrl === 'string' ? raw.photoUrl.trim().slice(0, 2000) : '';
  const photoDataUrl =
    typeof raw.photoDataUrl === 'string' && raw.photoDataUrl.startsWith('data:image/')
      ? raw.photoDataUrl.slice(0, 250000)
      : '';
  const enrolledDate =
    typeof raw.enrolledDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.enrolledDate)
      ? raw.enrolledDate
      : '';
  const attendanceKeyHash =
    typeof raw.attendanceKeyHash === 'string' && /^[a-f0-9]{64}$/.test(raw.attendanceKeyHash)
      ? raw.attendanceKeyHash
      : sha256HexServer(sanitizeDocKeySegment(studentId));

  const dto: SanitizedAttendanceStudent = {
    studentId,
    studentName,
    fatherName,
    studentClass,
    course,
    batch,
    maskedMobile,
    photoUrl,
    photoDataUrl,
    enrolledDate,
    attendanceKeyHash,
  };
  if (mobile10ForToken) {
    dto.reportToken = signAttendanceReportToken(studentId, mobile10ForToken);
  }
  return dto;
}

function formatYmdFromIsoIst(isoVal: unknown): string {
  if (typeof isoVal !== 'string' || !isoVal) return '';
  const d = new Date(isoVal);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return y && m && day ? `${y}-${m}-${day}` : '';
}

async function fetchPublicAttendanceLedgerServer(
  studentId: string,
  year: number,
  legacyPairHash?: string
): Promise<Record<string, unknown> | null> {
  const normId = sanitizeDocKeySegment(studentId.trim().toUpperCase());
  const attIdKey = `attid_${sha256HexServer(normId)}_${year}`;
  const primary = await fetchFirestorePublicDoc('studentAttendancePublic', attIdKey);
  if (primary.exists) {
    return {
      id: primary.id,
      studentId: typeof primary.data.studentId === 'string' ? primary.data.studentId : normId,
      year: typeof primary.data.year === 'number' ? primary.data.year : year,
      batchId: typeof primary.data.batchId === 'string' ? primary.data.batchId : '',
      batchTiming: typeof primary.data.batchTiming === 'string' ? primary.data.batchTiming : '',
      enrolledDate: typeof primary.data.enrolledDate === 'string' ? primary.data.enrolledDate : '',
      scheduledDays: Array.isArray(primary.data.scheduledDays) ? primary.data.scheduledDays : [],
      records:
        primary.data.records && typeof primary.data.records === 'object'
          ? primary.data.records
          : {},
    };
  }

  if (legacyPairHash && /^[a-f0-9]{64}$/.test(legacyPairHash)) {
    const legacyKey = `attpub_${legacyPairHash}_${year}`;
    const legacy = await fetchFirestorePublicDoc('studentAttendancePublic', legacyKey);
    if (legacy.exists) {
      return {
        id: legacy.id,
        studentId: typeof legacy.data.studentId === 'string' ? legacy.data.studentId : normId,
        year: typeof legacy.data.year === 'number' ? legacy.data.year : year,
        batchId: typeof legacy.data.batchId === 'string' ? legacy.data.batchId : '',
        batchTiming: typeof legacy.data.batchTiming === 'string' ? legacy.data.batchTiming : '',
        enrolledDate: typeof legacy.data.enrolledDate === 'string' ? legacy.data.enrolledDate : '',
        scheduledDays: Array.isArray(legacy.data.scheduledDays) ? legacy.data.scheduledDays : [],
        records:
          legacy.data.records && typeof legacy.data.records === 'object'
            ? legacy.data.records
            : {},
      };
    }
  }
  return null;
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  if (Array.isArray(forwarded) && forwarded.length > 0 && forwarded[0]) {
    return forwarded[0].split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function checkSlidingWindow(
  buckets: Map<string, number[]>,
  key: string,
  windowMs: number,
  maxAllowed: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number; lastTimestamp: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const recent = (buckets.get(key) || []).filter((ts) => ts > cutoff);
  const lastTimestamp = recent.length > 0 ? recent[recent.length - 1] : 0;

  if (recent.length >= maxAllowed) {
    buckets.set(key, recent);
    const oldest = recent[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds, lastTimestamp };
  }

  recent.push(now);
  buckets.set(key, recent);
  return {
    allowed: true,
    remaining: Math.max(0, maxAllowed - recent.length),
    retryAfterSeconds: 0,
    lastTimestamp,
  };
}

function pruneExpiredState(): void {
  const now = Date.now();
  if (searchBuckets.size > 5000) {
    for (const [key, list] of searchBuckets.entries()) {
      const kept = list.filter((ts) => ts > now - SEARCH_WINDOW_MS);
      if (kept.length === 0) searchBuckets.delete(key);
      else searchBuckets.set(key, kept);
    }
  }
}

setInterval(pruneExpiredState, 60 * 1000).unref();

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  // Safe same-origin / preview CORS + no-store headers on all /api routes
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    const host = req.headers.host || '';
    if (typeof origin === 'string' && origin.length > 0) {
      try {
        const parsed = new URL(origin);
        const isSameHost = parsed.host === host;
        const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
        const isRunApp = parsed.hostname.endsWith('.run.app') && parsed.protocol === 'https:';
        if (isSameHost || isLocal || isRunApp) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Credentials', 'true');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, X-Requested-With');
        }
      } catch {
        // Ignore malformed Origin header
      }
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // -------------------------------------------------------------------------
  // 0. Health & Server-Authoritative IST (Asia/Kolkata) Endpoints
  // -------------------------------------------------------------------------
  app.get('/api/tracking/health', async (_req: Request, res: Response) => {
    if (!FIREBASE_CONFIG) {
      res.status(503).json({
        ok: false,
        service: 'student-tracking-api',
        firebaseConfigured: false,
        firestoreReachable: false,
        timestamp: Date.now(),
      });
      return;
    }
    try {
      const started = Date.now();
      await fetchFirestorePublicDoc('settings', 'main');
      res.json({
        ok: true,
        service: 'student-tracking-api',
        firebaseConfigured: true,
        firestoreReachable: true,
        latencyMs: Date.now() - started,
        timestamp: Date.now(),
      });
    } catch (err) {
      recordSystemHealthError('student-tracking-health', 'FIRESTORE_UNREACHABLE', err, 503);
      res.status(503).json({
        ok: false,
        service: 'student-tracking-api',
        firebaseConfigured: true,
        firestoreReachable: false,
        timestamp: Date.now(),
      });
    }
  });

  app.get('/api/attendance/health', async (_req: Request, res: Response) => {
    if (!FIREBASE_CONFIG) {
      res.status(503).json({
        ok: false,
        service: 'attendance-api',
        firebaseConfigured: false,
        firestoreReachable: false,
        timestamp: Date.now(),
      });
      return;
    }
    try {
      await fetchFirestorePublicDoc('settings', 'main');
      res.json({
        ok: true,
        service: 'attendance-api',
        firebaseConfigured: true,
        firestoreReachable: true,
        databaseId: FIREBASE_CONFIG.firestoreDatabaseId || '(default)',
        timestamp: Date.now(),
      });
    } catch (err) {
      console.error(
        '[attendance-health] Firestore connectivity check failed:',
        err instanceof Error ? err.message : err
      );
      res.status(503).json({
        ok: false,
        service: 'attendance-api',
        firebaseConfigured: true,
        firestoreReachable: false,
        timestamp: Date.now(),
      });
    }
  });

  app.get('/api/time/ist', (_req: Request, res: Response) => {
    const now = new Date();
    const dateParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    }).formatToParts(now);

    const yearStr = dateParts.find((p) => p.type === 'year')?.value || '2026';
    const monthStr = dateParts.find((p) => p.type === 'month')?.value || '01';
    const dayStr = dateParts.find((p) => p.type === 'day')?.value || '01';
    const weekdayShort = dateParts.find((p) => p.type === 'weekday')?.value || 'Mon';
    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };

    const timeStr = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(now);

    res.json({
      date: `${yearStr}-${monthStr}-${dayStr}`,
      time: timeStr,
      iso: now.toISOString(),
      epochMs: now.getTime(),
      year: Number(yearStr),
      month: Number(monthStr),
      day: Number(dayStr),
      weekday: weekdayMap[weekdayShort] ?? 1,
      timezone: 'Asia/Kolkata',
    });
  });

  // -------------------------------------------------------------------------
  // 1. Unified Student Admission Tracking Search API (3 Modes, Zero Fee/PII Leak)
  //    Zero rate-limit or OTP dependency — direct, simple, secure Firestore lookup
  //    against `students` + rules-protected SHA-256 public projections.
  // -------------------------------------------------------------------------
  app.post('/api/tracking/search', async (req: Request, res: Response) => {
    systemHealthState.studentSearchApi.totalRequests += 1;
    const rawMode = typeof req.body?.mode === 'string' ? req.body.mode.trim() : '';
    const rawQuery = req.body?.query;
    const rawLegacyMobile = req.body?.legacyMobile;

    const modeNormalized =
      rawMode === 'mobile' || rawMode === 'studentId' || rawMode === 'applicationRef' || rawMode === 'id'
        ? rawMode
        : '';

    if (!modeNormalized) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MODE',
        error: 'Invalid search mode. Choose Registered Mobile, Student ID, or Application Reference.',
      });
      return;
    }

    // Resolve effective mode (auto-detect Student ID vs Application Ref for legacy mode='id')
    let effectiveMode: 'mobile' | 'studentId' | 'applicationRef' =
      modeNormalized === 'id' ? 'studentId' : modeNormalized;
    if (modeNormalized === 'id') {
      const upper = stripInvisibleChars(String(rawQuery ?? '')).trim().toUpperCase().replace(/^ZOC:/, '');
      if (/^ZOC[0-9]{4}-[0-9]+$/.test(upper)) {
        effectiveMode = 'applicationRef';
      }
    }

    let normalizedMobile = '';
    let normalizedStudentId = '';
    let normalizedAppRef = '';
    let normalizedLegacyMobile = '';

    if (effectiveMode === 'mobile') {
      const check = normalizeIndianMobileServer(rawQuery);
      if (!check.ok) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MOBILE',
          error: check.error,
        });
        return;
      }
      normalizedMobile = check.mobile10;
    } else if (effectiveMode === 'studentId') {
      const check = normalizeStudentIdServer(rawQuery);
      if (!check.ok) {
        res.status(400).json({
          ok: false,
          code: check.isApplicationNumber ? 'APPLICATION_NUMBER_NOT_STUDENT_ID' : 'INVALID_STUDENT_ID',
          error: check.error,
        });
        return;
      }
      normalizedStudentId = check.studentId;
    } else {
      const check = normalizeApplicationRefServer(rawQuery);
      if (!check.ok) {
        res.status(400).json({
          ok: false,
          code: check.isStudentId ? 'STUDENT_ID_NOT_APPLICATION_REF' : 'INVALID_APPLICATION_REF',
          error: check.error,
        });
        return;
      }
      normalizedAppRef = check.applicationRef;
    }

    if (rawLegacyMobile !== undefined && rawLegacyMobile !== null && String(rawLegacyMobile).trim() !== '') {
      const legCheck = normalizeIndianMobileServer(rawLegacyMobile);
      if (!legCheck.ok) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MOBILE',
          error: legCheck.error,
        });
        return;
      }
      normalizedLegacyMobile = legCheck.mobile10;
    }

    try {
      const [publicBatches, directStudentMatches] = await Promise.all([
        fetchPublicBatchesCached(),
        queryStudentsCollectionServer({
          mode: effectiveMode,
          mobile10: normalizedMobile || undefined,
          studentId: normalizedStudentId || undefined,
          applicationRef: normalizedAppRef || undefined,
          authHeader: req.headers.authorization,
        }),
      ]);

      const resolvedMap = new Map<string, SanitizedPublicTrackingRecord>();
      for (const stuRec of directStudentMatches) {
        const key = stuRec.applicationNumber || stuRec.studentId;
        if (key) {
          resolvedMap.set(key, enrichBatchDetails(stuRec, publicBatches));
        }
      }

      if (effectiveMode === 'mobile') {
        const mobKey = `mob_${sha256HexServer(normalizedMobile)}`;
        const mobIdxDoc = await fetchFirestorePublicDoc('trackingIndex', mobKey);
        const masked = `******${normalizedMobile.slice(-4)}`;

        if (mobIdxDoc.exists && Array.isArray(mobIdxDoc.data.entries)) {
          const entries = mobIdxDoc.data.entries as Array<Record<string, unknown>>;
          for (const entry of entries) {
            const appNo =
              typeof entry?.applicationNumber === 'string'
                ? sanitizeDocKeySegment(entry.applicationNumber.trim().toUpperCase())
                : '';
            if (!appNo) continue;
            const resolved = await resolveTrackingProfileServer({
              applicationNumber: appNo,
              knownMobile10: normalizedMobile,
              maskedMobile: masked,
            });
            if (resolved) {
              resolvedMap.set(
                resolved.applicationNumber || appNo,
                enrichBatchDetails(resolved, publicBatches)
              );
            }
          }
        }

        // Fallback to attendanceLookupIndex (approved students indexed by normalized mobile SHA-256)
        const attMobKey = `attmob_${sha256HexServer(normalizedMobile)}`;
        const attDoc = await fetchFirestorePublicDoc('attendanceLookupIndex', attMobKey);
        if (attDoc.exists && Array.isArray(attDoc.data.entries)) {
          for (const rawEntry of attDoc.data.entries as Array<Record<string, unknown>>) {
            const sid =
              typeof rawEntry?.studentId === 'string'
                ? sanitizeDocKeySegment(rawEntry.studentId.trim().toUpperCase())
                : '';
            if (!sid) continue;
            // Avoid duplicates if already matched via direct students query or trackingIndex
            const alreadyMatched = Array.from(resolvedMap.values()).some(
              (r) => r.studentId.toUpperCase() === sid
            );
            if (alreadyMatched) continue;

            const rec =
              (await resolveTrackingProfileServer({
                studentIdHint: sid,
                knownMobile10: normalizedMobile,
                maskedMobile: masked,
              })) ||
              sanitizePublicTrackingRecord(
                {
                  applicationNumber: sid,
                  studentId: sid,
                  studentName: rawEntry.studentName,
                  fatherName: rawEntry.fatherName,
                  studentClass: rawEntry.studentClass,
                  course: rawEntry.course,
                  batch: rawEntry.batch,
                  academicSession: '2026–2027',
                  status: 'approved',
                  admissionStage: 'Student ID Generated',
                  studentStatus: 'active',
                  maskedMobile: rawEntry.maskedMobile || masked,
                  photoUrl: rawEntry.photoUrl || '',
                  photoDataUrl: rawEntry.photoDataUrl || '',
                },
                masked
              );
            resolvedMap.set(rec.applicationNumber || rec.studentId || sid, enrichBatchDetails(rec, publicBatches));
          }
        }

        const records = Array.from(resolvedMap.values());
        systemHealthState.studentSearchApi.successCount += 1;
        systemHealthState.studentSearchApi.lastSuccessAt = new Date().toISOString();

        if (records.length === 0) {
          res.status(404).json({
            ok: false,
            code: 'APPLICATION_NOT_FOUND',
            error: 'Application Not Found.',
          });
          return;
        }

        res.json({
          ok: true,
          mode: effectiveMode,
          maskedMobile: masked,
          records,
        });
        return;
      }

      // Mode: studentId OR applicationRef
      const code = effectiveMode === 'studentId' ? normalizedStudentId : normalizedAppRef;

      // If direct `students` lookup already resolved the record, return it immediately
      if (resolvedMap.size > 0) {
        const records = Array.from(resolvedMap.values());
        systemHealthState.studentSearchApi.successCount += 1;
        systemHealthState.studentSearchApi.lastSuccessAt = new Date().toISOString();
        res.json({
          ok: true,
          mode: effectiveMode,
          maskedMobile: records[0].maskedMobile,
          records,
        });
        return;
      }

      const codeKey = `id_${sha256HexServer(sanitizeDocKeySegment(code))}`;
      const idxDoc = await fetchFirestorePublicDoc('trackingIndex', codeKey);

      if (idxDoc.exists && Array.isArray(idxDoc.data.entries) && idxDoc.data.entries.length > 0) {
        const maskedMobile =
          typeof idxDoc.data.maskedMobile === 'string' ? idxDoc.data.maskedMobile : '******';
        const expectedMobileHash =
          typeof idxDoc.data.mobileHash === 'string' ? idxDoc.data.mobileHash : '';

        if (normalizedLegacyMobile && expectedMobileHash) {
          const suppliedHash = sha256HexServer(normalizedLegacyMobile);
          if (suppliedHash !== expectedMobileHash) {
            res.status(400).json({
              ok: false,
              code: 'MOBILE_MISMATCH',
              error: `Registered mobile mismatch. Please enter the 10-digit mobile number ending in ${maskedMobile.slice(-4)}.`,
            });
            return;
          }
        }

        const entries = idxDoc.data.entries as Array<Record<string, unknown>>;
        for (const entry of entries) {
          const appNo =
            typeof entry?.applicationNumber === 'string'
              ? sanitizeDocKeySegment(entry.applicationNumber.trim().toUpperCase())
              : '';
          const rec = await resolveTrackingProfileServer({
            applicationNumber: appNo || (effectiveMode === 'applicationRef' ? code : ''),
            studentIdHint: effectiveMode === 'studentId' ? code : '',
            knownMobile10: normalizedLegacyMobile,
            maskedMobile,
          });
          if (rec) {
            resolvedMap.set(
              rec.applicationNumber || rec.studentId || code,
              enrichBatchDetails(rec, publicBatches)
            );
          }
        }

        const records = Array.from(resolvedMap.values());
        systemHealthState.studentSearchApi.successCount += 1;
        systemHealthState.studentSearchApi.lastSuccessAt = new Date().toISOString();

        if (records.length > 0) {
          res.json({
            ok: true,
            mode: effectiveMode,
            maskedMobile,
            records,
          });
          return;
        }

        // Record exists in trackingIndex (legacy pre-backfill document keyed only by prof_sha256(appNo:mobile))
        const firstEntry = entries[0];
        res.json({
          ok: true,
          mode: effectiveMode,
          maskedMobile,
          needsLegacyMobileConfirmation: true,
          indexSummary: {
            applicationNumber:
              typeof firstEntry?.applicationNumber === 'string'
                ? firstEntry.applicationNumber
                : effectiveMode === 'applicationRef'
                ? code
                : '',
            course: typeof firstEntry?.course === 'string' ? firstEntry.course : 'Chemistry',
            admissionStage:
              typeof firstEntry?.admissionStage === 'string'
                ? firstEntry.admissionStage
                : 'Application Submitted',
            hasStudentId: Boolean(firstEntry?.hasStudentId),
            maskedMobile,
          },
          records: [],
        });
        return;
      }

      // Direct profile resolution even if trackingIndex entry is absent
      const directRec = await resolveTrackingProfileServer({
        applicationNumber: effectiveMode === 'applicationRef' ? code : '',
        studentIdHint: effectiveMode === 'studentId' ? code : '',
        knownMobile10: normalizedLegacyMobile,
      });
      systemHealthState.studentSearchApi.successCount += 1;
      systemHealthState.studentSearchApi.lastSuccessAt = new Date().toISOString();

      if (directRec) {
        res.json({
          ok: true,
          mode: effectiveMode,
          maskedMobile: directRec.maskedMobile,
          records: [enrichBatchDetails(directRec, publicBatches)],
        });
        return;
      }

      res.status(404).json({
        ok: false,
        code: 'APPLICATION_NOT_FOUND',
        error: 'Application Not Found.',
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[tracking-search] upstream error mode=${effectiveMode}:`, errMsg);
      systemHealthState.studentSearchApi.errorCount += 1;
      systemHealthState.studentSearchApi.lastErrorAt = new Date().toISOString();
      systemHealthState.studentSearchApi.lastErrorMessage = sanitizeTelemetryMessage(errMsg);
      recordSystemHealthError('student-search-api', 'FIRESTORE_QUERY_FAILED', errMsg, 503);
      res.status(503).json({
        ok: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Unable to connect to student database right now. Please try again in a moment.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // 2b. Staff-Only Authorized Student ID Card Access Endpoint (Admin & Teacher Only)
  // -------------------------------------------------------------------------
  app.post('/api/staff/id-card-access', async (req: Request, res: Response) => {
    const authCheck = await verifyStaffBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({
        ok: false,
        code:
          authCheck.status === 401
            ? 'UNAUTHORIZED'
            : authCheck.status === 403
            ? 'FORBIDDEN'
            : 'SERVICE_UNAVAILABLE',
        error: authCheck.error,
      });
      return;
    }

    const idCheck = normalizeStudentIdServer(req.body?.studentId);
    if (!idCheck.ok) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_STUDENT_ID',
        error: idCheck.error,
      });
      return;
    }

    if (!FIREBASE_CONFIG) {
      res.status(503).json({
        ok: false,
        code: 'CONFIG_MISSING',
        error: 'Firebase configuration is unavailable.',
      });
      return;
    }

    const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
    const stuUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_CONFIG.projectId
    )}/databases/${dbId}/documents/students/${encodeURIComponent(idCheck.studentId)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      // Forward the caller's own verified Firebase ID token so Firestore Security Rules also enforce Admin/Teacher access
      const stuRes = await fetch(stuUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${authCheck.idToken}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (stuRes.status === 404) {
        res.status(404).json({
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          error: 'Student record not found.',
        });
        return;
      }

      if (stuRes.status === 401 || stuRes.status === 403) {
        res.status(403).json({
          ok: false,
          code: 'FORBIDDEN',
          error: 'Permission denied by Firebase Security Rules. Admin or active Teacher access required.',
        });
        return;
      }

      if (!stuRes.ok) {
        res.status(503).json({
          ok: false,
          code: 'SERVICE_UNAVAILABLE',
          error: 'Unable to load authorized student record. Please try again.',
        });
        return;
      }

      const rawDoc = (await stuRes.json()) as {
        name?: string;
        fields?: Record<string, FirestoreRestValue>;
      };
      const decoded = decodeFirestoreDocument(rawDoc);
      const d = decoded.data;

      res.json({
        ok: true,
        authorizedRole: authCheck.role,
        student: {
          id: decoded.id || idCheck.studentId,
          studentId: typeof d.studentId === 'string' ? d.studentId : idCheck.studentId,
          applicationId: typeof d.applicationId === 'string' ? d.applicationId : '',
          applicationNumber: typeof d.applicationNumber === 'string' ? d.applicationNumber : '',
          securityCode: typeof d.securityCode === 'string' ? d.securityCode : '',
          qrToken: typeof d.qrToken === 'string' ? d.qrToken : `ZOC:${idCheck.studentId}`,
          studentName: typeof d.studentName === 'string' ? d.studentName : 'Student',
          studentMobile: typeof d.studentMobile === 'string' ? d.studentMobile : '',
          fatherName: typeof d.fatherName === 'string' ? d.fatherName : '',
          studentClass: typeof d.studentClass === 'string' ? d.studentClass : '',
          course: typeof d.course === 'string' ? d.course : '',
          batch: typeof d.batch === 'string' ? d.batch : '',
          photoUrl: typeof d.photoUrl === 'string' ? d.photoUrl : '',
          photoMediaId: typeof d.photoMediaId === 'string' ? d.photoMediaId : '',
          status: d.status === 'suspended' ? 'suspended' : 'active',
          academicSession: typeof d.academicSession === 'string' ? d.academicSession : '2026–2027',
        },
      });
    } catch (err) {
      console.error('[staff-id-card] fetch error:', err instanceof Error ? err.message : err);
      res.status(503).json({
        ok: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Temporary Server Error while verifying ID card permissions.',
      });
    } finally {
      clearTimeout(timer);
    }
  });

  // -------------------------------------------------------------------------
  // 3. Admin-Only Live Firebase / Cloud Monitoring Metrics Endpoint
  // -------------------------------------------------------------------------
  app.post('/api/admin/monitoring', async (req: Request, res: Response) => {
    const authCheck = await verifyAdminBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({
        ok: false,
        code: authCheck.status === 401 ? 'UNAUTHORIZED' : authCheck.status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE',
        error: authCheck.error,
      });
      return;
    }

    if (!FIREBASE_CONFIG) {
      res.status(503).json({
        ok: false,
        code: 'CONFIG_MISSING',
        error: 'Firebase configuration is unavailable.',
      });
      return;
    }

    const syncedAt = new Date().toISOString();
    const gcpToken = await fetchGcpMetadataAccessToken();

    const requiredSetup = [
      'Enable Cloud Monitoring API (monitoring.googleapis.com) and Service Usage API (serviceusage.googleapis.com) in Google Cloud Console for this project.',
      'Grant IAM roles "Monitoring Viewer" (roles/monitoring.viewer) and "Service Usage Viewer" (roles/serviceusage.serviceUsageViewer) to the Cloud Run runtime service account.',
    ];

    if (!gcpToken) {
      res.json({
        ok: true,
        projectId: FIREBASE_CONFIG.projectId,
        databaseId: FIREBASE_CONFIG.firestoreDatabaseId || '(default)',
        storageBucket: FIREBASE_CONFIG.storageBucket || `${FIREBASE_CONFIG.projectId}.firebasestorage.app`,
        syncedAt,
        verifiedCapacityBytes: null,
        capacitySource: null,
        cloudMonitoringAvailable: false,
        cloudMonitoringReason:
          'Google Cloud Monitoring OAuth credentials are not exposed in this runtime environment. Live Firestore document counts and Storage file metadata remain active via Firebase Admin session.',
        requiredSetup,
        firestoreOps: null,
        gcsMetrics: null,
      });
      return;
    }

    const now = new Date();
    const endIso = now.toISOString();
    const start24hIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const start30dIso = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const [
      reads24h,
      writes24h,
      deletes24h,
      reads30d,
      writes30d,
      deletes30d,
      gcsBytes,
      gcsObjects,
      quotaCheck,
    ] = await Promise.all([
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'firestore.googleapis.com/document/read_count',
        startTimeIso: start24hIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_SUM',
      }),
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'firestore.googleapis.com/document/write_count',
        startTimeIso: start24hIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_SUM',
      }),
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'firestore.googleapis.com/document/delete_count',
        startTimeIso: start24hIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_SUM',
      }),
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'firestore.googleapis.com/document/read_count',
        startTimeIso: start30dIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_SUM',
      }),
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'firestore.googleapis.com/document/write_count',
        startTimeIso: start30dIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_SUM',
      }),
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'firestore.googleapis.com/document/delete_count',
        startTimeIso: start30dIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_SUM',
      }),
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'storage.googleapis.com/storage/total_bytes',
        startTimeIso: start30dIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_MEAN',
      }),
      queryCloudMonitoringMetric({
        projectId: FIREBASE_CONFIG.projectId,
        accessToken: gcpToken,
        metricType: 'storage.googleapis.com/storage/object_count',
        startTimeIso: start24hIso,
        endTimeIso: endIso,
        alignmentPeriodSeconds: 86400,
        aligner: 'ALIGN_MEAN',
      }),
      queryVerifiedStorageQuotaFromGoogleCloud(FIREBASE_CONFIG.projectId, gcpToken),
    ]);

    const firestoreAnyOk = reads24h.ok || writes24h.ok || deletes24h.ok || reads30d.ok;
    const gcsAnyOk = gcsBytes.ok || gcsObjects.ok;

    if (!firestoreAnyOk && !gcsAnyOk) {
      const firstErr = !reads24h.ok
        ? `Cloud Monitoring API returned HTTP ${reads24h.status}: ${reads24h.message}`
        : 'Cloud Monitoring API is not enabled or lacks Monitoring Viewer permission.';
      res.json({
        ok: true,
        projectId: FIREBASE_CONFIG.projectId,
        databaseId: FIREBASE_CONFIG.firestoreDatabaseId || '(default)',
        storageBucket: FIREBASE_CONFIG.storageBucket || `${FIREBASE_CONFIG.projectId}.firebasestorage.app`,
        syncedAt,
        verifiedCapacityBytes: quotaCheck.verifiedCapacityBytes,
        capacitySource: quotaCheck.capacitySource,
        cloudMonitoringAvailable: false,
        cloudMonitoringReason: firstErr,
        requiredSetup,
        firestoreOps: null,
        gcsMetrics: null,
      });
      return;
    }

    res.json({
      ok: true,
      projectId: FIREBASE_CONFIG.projectId,
      databaseId: FIREBASE_CONFIG.firestoreDatabaseId || '(default)',
      storageBucket: FIREBASE_CONFIG.storageBucket || `${FIREBASE_CONFIG.projectId}.firebasestorage.app`,
      syncedAt,
      verifiedCapacityBytes: quotaCheck.verifiedCapacityBytes,
      capacitySource: quotaCheck.capacitySource,
      cloudMonitoringAvailable: true,
      cloudMonitoringReason: '',
      requiredSetup: [],
      firestoreOps: firestoreAnyOk
        ? {
            reads24h: reads24h.ok ? reads24h.total : null,
            writes24h: writes24h.ok ? writes24h.total : null,
            deletes24h: deletes24h.ok ? deletes24h.total : null,
            reads30d: reads30d.ok ? reads30d.total : null,
            writes30d: writes30d.ok ? writes30d.total : null,
            deletes30d: deletes30d.ok ? deletes30d.total : null,
            dailyReads: reads30d.ok ? reads30d.dailySeries : [],
            dailyWrites: writes30d.ok ? writes30d.dailySeries : [],
            dailyDeletes: deletes30d.ok ? deletes30d.dailySeries : [],
          }
        : null,
      gcsMetrics: gcsAnyOk
        ? {
            totalBytes: gcsBytes.ok ? gcsBytes.latest : null,
            objectCount: gcsObjects.ok ? gcsObjects.latest : null,
            dailyBytes: gcsBytes.ok ? gcsBytes.dailySeries : [],
          }
        : null,
    });
  });

  // -------------------------------------------------------------------------
  // 4. Direct No-OTP Student Attendance Search API (Rate-Limited, Minimal PII)
  // -------------------------------------------------------------------------
  app.post('/api/attendance/search', async (req: Request, res: Response) => {
    const mode = typeof req.body?.mode === 'string' ? req.body.mode.trim().toLowerCase() : '';
    const rawQuery = req.body?.query;
    const serverIst = getCurrentIstInfo();
    const rawYear = Number(req.body?.year);
    const targetYear =
      Number.isInteger(rawYear) && rawYear >= 2020 && rawYear <= 2100 ? rawYear : serverIst.year;

    if (mode !== 'mobile' && mode !== 'id') {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MODE',
        error: 'Invalid search mode. Choose Registered Mobile Number or Student ID Number.',
      });
      return;
    }

    // Validate input BEFORE consuming rate-limit budget for obvious typos
    let normalizedMobile = '';
    let normalizedStudentId = '';

    if (mode === 'mobile') {
      const mobileCheck = normalizeIndianMobileServer(rawQuery);
      if (!mobileCheck.ok) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MOBILE',
          error: mobileCheck.error,
        });
        return;
      }
      normalizedMobile = mobileCheck.mobile10;
    } else {
      const idCheck = normalizeStudentIdServer(rawQuery);
      if (!idCheck.ok) {
        res.status(400).json({
          ok: false,
          code: idCheck.isApplicationNumber ? 'APPLICATION_NUMBER_NOT_STUDENT_ID' : 'INVALID_STUDENT_ID',
          error: idCheck.error,
        });
        return;
      }
      normalizedStudentId = idCheck.studentId;
    }

    // Server-side sliding-window rate limiting
    const ip = getClientIp(req);
    const verdict = checkSlidingWindow(
      searchBuckets,
      `${ip}:attendance_search`,
      SEARCH_WINDOW_MS,
      ATTENDANCE_SEARCH_MAX_ATTEMPTS
    );
    if (!verdict.allowed) {
      res.setHeader('Retry-After', String(verdict.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: `Too many search attempts. Please wait ${verdict.retryAfterSeconds} seconds before trying again.`,
        retryAfterSeconds: verdict.retryAfterSeconds,
      });
      return;
    }

    try {
      const matchedMap = new Map<string, SanitizedAttendanceStudent>();

      if (mode === 'mobile') {
        const mobKey = `attmob_${sha256HexServer(normalizedMobile)}`;
        const attIdxDoc = await fetchFirestorePublicDoc('attendanceLookupIndex', mobKey);
        if (attIdxDoc.exists && Array.isArray(attIdxDoc.data.entries)) {
          for (const rawEntry of attIdxDoc.data.entries) {
            if (rawEntry && typeof rawEntry === 'object') {
              const sanitized = sanitizeAttendanceLookupEntry(
                rawEntry as Record<string, unknown>,
                normalizedMobile
              );
              if (sanitized) {
                matchedMap.set(sanitized.studentId, sanitized);
              }
            }
          }
        }

        // Seamless fallback: also link any approved & active students present in trackingIndex
        // that have not yet been backfilled into attendanceLookupIndex.
        // Strictly ignores pending, rejected, or suspended records!
        if (matchedMap.size === 0) {
          const trackMobKey = `mob_${sha256HexServer(normalizedMobile)}`;
          const trackDoc = await fetchFirestorePublicDoc('trackingIndex', trackMobKey);
          if (trackDoc.exists && Array.isArray(trackDoc.data.entries)) {
            const approvedCandidates = (trackDoc.data.entries as Array<Record<string, unknown>>).filter(
              (e) =>
                e &&
                e.hasStudentId === true &&
                (e.admissionStage === 'Student ID Generated' || e.admissionStage === 'Approved') &&
                typeof e.applicationNumber === 'string' &&
                e.applicationNumber.trim().length >= 4
            );

            for (const candidate of approvedCandidates) {
              const appNo = sanitizeDocKeySegment(
                String(candidate.applicationNumber).trim().toUpperCase()
              );
              const profKey = `prof_${sha256HexServer(`${appNo}:${normalizedMobile}`)}`;
              const profDoc = await fetchFirestorePublicDoc('studentTrackingProfiles', profKey);
              if (
                profDoc.exists &&
                profDoc.data.status === 'approved' &&
                typeof profDoc.data.studentId === 'string' &&
                profDoc.data.studentId.trim().length >= 4 &&
                profDoc.data.studentStatus !== 'suspended'
              ) {
                const sanitized = sanitizeAttendanceLookupEntry(
                  {
                    ...profDoc.data,
                    maskedMobile: `******${normalizedMobile.slice(-4)}`,
                    enrolledDate: formatYmdFromIsoIst(profDoc.data.submittedAt),
                  },
                  normalizedMobile
                );
                if (sanitized) {
                  matchedMap.set(sanitized.studentId, sanitized);
                }
              }
            }
          }
        }
      } else {
        // Exact Student ID lookup (never matches Application Number)
        const idKey = `attid_${sha256HexServer(sanitizeDocKeySegment(normalizedStudentId))}`;
        const attIdxDoc = await fetchFirestorePublicDoc('attendanceLookupIndex', idKey);
        if (attIdxDoc.exists && Array.isArray(attIdxDoc.data.entries)) {
          for (const rawEntry of attIdxDoc.data.entries) {
            if (rawEntry && typeof rawEntry === 'object') {
              const sanitized = sanitizeAttendanceLookupEntry(rawEntry as Record<string, unknown>);
              if (sanitized && sanitized.studentId === normalizedStudentId) {
                matchedMap.set(sanitized.studentId, sanitized);
              }
            }
          }
        }
      }

      const students = Array.from(matchedMap.values());
      if (students.length === 0) {
        res.status(404).json({
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          error: 'Student Not Found.',
          serverIst,
        });
        return;
      }

      // If a single student matched, immediately load their attendance ledger + holidays in one round-trip
      let attendance: Record<string, unknown> | null = null;
      let holidays: Array<{
        id: string;
        date: string;
        title: string;
        batchId: string;
        dayType: 'Holiday' | 'NotScheduled';
      }> = [];

      if (students.length === 1) {
        const legacyPairHash = normalizedMobile
          ? sha256HexServer(`${students[0].studentId}:${normalizedMobile}`)
          : undefined;
        const [attLedger, pubHolidays] = await Promise.all([
          fetchPublicAttendanceLedgerServer(students[0].studentId, targetYear, legacyPairHash),
          fetchFirestorePublicHolidays(),
        ]);
        attendance = attLedger;
        holidays = pubHolidays;
      } else {
        holidays = await fetchFirestorePublicHolidays();
      }

      const recordCount =
        attendance && attendance.records && typeof attendance.records === 'object'
          ? Object.keys(attendance.records as Record<string, unknown>).length
          : 0;

      console.info(
        `[attendance-search] ok mode=${mode} matches=${students.length} hasRecords=${recordCount > 0}`
      );
      res.json({
        ok: true,
        serverIst,
        year: targetYear,
        students,
        attendance,
        hasAttendanceRecords: recordCount > 0,
        holidays,
      });
    } catch (err) {
      console.error(
        `[attendance-search] upstream error mode=${mode}:`,
        err instanceof Error ? err.message : err
      );
      res.status(503).json({
        ok: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Server Temporarily Unavailable. Please try again in a moment.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // 5. Yearly Attendance Report Fetch API (For Year Switch / Multi-Student Pick)
  // -------------------------------------------------------------------------
  app.post('/api/attendance/report', async (req: Request, res: Response) => {
    const idCheck = normalizeStudentIdServer(req.body?.studentId);
    if (!idCheck.ok) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_STUDENT_ID',
        error: idCheck.error,
      });
      return;
    }

    const serverIst = getCurrentIstInfo();
    const rawYear = Number(req.body?.year);
    const targetYear =
      Number.isInteger(rawYear) && rawYear >= 2020 && rawYear <= 2100 ? rawYear : serverIst.year;

    const ip = getClientIp(req);
    const verdict = checkSlidingWindow(
      searchBuckets,
      `${ip}:attendance_report`,
      SEARCH_WINDOW_MS,
      ATTENDANCE_REPORT_MAX_ATTEMPTS
    );
    if (!verdict.allowed) {
      res.setHeader('Retry-After', String(verdict.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: `Too many requests. Please wait ${verdict.retryAfterSeconds} seconds before trying again.`,
        retryAfterSeconds: verdict.retryAfterSeconds,
      });
      return;
    }

    let legacyPairHash: string | undefined;
    if (typeof req.body?.reportToken === 'string' && req.body.reportToken.length > 0) {
      const verified = verifyAttendanceReportToken(req.body.reportToken, idCheck.studentId);
      if (verified) {
        legacyPairHash = verified.legacyPairHash;
      }
    }

    try {
      const attendance = await fetchPublicAttendanceLedgerServer(
        idCheck.studentId,
        targetYear,
        legacyPairHash
      );
      const recordCount =
        attendance && attendance.records && typeof attendance.records === 'object'
          ? Object.keys(attendance.records as Record<string, unknown>).length
          : 0;

      res.json({
        ok: true,
        year: targetYear,
        attendance,
        hasAttendanceRecords: recordCount > 0,
      });
    } catch (err) {
      console.error('Attendance report upstream error:', err);
      res.status(503).json({
        ok: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Server Temporarily Unavailable. Please try again in a moment.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // 6. Admin-Only Atomic Attendance ENTRY & EXIT APIs (Firestore Rules Enforced)
  // -------------------------------------------------------------------------
  function buildBatchSlugServer(raw: string): string {
    return (
      raw
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) || 'default_batch'
    );
  }

  function resolveBatchInfoServer(
    studentBatch: string,
    batches: CachedBatchSummary[]
  ): { batchId: string; batchTiming: string } {
    const clean = (studentBatch || 'Regular Batch').trim();
    const norm = clean.toLowerCase();
    const matched = batches.find(
      (b) =>
        b.timing.toLowerCase() === norm ||
        b.name.toLowerCase() === norm ||
        b.id.toLowerCase() === norm
    );
    if (matched) {
      return {
        batchId: sanitizeDocKeySegment(matched.id),
        batchTiming: matched.timing || clean,
      };
    }
    return {
      batchId: sanitizeDocKeySegment(`batch_${buildBatchSlugServer(clean)}`),
      batchTiming: clean,
    };
  }

  async function fetchAdminFirestoreDoc(
    collectionName: string,
    docId: string,
    idToken: string
  ): Promise<
    | { exists: true; id: string; data: Record<string, unknown>; name: string; updateTime?: string }
    | { exists: false }
  > {
    if (!FIREBASE_CONFIG) {
      throw new FirestoreUpstreamError('Firebase configuration missing.', 503);
    }
    const dbId = encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId || '(default)');
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_CONFIG.projectId
    )}/databases/${dbId}/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${idToken}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.status === 404) return { exists: false };
      if (!res.ok) {
        throw new FirestoreUpstreamError(
          `Firestore read failed for ${collectionName} (HTTP ${res.status}).`,
          res.status === 401 || res.status === 403 ? res.status : 503
        );
      }
      const raw = (await res.json()) as {
        name?: string;
        updateTime?: string;
        fields?: Record<string, FirestoreRestValue>;
      };
      const decoded = decodeFirestoreDocument(raw);
      return {
        exists: true,
        id: decoded.id,
        data: decoded.data,
        name: raw.name || '',
        updateTime: raw.updateTime,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function formatServerTimestampIst(rawVal: unknown): string {
    if (!rawVal) return '—';
    const d =
      typeof rawVal === 'string' || typeof rawVal === 'number'
        ? new Date(rawVal)
        : rawVal instanceof Date
        ? rawVal
        : null;
    if (!d || Number.isNaN(d.getTime())) return '—';
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      }).format(d) + ' IST'
    );
  }

  async function resolveStaffStudentDoc(
    rawId: string,
    idToken: string
  ): Promise<
    | { ok: true; studentId: string; data: Record<string, unknown> }
    | { ok: false; status: number; code: string; error: string }
  > {
    const stuDoc = await fetchAdminFirestoreDoc('students', rawId, idToken);
    if (stuDoc.exists) {
      return { ok: true, studentId: rawId, data: stuDoc.data };
    }
    const appDoc = await fetchAdminFirestoreDoc('applications', rawId, idToken);
    if (appDoc.exists) {
      const appStatus = String(appDoc.data.status || '');
      if (appStatus === 'pending') {
        return {
          ok: false,
          status: 409,
          code: 'REJECTED_PENDING',
          error: 'Admission application is still pending approval.',
        };
      }
      if (appStatus === 'approved' && typeof appDoc.data.studentId === 'string' && appDoc.data.studentId.trim()) {
        const resolvedId = appDoc.data.studentId.trim().toUpperCase();
        const linkedStu = await fetchAdminFirestoreDoc('students', resolvedId, idToken);
        if (linkedStu.exists) {
          return { ok: true, studentId: resolvedId, data: linkedStu.data };
        }
      }
    }
    return {
      ok: false,
      status: 404,
      code: 'STUDENT_NOT_FOUND',
      error: 'No approved student record matches this QR code.',
    };
  }

  app.post('/api/attendance/entry', async (req: Request, res: Response) => {
    systemHealthState.entryApi.totalCount += 1;
    const authCheck = await verifyStaffBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({
        ok: false,
        code: authCheck.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
        error: authCheck.error,
      });
      return;
    }

    const idCheck = normalizeStudentIdServer(req.body?.studentId);
    if (!idCheck.ok) {
      res.status(400).json({ ok: false, code: 'INVALID_STUDENT_ID', error: idCheck.error });
      return;
    }
    if (!FIREBASE_CONFIG) {
      res.status(503).json({ ok: false, code: 'CONFIG_MISSING', error: 'Firebase configuration missing.' });
      return;
    }

    const serverIst = getCurrentIstInfo();
    const dbId = FIREBASE_CONFIG.firestoreDatabaseId || '(default)';
    const docRoot = `projects/${FIREBASE_CONFIG.projectId}/databases/${dbId}/documents`;

    try {
      const [stuLookup, batches] = await Promise.all([
        resolveStaffStudentDoc(idCheck.studentId, authCheck.idToken),
        fetchPublicBatchesCached(),
      ]);
      if (!stuLookup.ok) {
        res.status(stuLookup.status).json({ ok: false, code: stuLookup.code, error: stuLookup.error });
        return;
      }
      if (stuLookup.data.status !== 'active') {
        res.status(409).json({
          ok: false,
          code: 'STUDENT_SUSPENDED',
          error: 'Student ID is suspended. Attendance cannot be recorded.',
        });
        return;
      }

      const resolvedStudentId = stuLookup.studentId;
      const studentName = String(stuLookup.data.studentName || 'Student').trim().slice(0, 120);
      const studentClass = String(stuLookup.data.studentClass || 'Class').trim().slice(0, 40);
      const course = String(stuLookup.data.course || 'Chemistry').trim().slice(0, 100);
      const batchStr = String(stuLookup.data.batch || 'Regular Batch').trim().slice(0, 80);
      const resolvedBatch = resolveBatchInfoServer(batchStr, batches);
      const attendanceId = sanitizeDocKeySegment(
        `att_${resolvedStudentId}_${resolvedBatch.batchId}_${serverIst.date}`
      );

      const existingAtt = await fetchAdminFirestoreDoc('attendance', attendanceId, authCheck.idToken);
      if (existingAtt.exists && existingAtt.data.attendanceStatus === 'Present') {
        const hasExit = Boolean(existingAtt.data.exitTime);
        res.status(409).json({
          ok: false,
          code: hasExit ? 'ALREADY_EXITED' : 'ALREADY_PRESENT',
          title: 'DUPLICATE ENTRY PREVENTED',
          error: hasExit
            ? 'Attendance entry and exit are already recorded for today.'
            : 'Entry already recorded today. Switch to EXIT MODE to record exit.',
          attendanceId,
          attendanceDate: serverIst.date,
          entryTime: existingAtt.data.entryTime || null,
          exitTime: existingAtt.data.exitTime || null,
          entryTimeLabel: formatServerTimestampIst(existingAtt.data.entryTime),
          exitTimeLabel: existingAtt.data.exitTime ? formatServerTimestampIst(existingAtt.data.exitTime) : undefined,
        });
        return;
      }

      const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        FIREBASE_CONFIG.projectId
      )}/databases/${encodeURIComponent(dbId)}/documents:commit`;
      const attDocPath = `${docRoot}/attendance/${attendanceId}`;

      const isConvertingAbsent =
        existingAtt.exists &&
        existingAtt.data.attendanceStatus === 'Absent' &&
        !existingAtt.data.entryTime &&
        !existingAtt.data.exitTime;

      const commitBody = isConvertingAbsent
        ? {
            writes: [
              {
                update: {
                  name: attDocPath,
                  fields: {
                    attendanceStatus: { stringValue: 'Present' },
                    source: { stringValue: 'qr' },
                    lastModifiedBy: { stringValue: authCheck.email },
                    correctionReason: { stringValue: 'Student checked in via ENTRY mode QR scanner' },
                  },
                },
                updateMask: {
                  fieldPaths: ['attendanceStatus', 'source', 'lastModifiedBy', 'correctionReason'],
                },
                currentDocument: existingAtt.updateTime
                  ? { updateTime: existingAtt.updateTime }
                  : { exists: true },
                updateTransforms: [
                  { fieldPath: 'entryTime', setToServerValue: 'REQUEST_TIME' },
                  { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
                ],
              },
            ],
          }
        : {
            writes: [
              {
                update: {
                  name: attDocPath,
                  fields: {
                    attendanceId: { stringValue: attendanceId },
                    studentId: { stringValue: resolvedStudentId },
                    studentName: { stringValue: studentName },
                    batchId: { stringValue: resolvedBatch.batchId },
                    batchTiming: { stringValue: resolvedBatch.batchTiming.slice(0, 80) },
                    class: { stringValue: studentClass },
                    course: { stringValue: course },
                    attendanceDate: { stringValue: serverIst.date },
                    attendanceStatus: { stringValue: 'Present' },
                    source: { stringValue: 'qr' },
                    recordedBy: { stringValue: authCheck.email },
                  },
                },
                currentDocument: { exists: false },
                updateTransforms: [
                  { fieldPath: 'entryTime', setToServerValue: 'REQUEST_TIME' },
                  { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
                  { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
                ],
              },
            ],
          };

      const commitRes = await fetch(commitUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authCheck.idToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(commitBody),
      });

      if (!commitRes.ok) {
        const errText = await commitRes.text().catch(() => '');
        // Atomic precondition failure means another concurrent ENTRY scan won the race
        if (
          commitRes.status === 409 ||
          commitRes.status === 400 && /ALREADY_EXISTS|FAILED_PRECONDITION/i.test(errText)
        ) {
          const latestAtt = await fetchAdminFirestoreDoc('attendance', attendanceId, authCheck.idToken).catch(
            () => ({ exists: false as const })
          );
          res.status(409).json({
            ok: false,
            code: 'ALREADY_PRESENT',
            title: 'DUPLICATE ENTRY PREVENTED',
            error: 'Entry already recorded today. Switch to EXIT MODE to record exit.',
            attendanceId,
            attendanceDate: serverIst.date,
            entryTime: latestAtt.exists ? latestAtt.data.entryTime || null : null,
            entryTimeLabel: latestAtt.exists ? formatServerTimestampIst(latestAtt.data.entryTime) : undefined,
          });
          return;
        }
        throw new FirestoreUpstreamError(
          `Attendance entry commit failed (HTTP ${commitRes.status}): ${errText.slice(0, 140)}`,
          503
        );
      }

      const nowIso = new Date().toISOString();
      systemHealthState.entryApi.successCount += 1;
      systemHealthState.entryApi.lastSuccessAt = nowIso;
      systemHealthState.lastSuccessfulAttendance = {
        type: 'ENTRY',
        studentId: resolvedStudentId,
        studentName,
        batchTiming: resolvedBatch.batchTiming,
        attendanceDate: serverIst.date,
        timestampIso: nowIso,
        recordedBy: authCheck.email,
      };

      res.json({
        ok: true,
        outcome: 'MARKED_PRESENT',
        scanMode: 'ENTRY',
        title: 'ENTRY SUCCESSFUL',
        message: `Entry recorded for ${resolvedBatch.batchTiming} at ${serverIst.time} IST.`,
        attendanceId,
        attendanceDate: serverIst.date,
        studentId: resolvedStudentId,
        studentName,
        class: studentClass,
        batchTiming: resolvedBatch.batchTiming,
        entryTimeLabel: `${serverIst.time} IST`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      systemHealthState.entryApi.errorCount += 1;
      systemHealthState.entryApi.lastErrorAt = new Date().toISOString();
      systemHealthState.entryApi.lastErrorMessage = sanitizeTelemetryMessage(msg);
      recordSystemHealthError('attendance-entry-api', 'ENTRY_COMMIT_FAILED', msg, 503);
      res.status(err instanceof FirestoreUpstreamError ? err.status : 503).json({
        ok: false,
        code: 'ENTRY_FAILED',
        error: 'Unable to record attendance entry. Please try again.',
      });
    }
  });

  app.post('/api/attendance/exit', async (req: Request, res: Response) => {
    systemHealthState.exitApi.totalCount += 1;
    const authCheck = await verifyStaffBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({
        ok: false,
        code: authCheck.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
        error: authCheck.error,
      });
      return;
    }

    const idCheck = normalizeStudentIdServer(req.body?.studentId);
    if (!idCheck.ok) {
      res.status(400).json({ ok: false, code: 'INVALID_STUDENT_ID', error: idCheck.error });
      return;
    }
    if (!FIREBASE_CONFIG) {
      res.status(503).json({ ok: false, code: 'CONFIG_MISSING', error: 'Firebase configuration missing.' });
      return;
    }

    const serverIst = getCurrentIstInfo();
    const dbId = FIREBASE_CONFIG.firestoreDatabaseId || '(default)';
    const docRoot = `projects/${FIREBASE_CONFIG.projectId}/databases/${dbId}/documents`;

    try {
      const [stuLookup, batches] = await Promise.all([
        resolveStaffStudentDoc(idCheck.studentId, authCheck.idToken),
        fetchPublicBatchesCached(),
      ]);
      if (!stuLookup.ok) {
        res.status(stuLookup.status).json({ ok: false, code: stuLookup.code, error: stuLookup.error });
        return;
      }
      if (stuLookup.data.status !== 'active') {
        res.status(409).json({
          ok: false,
          code: 'STUDENT_SUSPENDED',
          error: 'Student ID is suspended. Attendance cannot be recorded.',
        });
        return;
      }

      const resolvedStudentId = stuLookup.studentId;
      const studentName = String(stuLookup.data.studentName || 'Student').trim().slice(0, 120);
      const studentClass = String(stuLookup.data.studentClass || 'Class').trim().slice(0, 40);
      const batchStr = String(stuLookup.data.batch || 'Regular Batch').trim().slice(0, 80);
      const resolvedBatch = resolveBatchInfoServer(batchStr, batches);
      const attendanceId = sanitizeDocKeySegment(
        `att_${resolvedStudentId}_${resolvedBatch.batchId}_${serverIst.date}`
      );

      const existingAtt = await fetchAdminFirestoreDoc('attendance', attendanceId, authCheck.idToken);
      if (
        !existingAtt.exists ||
        existingAtt.data.attendanceStatus !== 'Present' ||
        !existingAtt.data.entryTime
      ) {
        res.status(404).json({
          ok: false,
          code: 'NO_ACTIVE_ENTRY',
          title: 'NO ACTIVE ENTRY FOUND',
          error: 'NO ACTIVE ENTRY FOUND. PLEASE RECORD ENTRY FIRST.',
        });
        return;
      }

      if (existingAtt.data.exitTime) {
        res.status(409).json({
          ok: false,
          code: 'ALREADY_EXITED',
          title: 'EXIT ALREADY RECORDED',
          error: 'EXIT ALREADY RECORDED.',
          attendanceId,
          attendanceDate: serverIst.date,
          entryTime: existingAtt.data.entryTime,
          exitTime: existingAtt.data.exitTime,
          entryTimeLabel: formatServerTimestampIst(existingAtt.data.entryTime),
          exitTimeLabel: formatServerTimestampIst(existingAtt.data.exitTime),
        });
        return;
      }

      const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        FIREBASE_CONFIG.projectId
      )}/databases/${encodeURIComponent(dbId)}/documents:commit`;
      const attDocPath = `${docRoot}/attendance/${attendanceId}`;

      // Optimistic concurrency via updateTime prevents two simultaneous EXIT scans from overwriting exitTime
      const commitBody = {
        writes: [
          {
            update: {
              name: attDocPath,
              fields: {
                source: { stringValue: 'qr' },
                lastModifiedBy: { stringValue: authCheck.email },
              },
            },
            updateMask: {
              fieldPaths: ['source', 'lastModifiedBy'],
            },
            currentDocument: existingAtt.updateTime
              ? { updateTime: existingAtt.updateTime }
              : { exists: true },
            updateTransforms: [
              { fieldPath: 'exitTime', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        ],
      };

      const commitRes = await fetch(commitUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authCheck.idToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(commitBody),
      });

      if (!commitRes.ok) {
        const errText = await commitRes.text().catch(() => '');
        if (
          commitRes.status === 409 ||
          (commitRes.status === 400 && /FAILED_PRECONDITION/i.test(errText))
        ) {
          const latestAtt = await fetchAdminFirestoreDoc('attendance', attendanceId, authCheck.idToken).catch(
            () => ({ exists: false as const })
          );
          res.status(409).json({
            ok: false,
            code: 'ALREADY_EXITED',
            title: 'EXIT ALREADY RECORDED',
            error: 'EXIT ALREADY RECORDED.',
            attendanceId,
            attendanceDate: serverIst.date,
            entryTime: latestAtt.exists ? latestAtt.data.entryTime || null : existingAtt.data.entryTime,
            exitTime: latestAtt.exists ? latestAtt.data.exitTime || null : null,
            entryTimeLabel: formatServerTimestampIst(existingAtt.data.entryTime),
            exitTimeLabel: latestAtt.exists ? formatServerTimestampIst(latestAtt.data.exitTime) : undefined,
          });
          return;
        }
        throw new FirestoreUpstreamError(
          `Attendance exit commit failed (HTTP ${commitRes.status}): ${errText.slice(0, 140)}`,
          503
        );
      }

      const nowIso = new Date().toISOString();
      systemHealthState.exitApi.successCount += 1;
      systemHealthState.exitApi.lastSuccessAt = nowIso;
      systemHealthState.lastSuccessfulAttendance = {
        type: 'EXIT',
        studentId: resolvedStudentId,
        studentName,
        batchTiming: resolvedBatch.batchTiming,
        attendanceDate: serverIst.date,
        timestampIso: nowIso,
        recordedBy: authCheck.email,
      };

      res.json({
        ok: true,
        outcome: 'EXIT_RECORDED',
        scanMode: 'EXIT',
        title: 'EXIT SUCCESSFUL',
        message: `Exit recorded at ${serverIst.time} IST.`,
        attendanceId,
        attendanceDate: serverIst.date,
        studentId: resolvedStudentId,
        studentName,
        class: studentClass,
        batchTiming: resolvedBatch.batchTiming,
        entryTimeLabel: formatServerTimestampIst(existingAtt.data.entryTime),
        exitTimeLabel: `${serverIst.time} IST`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      systemHealthState.exitApi.errorCount += 1;
      systemHealthState.exitApi.lastErrorAt = new Date().toISOString();
      systemHealthState.exitApi.lastErrorMessage = sanitizeTelemetryMessage(msg);
      recordSystemHealthError('attendance-exit-api', 'EXIT_COMMIT_FAILED', msg, 503);
      res.status(err instanceof FirestoreUpstreamError ? err.status : 503).json({
        ok: false,
        code: 'EXIT_FAILED',
        error: 'Unable to record attendance exit. Please try again.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // 7. Admin/Staff Telemetry Event Receiver & Live System Health Monitor
  // -------------------------------------------------------------------------
  app.post('/api/admin/telemetry/event', async (req: Request, res: Response) => {
    const authCheck = await verifyStaffBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }

    const type = typeof req.body?.type === 'string' ? req.body.type.trim() : '';
    const nowIso = new Date().toISOString();

    if (type === 'scanner_ready') {
      systemHealthState.qrScanner.status = 'active';
      systemHealthState.qrScanner.lastActiveAt = nowIso;
      systemHealthState.qrScanner.lastErrorMessage = '';
      if (typeof req.body?.facingMode === 'string') {
        systemHealthState.qrScanner.lastCameraFacing = req.body.facingMode.slice(0, 24);
      }
    } else if (type === 'scanner_error') {
      const errMsg = sanitizeTelemetryMessage(req.body?.message || 'Camera error');
      systemHealthState.qrScanner.status = 'error';
      systemHealthState.qrScanner.lastErrorMessage = errMsg;
      recordSystemHealthError('qr-scanner', 'CAMERA_ERROR', errMsg);
    } else if (type === 'entry_success') {
      systemHealthState.entryApi.totalCount += 1;
      systemHealthState.entryApi.successCount += 1;
      systemHealthState.entryApi.lastSuccessAt = nowIso;
      systemHealthState.qrScanner.status = 'active';
      systemHealthState.qrScanner.lastActiveAt = nowIso;
      systemHealthState.lastSuccessfulAttendance = {
        type: 'ENTRY',
        studentId: String(req.body?.studentId || '').slice(0, 64),
        studentName: String(req.body?.studentName || 'Student').slice(0, 120),
        batchTiming: String(req.body?.batchTiming || '').slice(0, 80),
        attendanceDate: String(req.body?.attendanceDate || getCurrentIstInfo().date).slice(0, 20),
        timestampIso: nowIso,
        recordedBy: authCheck.email,
      };
    } else if (type === 'entry_error') {
      const errMsg = sanitizeTelemetryMessage(req.body?.message || 'Entry write failed');
      systemHealthState.entryApi.totalCount += 1;
      systemHealthState.entryApi.errorCount += 1;
      systemHealthState.entryApi.lastErrorAt = nowIso;
      systemHealthState.entryApi.lastErrorMessage = errMsg;
      recordSystemHealthError('attendance-entry', 'ENTRY_ERROR', errMsg);
    } else if (type === 'exit_success') {
      systemHealthState.exitApi.totalCount += 1;
      systemHealthState.exitApi.successCount += 1;
      systemHealthState.exitApi.lastSuccessAt = nowIso;
      systemHealthState.qrScanner.status = 'active';
      systemHealthState.qrScanner.lastActiveAt = nowIso;
      systemHealthState.lastSuccessfulAttendance = {
        type: 'EXIT',
        studentId: String(req.body?.studentId || '').slice(0, 64),
        studentName: String(req.body?.studentName || 'Student').slice(0, 120),
        batchTiming: String(req.body?.batchTiming || '').slice(0, 80),
        attendanceDate: String(req.body?.attendanceDate || getCurrentIstInfo().date).slice(0, 20),
        timestampIso: nowIso,
        recordedBy: authCheck.email,
      };
    } else if (type === 'exit_error') {
      const errMsg = sanitizeTelemetryMessage(req.body?.message || 'Exit write failed');
      systemHealthState.exitApi.totalCount += 1;
      systemHealthState.exitApi.errorCount += 1;
      systemHealthState.exitApi.lastErrorAt = nowIso;
      systemHealthState.exitApi.lastErrorMessage = errMsg;
      recordSystemHealthError('attendance-exit', 'EXIT_ERROR', errMsg);
    }

    res.json({ ok: true });
  });

  app.post('/api/admin/system-health', async (req: Request, res: Response) => {
    const authCheck = await verifyAdminBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({
        ok: false,
        code: authCheck.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
        error: authCheck.error,
      });
      return;
    }

    const checkedAtIso = new Date().toISOString();
    const firebaseConfigured = Boolean(FIREBASE_CONFIG);
    let firestoreReachable = false;
    let firestoreLatencyMs: number | null = null;
    let firestoreMessage = 'Firebase configuration missing on server.';

    if (FIREBASE_CONFIG) {
      const startMs = Date.now();
      try {
        await fetchFirestorePublicDoc('settings', 'main');
        firestoreReachable = true;
        firestoreLatencyMs = Date.now() - startMs;
        firestoreMessage = `Connected to Firestore database (${FIREBASE_CONFIG.firestoreDatabaseId || '(default)'}) in ${firestoreLatencyMs} ms.`;
      } catch (err) {
        firestoreReachable = false;
        firestoreMessage = sanitizeTelemetryMessage(
          err instanceof Error ? err.message : 'Unable to reach Cloud Firestore.'
        );
        recordSystemHealthError('firestore-probe', 'PROBE_FAILED', firestoreMessage, 503);
      }
    }

    const deriveStatus = (
      errorCount: number,
      lastErrorAt: string | null,
      lastSuccessAt: string | null,
      fallback: 'healthy' | 'idle'
    ): 'healthy' | 'degraded' | 'error' | 'idle' => {
      if (!firestoreReachable) return 'error';
      if (errorCount > 0 && lastErrorAt && (!lastSuccessAt || lastErrorAt > lastSuccessAt)) {
        return 'degraded';
      }
      if (lastSuccessAt) return 'healthy';
      return fallback;
    };

    res.json({
      ok: true,
      checkedAtIso,
      serverUptimeSeconds: Math.floor((Date.now() - SERVER_BOOT_TIME_MS) / 1000),
      projectId: FIREBASE_CONFIG?.projectId || 'Not Configured',
      databaseId: FIREBASE_CONFIG?.firestoreDatabaseId || '(default)',
      firebaseConnection: {
        status: firebaseConfigured ? (firestoreReachable ? 'healthy' : 'error') : 'error',
        configured: firebaseConfigured,
        message: firebaseConfigured
          ? `Firebase project ${FIREBASE_CONFIG?.projectId} initialized.`
          : 'firebase-applet-config.json is missing or incomplete.',
      },
      firestoreStatus: {
        status: firestoreReachable ? 'healthy' : 'error',
        reachable: firestoreReachable,
        latencyMs: firestoreLatencyMs,
        message: firestoreMessage,
      },
      studentSearchApi: {
        status: deriveStatus(
          systemHealthState.studentSearchApi.errorCount,
          systemHealthState.studentSearchApi.lastErrorAt,
          systemHealthState.studentSearchApi.lastSuccessAt,
          'healthy'
        ),
        ...systemHealthState.studentSearchApi,
      },
      qrScanner: {
        ...systemHealthState.qrScanner,
      },
      entryApi: {
        status: deriveStatus(
          systemHealthState.entryApi.errorCount,
          systemHealthState.entryApi.lastErrorAt,
          systemHealthState.entryApi.lastSuccessAt,
          'healthy'
        ),
        ...systemHealthState.entryApi,
      },
      exitApi: {
        status: deriveStatus(
          systemHealthState.exitApi.errorCount,
          systemHealthState.exitApi.lastErrorAt,
          systemHealthState.exitApi.lastSuccessAt,
          'healthy'
        ),
        ...systemHealthState.exitApi,
      },
      rateLimiter: {
        mode: 'Removed for Student Tracking (direct Firestore lookup, zero OTP/rate-limit dependency)',
        windowSeconds: Math.floor(SEARCH_WINDOW_MS / 1000),
        maxSearchPerWindow: ATTENDANCE_SEARCH_MAX_ATTEMPTS,
        activeBuckets: searchBuckets.size,
      },
      lastSuccessfulAttendance: systemHealthState.lastSuccessfulAttendance,
      recentErrors: systemHealthState.recentErrors,
    });
  });

  // Catch unknown /api routes with JSON 404 (never fall through to HTML SPA)
  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({
      code: 'NOT_FOUND',
      error: 'API endpoint not found.',
    });
  });

  // Express JSON error handler for malformed payloads or unexpected API errors
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/')) {
      next(err);
      return;
    }
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    if (status === 400) {
      res.status(400).json({
        code: 'BAD_REQUEST',
        error: 'Invalid request payload.',
      });
      return;
    }
    recordSystemHealthError('api-server', 'UNHANDLED_API_ERROR', err, 503);
    res.status(503).json({
      code: 'SERVICE_UNAVAILABLE',
      error: 'Temporary server error. Please try again in a moment.',
    });
  });

  // -------------------------------------------------------------------------
  // Vite Middleware (Dev) / Static Dist (Production)
  // -------------------------------------------------------------------------
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT} (${IS_PRODUCTION ? 'production' : 'development'})`);
  });
}

void startServer();
