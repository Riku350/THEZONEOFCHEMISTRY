// Shared client helpers for Admission Tracking Search, Attendance Search,
// Staff ID Card Authorization, and Admin System Health telemetry.

import { doc, getDoc } from 'firebase/firestore';
import { getClientIstNow } from './attendanceUtils';
import { auth, db } from './firebase';
import {
  fetchPublicAttendanceHolidays,
  fetchStudentAttendanceById,
  fetchTrackingProfileByApplicationNumber,
  lookupActiveStudentsForAttendanceById,
  lookupActiveStudentsForAttendanceByMobile,
  lookupTrackingIndexById,
  lookupTrackingIndexByMobile,
  normalizeApplicationRef,
  normalizeIndianMobile,
  normalizeStudentId,
  sha256Hex,
} from './firestoreService';
import type {
  AdmissionStage,
  ApplicationStatus,
  StudentRecord,
  StudentStatus,
  StudentTrackingProfile,
  SystemHealthSnapshot,
} from '../types';



const FALLBACK_WINDOW_MS = 5 * 60 * 1000;
const FALLBACK_SEARCH_MAX = 30;
const FALLBACK_REPORT_MAX = 60;
const fallbackBuckets = new Map<string, number[]>();

function checkFallbackRateLimit(
  bucketKey: string,
  maxAllowed: number
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  const now = Date.now();
  const cutoff = now - FALLBACK_WINDOW_MS;
  let recent = (fallbackBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);

  try {
    const storageKey = `zoc_rl_${bucketKey}`;
    const raw = window.sessionStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const stored = parsed.filter((n): n is number => typeof n === 'number' && n > cutoff);
        if (stored.length > recent.length) recent = stored;
      }
    }
  } catch {
    // Ignore storage restriction in sandboxed iframes
  }

  if (recent.length >= maxAllowed) {
    fallbackBuckets.set(bucketKey, recent);
    const oldest = recent[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + FALLBACK_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  recent.push(now);
  fallbackBuckets.set(bucketKey, recent);
  try {
    window.sessionStorage.setItem(`zoc_rl_${bucketKey}`, JSON.stringify(recent));
  } catch {
    // Ignore storage quota errors
  }
  return { allowed: true };
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 10000
): Promise<{ response: Response; json: Record<string, unknown> | null; isJson: boolean }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(init.headers || {}),
      },
    });
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const isJson = contentType.includes('application/json');
    if (!isJson) {
      return { response, json: null, isJson: false };
    }
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { response, json, isJson: json !== null };
  } finally {
    window.clearTimeout(timer);
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}



/**
 * Classifies Firestore connectivity / offline / backend errors so UI can display an
 * accurate Firebase service error instead of mistaking an outage for "no records".
 */
export function isFirebaseUnavailableError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err ?? '').toLowerCase();
  return (
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('network') ||
    msg.includes('failed to get document') ||
    msg.includes('deadline-exceeded') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('permission-denied') ||
    msg.includes('permission_denied') ||
    msg.includes('quota')
  );
}

export interface AttendanceSearchStudentDto {
  studentId: string;
  studentName: string;
  fatherName: string;
  studentClass: string;
  course: string;
  batch: string;
  maskedMobile: string;
  photoUrl?: string;
  photoDataUrl?: string;
  enrolledDate?: string;
  attendanceKeyHash: string;
  reportToken?: string;
  /** Non-persisted client-only fallback for static/shared host year-switch ledger lookups */
  _legacyMobile?: string;
}

export interface AttendanceSearchHolidayDto {
  id: string;
  date: string;
  title: string;
  batchId: string;
  dayType: 'Holiday' | 'NotScheduled';
}

export interface AttendanceSearchServerIst {
  date: string;
  time: string;
  iso: string;
  epochMs: number;
  year: number;
  month: number;
  day: number;
  weekday: number;
  timezone: string;
}

export type AttendanceSearchApiResult =
  | {
      ok: true;
      serverIst: AttendanceSearchServerIst;
      year: number;
      students: AttendanceSearchStudentDto[];
      attendance: {
        id: string;
        studentId: string;
        year: number;
        batchId: string;
        batchTiming: string;
        enrolledDate?: string;
        scheduledDays: number[];
        records: Record<
          string,
          {
            status: 'Present' | 'Absent';
            entryTimeMs?: number | null;
            exitTimeMs?: number | null;
            batchTiming?: string;
          }
        >;
      } | null;
      hasAttendanceRecords: boolean;
      holidays: AttendanceSearchHolidayDto[];
    }
  | {
      ok: false;
      code:
        | 'INVALID_MOBILE'
        | 'INVALID_STUDENT_ID'
        | 'APPLICATION_NUMBER_NOT_STUDENT_ID'
        | 'STUDENT_NOT_FOUND'
        | 'RATE_LIMITED'
        | 'SERVICE_UNAVAILABLE';
      retryAfterSeconds?: number;
      message: string;
    };

/**
 * Direct rules-protected Firestore Web SDK lookup used ONLY as a resilient fail-safe
 * when the Express /api/* proxy is unmounted (e.g., static shared hosting 404/302 HTML)
 * or temporarily restarting. Enforces the exact same input validation, SHA-256 hashed
 * lookup collections, approved-and-active filtering, and sliding-window rate limit.
 */
async function fallbackDirectFirestoreAttendanceSearch(params: {
  mode: 'mobile' | 'id';
  query: string;
  year?: number;
}): Promise<AttendanceSearchApiResult> {
  const ist = getClientIstNow();
  const targetYear =
    typeof params.year === 'number' &&
    Number.isInteger(params.year) &&
    params.year >= 2020 &&
    params.year <= 2100
      ? params.year
      : ist.year;

  let normalizedMobile = '';
  let normalizedId = '';

  if (params.mode === 'mobile') {
    const check = normalizeIndianMobile(params.query);
    if (!check.ok) {
      return { ok: false, code: 'INVALID_MOBILE', message: check.error };
    }
    normalizedMobile = check.mobile10;
  } else {
    const check = normalizeStudentId(params.query);
    if (!check.ok) {
      return {
        ok: false,
        code: check.isApplicationNumber
          ? 'APPLICATION_NUMBER_NOT_STUDENT_ID'
          : 'INVALID_STUDENT_ID',
        message: check.error,
      };
    }
    normalizedId = check.studentId;
  }

  const rl = checkFallbackRateLimit('attendance_search', FALLBACK_SEARCH_MAX);
  if (!rl.allowed) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      retryAfterSeconds: rl.retryAfterSeconds,
      message: `Too many search attempts. Please wait ${rl.retryAfterSeconds} seconds before trying again.`,
    };
  }

  try {
    const matched =
      params.mode === 'mobile'
        ? await lookupActiveStudentsForAttendanceByMobile(normalizedMobile)
        : await lookupActiveStudentsForAttendanceById(normalizedId);

    if (!matched || matched.length === 0) {
      return {
        ok: false,
        code: 'STUDENT_NOT_FOUND',
        message: 'Student Not Found.',
      };
    }

    const students: AttendanceSearchStudentDto[] = matched.map((m) => ({
      studentId: m.studentId,
      studentName: m.studentName,
      fatherName: m.fatherName,
      studentClass: m.studentClass,
      course: m.course,
      batch: m.batch,
      maskedMobile: m.maskedMobile,
      photoUrl: m.photoUrl || '',
      photoDataUrl: m.photoDataUrl || '',
      enrolledDate: m.enrolledDate || '',
      attendanceKeyHash: m.attendanceKeyHash,
      _legacyMobile: normalizedMobile || m._legacyMobile || undefined,
    }));

    let attendance: Extract<AttendanceSearchApiResult, { ok: true }>['attendance'] = null;
    const rawHolidays = await fetchPublicAttendanceHolidays();
    const holidays: AttendanceSearchHolidayDto[] = rawHolidays.map((h) => ({
      id: h.id,
      date: h.date,
      title: h.title,
      batchId: h.batchId,
      dayType: h.dayType,
    }));

    if (students.length === 1) {
      const ledger = await fetchStudentAttendanceById(
        students[0].studentId,
        targetYear,
        students[0]._legacyMobile
      );
      if (ledger) {
        attendance = {
          id: ledger.id,
          studentId: ledger.studentId,
          year: ledger.year,
          batchId: ledger.batchId,
          batchTiming: ledger.batchTiming,
          enrolledDate: ledger.enrolledDate || '',
          scheduledDays: Array.isArray(ledger.scheduledDays) ? ledger.scheduledDays : [],
          records: ledger.records || {},
        };
      }
    }

    const recordCount = attendance?.records ? Object.keys(attendance.records).length : 0;

    return {
      ok: true,
      serverIst: {
        date: ist.date,
        time: ist.time,
        iso: ist.iso,
        epochMs: ist.epochMs,
        year: ist.year,
        month: ist.month,
        day: ist.day,
        weekday: ist.weekday,
        timezone: 'Asia/Kolkata',
      },
      year: targetYear,
      students,
      attendance,
      hasAttendanceRecords: recordCount > 0,
      holidays,
    };
  } catch (err) {
    console.error('[attendance-fallback] Firestore lookup failed:', err);
    return {
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      message: isFirebaseUnavailableError(err)
        ? 'Database Temporarily Unavailable. Please check your internet connection and try again.'
        : 'Server Temporarily Unavailable. Please try again in a moment.',
    };
  }
}

export async function searchStudentAttendanceApi(params: {
  mode: 'mobile' | 'id';
  query: string;
  year?: number;
}): Promise<AttendanceSearchApiResult> {
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { response, json, isJson } = await fetchJsonWithTimeout(
        '/api/attendance/search',
        {
          method: 'POST',
          body: JSON.stringify(params),
        },
        10000
      );

      if (response.ok && isJson && json && json.ok === true && Array.isArray(json.students)) {
        return {
          ok: true,
          serverIst: json.serverIst as AttendanceSearchServerIst,
          year: Number(json.year) || new Date().getFullYear(),
          students: json.students as AttendanceSearchStudentDto[],
          attendance: (json.attendance ?? null) as Extract<
            AttendanceSearchApiResult,
            { ok: true }
          >['attendance'],
          hasAttendanceRecords: Boolean(json.hasAttendanceRecords),
          holidays: Array.isArray(json.holidays)
            ? (json.holidays as AttendanceSearchHolidayDto[])
            : [],
        };
      }

      // Strictly honor authoritative JSON verdicts from Express backend
      if (response.status === 404 && isJson && json) {
        return {
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          message: typeof json.error === 'string' && json.error ? json.error : 'Student Not Found.',
        };
      }

      if (response.status === 400 && isJson && json) {
        const rawCode = typeof json.code === 'string' ? json.code : '';
        const code =
          rawCode === 'INVALID_MOBILE' ||
          rawCode === 'INVALID_STUDENT_ID' ||
          rawCode === 'APPLICATION_NUMBER_NOT_STUDENT_ID'
            ? rawCode
            : params.mode === 'mobile'
            ? 'INVALID_MOBILE'
            : 'INVALID_STUDENT_ID';
        return {
          ok: false,
          code,
          message:
            typeof json.error === 'string' && json.error
              ? json.error
              : params.mode === 'mobile'
              ? 'Invalid Mobile Number.'
              : 'Invalid Student ID.',
        };
      }

      if (response.status === 429 && isJson && json) {
        const waitSec = Math.max(1, Number(json.retryAfterSeconds) || 30);
        return {
          ok: false,
          code: 'RATE_LIMITED',
          retryAfterSeconds: waitSec,
          message:
            typeof json.error === 'string' && json.error
              ? json.error
              : `Too many search attempts. Please wait ${waitSec} seconds before retrying.`,
        };
      }

      // If /api/* returned non-JSON HTML (e.g., static host 404 or proxy 302), switch to fail-safe immediately
      if (!isJson) {
        return fallbackDirectFirestoreAttendanceSearch(params);
      }

      const isTransient = response.status === 502 || response.status === 503 || response.status === 504;
      if (isTransient && attempt < maxAttempts) {
        await delayMs(400);
        continue;
      }

      // Backend temporarily unavailable after retry -> fail-safe direct rules-protected Firestore lookup
      return fallbackDirectFirestoreAttendanceSearch(params);
    } catch {
      if (attempt < maxAttempts) {
        await delayMs(400);
        continue;
      }
      return fallbackDirectFirestoreAttendanceSearch(params);
    }
  }

  return fallbackDirectFirestoreAttendanceSearch(params);
}

export type AttendanceReportApiResult =
  | {
      ok: true;
      year: number;
      attendance: Extract<AttendanceSearchApiResult, { ok: true }>['attendance'];
      hasAttendanceRecords: boolean;
    }
  | {
      ok: false;
      code: 'INVALID_STUDENT_ID' | 'RATE_LIMITED' | 'SERVICE_UNAVAILABLE';
      retryAfterSeconds?: number;
      message: string;
    };

async function fallbackDirectFirestoreAttendanceReport(params: {
  studentId: string;
  year: number;
  legacyMobile?: string;
}): Promise<AttendanceReportApiResult> {
  const idCheck = normalizeStudentId(params.studentId);
  if (!idCheck.ok) {
    return { ok: false, code: 'INVALID_STUDENT_ID', message: idCheck.error };
  }

  const rl = checkFallbackRateLimit('attendance_report', FALLBACK_REPORT_MAX);
  if (!rl.allowed) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      retryAfterSeconds: rl.retryAfterSeconds,
      message: `Too many requests. Please wait ${rl.retryAfterSeconds} seconds.`,
    };
  }

  try {
    const ledger = await fetchStudentAttendanceById(
      idCheck.studentId,
      params.year,
      params.legacyMobile
    );
    const attendance = ledger
      ? {
          id: ledger.id,
          studentId: ledger.studentId,
          year: ledger.year,
          batchId: ledger.batchId,
          batchTiming: ledger.batchTiming,
          enrolledDate: ledger.enrolledDate || '',
          scheduledDays: Array.isArray(ledger.scheduledDays) ? ledger.scheduledDays : [],
          records: ledger.records || {},
        }
      : null;
    const recordCount = attendance?.records ? Object.keys(attendance.records).length : 0;
    return {
      ok: true,
      year: params.year,
      attendance,
      hasAttendanceRecords: recordCount > 0,
    };
  } catch (err) {
    console.error('[attendance-report-fallback] Firestore lookup failed:', err);
    return {
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      message: isFirebaseUnavailableError(err)
        ? 'Database Temporarily Unavailable. Please check your internet connection and retry.'
        : 'Server Temporarily Unavailable. Please try again in a moment.',
    };
  }
}

export async function fetchStudentAttendanceReportApi(params: {
  studentId: string;
  year: number;
  reportToken?: string;
  legacyMobile?: string;
}): Promise<AttendanceReportApiResult> {
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { response, json, isJson } = await fetchJsonWithTimeout(
        '/api/attendance/report',
        {
          method: 'POST',
          body: JSON.stringify({
            studentId: params.studentId,
            year: params.year,
            reportToken: params.reportToken,
          }),
        },
        10000
      );

      if (response.ok && isJson && json && json.ok === true) {
        return {
          ok: true,
          year: Number(json.year) || params.year,
          attendance: (json.attendance ?? null) as Extract<
            AttendanceSearchApiResult,
            { ok: true }
          >['attendance'],
          hasAttendanceRecords: Boolean(json.hasAttendanceRecords),
        };
      }

      if (response.status === 429 && isJson && json) {
        const waitSec = Math.max(1, Number(json.retryAfterSeconds) || 30);
        return {
          ok: false,
          code: 'RATE_LIMITED',
          retryAfterSeconds: waitSec,
          message:
            typeof json.error === 'string' && json.error
              ? json.error
              : `Too many requests. Please wait ${waitSec} seconds.`,
        };
      }

      if (response.status === 400 && isJson && json) {
        return {
          ok: false,
          code: 'INVALID_STUDENT_ID',
          message: typeof json.error === 'string' && json.error ? json.error : 'Invalid Student ID.',
        };
      }

      if (!isJson) {
        return fallbackDirectFirestoreAttendanceReport(params);
      }

      const isTransient = response.status === 502 || response.status === 503 || response.status === 504;
      if (isTransient && attempt < maxAttempts) {
        await delayMs(400);
        continue;
      }

      return fallbackDirectFirestoreAttendanceReport(params);
    } catch {
      if (attempt < maxAttempts) {
        await delayMs(400);
        continue;
      }
      return fallbackDirectFirestoreAttendanceReport(params);
    }
  }

  return fallbackDirectFirestoreAttendanceReport(params);
}

// =============================================================================
// Unified Admission Tracking Search API (3 Modes: Mobile, Student ID, App Ref)
// =============================================================================
export type AdmissionSearchMode = 'mobile' | 'studentId' | 'applicationRef';

export interface PublicTrackingRecordDto {
  applicationNumber: string;
  studentId: string;
  studentName: string;
  fatherName: string;
  studentClass: string;
  course: string;
  batch: string;
  batchName?: string;
  batchTiming?: string;
  academicSession: string;
  status: ApplicationStatus;
  admissionStage: AdmissionStage;
  studentStatus: '' | StudentStatus;
  maskedMobile: string;
  photoUrl: string;
  photoDataUrl: string;
  remarks: string;
  submittedAt: string | null;
  updatedAt: string | null;
}

export interface LegacyIndexSummaryDto {
  applicationNumber: string;
  course: string;
  admissionStage: AdmissionStage;
  hasStudentId: boolean;
  maskedMobile: string;
}

export type AdmissionTrackingSearchResult =
  | {
      ok: true;
      mode: AdmissionSearchMode;
      maskedMobile: string;
      records: PublicTrackingRecordDto[];
      needsLegacyMobileConfirmation?: boolean;
      indexSummary?: LegacyIndexSummaryDto;
    }
  | {
      ok: false;
      code:
        | 'INVALID_MOBILE'
        | 'INVALID_STUDENT_ID'
        | 'INVALID_APPLICATION_REF'
        | 'APPLICATION_NUMBER_NOT_STUDENT_ID'
        | 'STUDENT_ID_NOT_APPLICATION_REF'
        | 'APPLICATION_NOT_FOUND'
        | 'MOBILE_MISMATCH'
        | 'SERVICE_UNAVAILABLE';
      message: string;
    };

function sanitizeTrackingProfileClient(
  profile: StudentTrackingProfile,
  fallbackMaskedMobile = ''
): PublicTrackingRecordDto {
  const sid = (profile.studentId || '').trim().toUpperCase();
  const status: ApplicationStatus =
    profile.status === 'approved' || profile.status === 'rejected' ? profile.status : 'pending';
  const stuStatus: '' | StudentStatus =
    profile.studentStatus === 'active' || profile.studentStatus === 'suspended'
      ? profile.studentStatus
      : '';

  return {
    applicationNumber: (profile.applicationNumber || '').trim().toUpperCase(),
    studentId: sid,
    studentName: (profile.studentName || 'Student').trim(),
    fatherName: (profile.fatherName || '—').trim(),
    studentClass: (profile.studentClass || '—').trim(),
    course: (profile.course || 'Chemistry').trim(),
    batch: (profile.batch || 'Regular Batch').trim(),
    batchName: (profile.batch || 'Regular Batch').trim(),
    batchTiming: (profile.batch || 'Regular Batch').trim(),
    academicSession: (profile.academicSession || '2026–2027').trim(),
    status,
    admissionStage:
      profile.admissionStage ||
      (status === 'approved'
        ? sid
          ? 'Student ID Generated'
          : 'Approved'
        : status === 'rejected'
        ? 'Rejected'
        : 'Application Submitted'),
    studentStatus: stuStatus,
    maskedMobile: fallbackMaskedMobile || '******',
    photoUrl: profile.photoUrl || '',
    photoDataUrl: profile.photoDataUrl || '',
    remarks: profile.remarks || '',
    submittedAt: profile.submittedAt?.toDate ? profile.submittedAt.toDate().toISOString() : null,
    updatedAt: profile.updatedAt?.toDate ? profile.updatedAt.toDate().toISOString() : null,
  };
}

async function fallbackDirectFirestoreAdmissionSearch(params: {
  mode: AdmissionSearchMode;
  query: string;
  legacyMobile?: string;
}): Promise<AdmissionTrackingSearchResult> {
  let normalizedMobile = '';
  let normalizedStudentId = '';
  let normalizedAppRef = '';
  let normalizedLegacyMobile = '';

  if (params.mode === 'mobile') {
    const check = normalizeIndianMobile(params.query);
    if (!check.ok) {
      return { ok: false, code: 'INVALID_MOBILE', message: check.error };
    }
    normalizedMobile = check.mobile10;
  } else if (params.mode === 'studentId') {
    const check = normalizeStudentId(params.query);
    if (!check.ok) {
      return {
        ok: false,
        code: check.isApplicationNumber
          ? 'APPLICATION_NUMBER_NOT_STUDENT_ID'
          : 'INVALID_STUDENT_ID',
        message: check.error,
      };
    }
    normalizedStudentId = check.studentId;
  } else {
    const check = normalizeApplicationRef(params.query);
    if (!check.ok) {
      return {
        ok: false,
        code: check.isStudentId
          ? 'STUDENT_ID_NOT_APPLICATION_REF'
          : 'INVALID_APPLICATION_REF',
        message: check.error,
      };
    }
    normalizedAppRef = check.applicationRef;
  }

  if (params.legacyMobile && params.legacyMobile.trim()) {
    const legCheck = normalizeIndianMobile(params.legacyMobile);
    if (!legCheck.ok) {
      return { ok: false, code: 'INVALID_MOBILE', message: legCheck.error };
    }
    normalizedLegacyMobile = legCheck.mobile10;
  }

  try {
    const resolvedMap = new Map<string, PublicTrackingRecordDto>();

    if (params.mode === 'mobile') {
      const masked = `******${normalizedMobile.slice(-4)}`;
      const idx = await lookupTrackingIndexByMobile(normalizedMobile);
      if (idx && Array.isArray(idx.entries)) {
        for (const entry of idx.entries) {
          const prof = await fetchTrackingProfileByApplicationNumber(
            entry.applicationNumber,
            normalizedMobile
          );
          if (prof) {
            const dto = sanitizeTrackingProfileClient(prof, masked);
            resolvedMap.set(dto.applicationNumber || entry.applicationNumber, dto);
          }
        }
      }

      const attMatches = await lookupActiveStudentsForAttendanceByMobile(normalizedMobile);
      for (const m of attMatches) {
        const alreadyFound = Array.from(resolvedMap.values()).some(
          (r) => r.studentId.toUpperCase() === m.studentId.toUpperCase()
        );
        if (alreadyFound) continue;
        const prof = await fetchTrackingProfileByApplicationNumber(m.studentId, normalizedMobile);
        if (prof) {
          const dto = sanitizeTrackingProfileClient(prof, masked);
          resolvedMap.set(dto.applicationNumber || dto.studentId || m.studentId, dto);
        } else {
          resolvedMap.set(m.studentId, {
            applicationNumber: m.studentId,
            studentId: m.studentId,
            studentName: m.studentName,
            fatherName: m.fatherName,
            studentClass: m.studentClass,
            course: m.course,
            batch: m.batch,
            batchName: m.batch,
            batchTiming: m.batch,
            academicSession: '2026–2027',
            status: 'approved',
            admissionStage: 'Student ID Generated',
            studentStatus: 'active',
            maskedMobile: m.maskedMobile || masked,
            photoUrl: m.photoUrl || '',
            photoDataUrl: m.photoDataUrl || '',
            remarks: '',
            submittedAt: null,
            updatedAt: null,
          });
        }
      }

      const records = Array.from(resolvedMap.values());
      if (records.length === 0) {
        return { ok: false, code: 'APPLICATION_NOT_FOUND', message: 'Application Not Found.' };
      }
      return { ok: true, mode: params.mode, maskedMobile: masked, records };
    }

    const code = params.mode === 'studentId' ? normalizedStudentId : normalizedAppRef;
    const idx = await lookupTrackingIndexById(code);
    if (idx && Array.isArray(idx.entries) && idx.entries.length > 0) {
      const masked = idx.maskedMobile || '******';
      if (normalizedLegacyMobile && idx.mobileHash) {
        const suppliedHash = await sha256Hex(normalizedLegacyMobile);
        if (suppliedHash !== idx.mobileHash) {
          return {
            ok: false,
            code: 'MOBILE_MISMATCH',
            message: `Registered mobile mismatch. Please enter the 10-digit mobile number ending in ${masked.slice(-4)}.`,
          };
        }
      }

      for (const entry of idx.entries) {
        const prof =
          (await fetchTrackingProfileByApplicationNumber(
            entry.applicationNumber,
            normalizedLegacyMobile || undefined
          )) ||
          (params.mode === 'studentId'
            ? await fetchTrackingProfileByApplicationNumber(
                code,
                normalizedLegacyMobile || undefined
              )
            : null);
        if (prof) {
          const dto = sanitizeTrackingProfileClient(prof, masked);
          resolvedMap.set(dto.applicationNumber || dto.studentId || code, dto);
        }
      }

      const records = Array.from(resolvedMap.values());
      if (records.length > 0) {
        return { ok: true, mode: params.mode, maskedMobile: masked, records };
      }

      const first = idx.entries[0];
      return {
        ok: true,
        mode: params.mode,
        maskedMobile: masked,
        needsLegacyMobileConfirmation: true,
        indexSummary: {
          applicationNumber: first.applicationNumber,
          course: first.course,
          admissionStage: first.admissionStage,
          hasStudentId: Boolean(first.hasStudentId),
          maskedMobile: masked,
        },
        records: [],
      };
    }

    const directProf = await fetchTrackingProfileByApplicationNumber(
      code,
      normalizedLegacyMobile || undefined
    );
    if (directProf) {
      const dto = sanitizeTrackingProfileClient(directProf, '******');
      return { ok: true, mode: params.mode, maskedMobile: dto.maskedMobile, records: [dto] };
    }

    return { ok: false, code: 'APPLICATION_NOT_FOUND', message: 'Application Not Found.' };
  } catch (err) {
    console.error('[tracking-fallback] Direct Firestore lookup failed:', err);
    return {
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Temporary Server Error. Please try again in a moment.',
    };
  }
}

export async function searchAdmissionTrackingApi(params: {
  mode: AdmissionSearchMode;
  query: string;
  legacyMobile?: string;
}): Promise<AdmissionTrackingSearchResult> {
  const maxAttempts = 2;
  let optionalAuthHeader: Record<string, string> = {};
  try {
    const currentUser = auth.currentUser;
    if (currentUser && currentUser.emailVerified) {
      const token = await currentUser.getIdToken();
      if (token) {
        optionalAuthHeader = { Authorization: `Bearer ${token}` };
      }
    }
  } catch {
    // Public search works without authentication
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { response, json, isJson } = await fetchJsonWithTimeout(
        '/api/tracking/search',
        {
          method: 'POST',
          headers: optionalAuthHeader,
          body: JSON.stringify(params),
        },
        10000
      );

      if (response.ok && isJson && json && json.ok === true) {
        return {
          ok: true,
          mode: (json.mode as AdmissionSearchMode) || params.mode,
          maskedMobile: typeof json.maskedMobile === 'string' ? json.maskedMobile : '******',
          records: Array.isArray(json.records)
            ? (json.records as PublicTrackingRecordDto[])
            : [],
          needsLegacyMobileConfirmation: Boolean(json.needsLegacyMobileConfirmation),
          indexSummary: json.indexSummary as LegacyIndexSummaryDto | undefined,
        };
      }

      if (response.status === 404 && isJson && json) {
        return {
          ok: false,
          code: 'APPLICATION_NOT_FOUND',
          message: typeof json.error === 'string' && json.error ? json.error : 'Application Not Found.',
        };
      }

      if (response.status === 400 && isJson && json) {
        const rawCode = typeof json.code === 'string' ? json.code : '';
        const allowedCodes = new Set([
          'INVALID_MOBILE',
          'INVALID_STUDENT_ID',
          'INVALID_APPLICATION_REF',
          'APPLICATION_NUMBER_NOT_STUDENT_ID',
          'STUDENT_ID_NOT_APPLICATION_REF',
          'MOBILE_MISMATCH',
        ]);
        const code = (
          allowedCodes.has(rawCode)
            ? rawCode
            : params.mode === 'mobile'
            ? 'INVALID_MOBILE'
            : params.mode === 'studentId'
            ? 'INVALID_STUDENT_ID'
            : 'INVALID_APPLICATION_REF'
        ) as Extract<AdmissionTrackingSearchResult, { ok: false }>['code'];
        return {
          ok: false,
          code,
          message: typeof json.error === 'string' && json.error ? json.error : 'Invalid search input.',
        };
      }

      if (!isJson) {
        return fallbackDirectFirestoreAdmissionSearch(params);
      }

      const isTransient = response.status === 502 || response.status === 503 || response.status === 504;
      if (isTransient && attempt < maxAttempts) {
        await delayMs(400);
        continue;
      }

      return fallbackDirectFirestoreAdmissionSearch(params);
    } catch {
      if (attempt < maxAttempts) {
        await delayMs(400);
        continue;
      }
      return fallbackDirectFirestoreAdmissionSearch(params);
    }
  }

  return fallbackDirectFirestoreAdmissionSearch(params);
}

export type StaffIdCardAccessResult =
  | {
      ok: true;
      authorizedRole: 'admin' | 'teacher';
      student: StudentRecord;
    }
  | {
      ok: false;
      code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'STUDENT_NOT_FOUND' | 'SERVICE_UNAVAILABLE';
      message: string;
    };

/**
 * Verifies with the Express backend and Firebase Security Rules that the currently signed-in
 * user is an authorized Admin or active verified Teacher before rendering or downloading
 * any Student ID Card. Strictly FAIL-CLOSED for unauthenticated or student callers.
 */
export async function authorizeStaffIdCardAccess(
  studentId: string,
  fallbackStudent: StudentRecord
): Promise<StaffIdCardAccessResult> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Authorized Admin or Teacher login is required to view or download Student ID Cards.',
    };
  }

  let idToken = '';
  try {
    idToken = await currentUser.getIdToken();
  } catch {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Unable to verify your staff session. Please sign in again.',
    };
  }

  if (!idToken) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Missing authentication token.',
    };
  }

  try {
    const { response, json, isJson } = await fetchJsonWithTimeout(
      '/api/staff/id-card-access',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ studentId }),
      },
      10000
    );

    if (response.ok && isJson && json && json.ok === true && json.student) {
      const s = json.student as Record<string, unknown>;
      const role = json.authorizedRole === 'teacher' ? 'teacher' : 'admin';
      return {
        ok: true,
        authorizedRole: role,
        student: {
          ...fallbackStudent,
          id: typeof s.id === 'string' && s.id ? s.id : fallbackStudent.id,
          studentId: typeof s.studentId === 'string' && s.studentId ? s.studentId : fallbackStudent.studentId,
          applicationId:
            typeof s.applicationId === 'string' ? s.applicationId : fallbackStudent.applicationId,
          applicationNumber:
            typeof s.applicationNumber === 'string'
              ? s.applicationNumber
              : fallbackStudent.applicationNumber,
          securityCode:
            typeof s.securityCode === 'string' ? s.securityCode : fallbackStudent.securityCode,
          qrToken: typeof s.qrToken === 'string' && s.qrToken ? s.qrToken : fallbackStudent.qrToken,
          studentName:
            typeof s.studentName === 'string' && s.studentName
              ? s.studentName
              : fallbackStudent.studentName,
          studentMobile:
            typeof s.studentMobile === 'string' ? s.studentMobile : fallbackStudent.studentMobile,
          fatherName:
            typeof s.fatherName === 'string' ? s.fatherName : fallbackStudent.fatherName,
          studentClass:
            typeof s.studentClass === 'string' ? s.studentClass : fallbackStudent.studentClass,
          course: typeof s.course === 'string' ? s.course : fallbackStudent.course,
          batch: typeof s.batch === 'string' ? s.batch : fallbackStudent.batch,
          photoUrl: typeof s.photoUrl === 'string' ? s.photoUrl : fallbackStudent.photoUrl,
          photoMediaId:
            typeof s.photoMediaId === 'string' ? s.photoMediaId : fallbackStudent.photoMediaId,
          status: s.status === 'suspended' ? 'suspended' : 'active',
          academicSession:
            typeof s.academicSession === 'string'
              ? s.academicSession
              : fallbackStudent.academicSession,
        },
      };
    }

    if (response.status === 401) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message:
          (isJson && typeof json?.error === 'string' && json.error) ||
          'Authorized Admin or Teacher login is required.',
      };
    }

    if (response.status === 403) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message:
          (isJson && typeof json?.error === 'string' && json.error) ||
          'Student ID Card access is restricted strictly to authorized Admins and Teachers.',
      };
    }

    if (response.status === 404) {
      return {
        ok: false,
        code: 'STUDENT_NOT_FOUND',
        message:
          (isJson && typeof json?.error === 'string' && json.error) || 'Student record not found.',
      };
    }

    // Fail-safe ONLY if Express /api/* is unmounted on static hosting (non-JSON HTML):
    // verify directly against Firestore Security Rules (allow get: if isAdmin() || isTeacher())
    if (!isJson) {
      const snap = await getDoc(doc(db, 'students', studentId));
      if (!snap.exists()) {
        return {
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          message: 'Student record not found.',
        };
      }
      return {
        ok: true,
        authorizedRole: 'admin',
        student: { ...fallbackStudent, id: snap.id, ...snap.data() } as StudentRecord,
      };
    }

    return {
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      message:
        (isJson && typeof json?.error === 'string' && json.error) ||
        'Unable to verify Student ID Card permissions. Please try again.',
    };
  } catch {
    // If server is unreachable, verify directly against Firestore Security Rules (still strictly enforced)
    try {
      const snap = await getDoc(doc(db, 'students', studentId));
      if (!snap.exists()) {
        return {
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          message: 'Student record not found.',
        };
      }
      return {
        ok: true,
        authorizedRole: 'admin',
        student: { ...fallbackStudent, id: snap.id, ...snap.data() } as StudentRecord,
      };
    } catch {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: 'Permission denied. Student ID Cards are accessible only to authorized Admins and Teachers.',
      };
    }
  }
}

export async function reportAdminTelemetryEvent(payload: {
  type:
    | 'scanner_ready'
    | 'scanner_error'
    | 'entry_success'
    | 'entry_error'
    | 'exit_success'
    | 'exit_error';
  facingMode?: string;
  studentId?: string;
  studentName?: string;
  batchTiming?: string;
  attendanceDate?: string;
  message?: string;
}): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return;
  try {
    const idToken = await currentUser.getIdToken();
    if (!idToken) return;
    await fetchJsonWithTimeout(
      '/api/admin/telemetry/event',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: JSON.stringify(payload),
      },
      4000
    );
  } catch {
    // Non-blocking operational telemetry
  }
}

export async function fetchAdminSystemHealth(): Promise<
  { ok: true; data: SystemHealthSnapshot } | { ok: false; error: string }
> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    return { ok: false, error: 'Verified Admin login is required to view System Health.' };
  }
  try {
    const idToken = await currentUser.getIdToken();
    const { response, json, isJson } = await fetchJsonWithTimeout(
      '/api/admin/system-health',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({}),
      },
      10000
    );
    if (response.ok && isJson && json && json.ok === true) {
      return { ok: true, data: json as unknown as SystemHealthSnapshot };
    }
    return {
      ok: false,
      error:
        (isJson && typeof json?.error === 'string' && json.error) ||
        `Health endpoint returned HTTP ${response.status}.`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach System Health API.',
    };
  }
}


