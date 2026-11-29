import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  FileText,
  Hash,
  IdCard,
  Loader2,
  Phone,
  RotateCcw,
  Search,
  ShieldCheck,
  User,
  XCircle,
} from 'lucide-react';
import {
  normalizeApplicationRef,
  normalizeIndianMobile,
  normalizeStudentId,
} from '../lib/firestoreService';
import { downloadIdCardPdf } from '../lib/idCardRenderer';
import {
  AdmissionSearchMode,
  LegacyIndexSummaryDto,
  PublicTrackingRecordDto,
  searchAdmissionTrackingApi,
} from '../lib/trackingApi';
import { AdmissionStage, InstituteSettings, StudentRecord } from '../types';
import { DigitalIdCardModal } from './DigitalIdCardModal';

interface TrackMyAdmissionProps {
  settings: InstituteSettings;
  compact?: boolean;
}

const PROGRESS_STAGES: AdmissionStage[] = [
  'Application Submitted',
  'Under Review',
  'Approved',
  'Student ID Generated',
];

function getStageRank(stage: AdmissionStage): number {
  switch (stage) {
    case 'Application Submitted':
      return 0;
    case 'Under Review':
      return 1;
    case 'Approved':
      return 2;
    case 'Student ID Generated':
      return 3;
    case 'Rejected':
      return -1;
  }
}

function getStageColorClasses(stage: AdmissionStage): string {
  switch (stage) {
    case 'Student ID Generated':
    case 'Approved':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'Rejected':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'Under Review':
      return 'bg-violet-50 text-violet-700 border-violet-200';
    default:
      return 'bg-amber-50 text-amber-700 border-amber-200';
  }
}

function buildStudentRecordForIdCard(profile: PublicTrackingRecordDto): StudentRecord {
  const safeStudentId = profile.studentId || profile.applicationNumber;
  return {
    id: safeStudentId,
    studentId: safeStudentId,
    applicationId: profile.applicationNumber,
    applicationNumber: profile.applicationNumber,
    securityCode: profile.securityCode || '0000',
    qrToken: profile.qrToken || `ZOC:${safeStudentId}`,
    studentName: profile.studentName,
    studentMobile: profile.maskedMobile || '—',
    fatherName: profile.fatherName,
    studentClass: profile.studentClass,
    course: profile.course,
    batch: profile.batch,
    photoUrl: profile.photoUrl || profile.photoDataUrl || '',
    feeAmount: 0,
    paidAmount: 0,
    paymentStatus: 'PENDING',
    status: profile.studentStatus === 'suspended' ? 'suspended' : 'active',
    academicSession: profile.academicSession || '2026–2027',
    approvedAt: null,
    updatedAt: null,
  };
}

export const TrackMyAdmission: React.FC<TrackMyAdmissionProps> = ({
  settings,
  compact = false,
}) => {
  const [mode, setMode] = useState<AdmissionSearchMode>('mobile');
  const [queryInput, setQueryInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [rateLimitCountdown, setRateLimitCountdown] = useState(0);

  // Resolved public tracking records (zero sensitive fee/PII data)
  const [maskedMobileLabel, setMaskedMobileLabel] = useState('');
  const [records, setRecords] = useState<PublicTrackingRecordDto[]>([]);
  const [selectedRecord, setSelectedRecord] = useState<PublicTrackingRecordDto | null>(null);

  // Legacy pre-backfill fallback: if an older Student ID / App Ref exists in trackingIndex
  // but Admin hasn't opened dashboard yet to write its app_/stu_ key, student can confirm
  // their registered mobile once to unlock the existing prof_ key immediately.
  const [legacySummary, setLegacySummary] = useState<LegacyIndexSummaryDto | null>(null);
  const [legacyMobileInput, setLegacyMobileInput] = useState('');
  const [unlockingLegacy, setUnlockingLegacy] = useState(false);

  // ID Card preview & PDF download state
  const [showIdCardModal, setShowIdCardModal] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  useEffect(() => {
    if (rateLimitCountdown <= 0) return;
    const t = window.setInterval(() => {
      setRateLimitCountdown((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [rateLimitCountdown]);

  const resetResults = () => {
    setErrorMsg('');
    setNotFound(false);
    setMaskedMobileLabel('');
    setRecords([]);
    setSelectedRecord(null);
    setLegacySummary(null);
    setLegacyMobileInput('');
    setShowIdCardModal(false);
  };

  const handleModeSwitch = (nextMode: AdmissionSearchMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setQueryInput('');
    resetResults();
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (searching || rateLimitCountdown > 0) return;

    resetResults();
    const trimmed = queryInput.trim();

    if (mode === 'mobile') {
      const check = normalizeIndianMobile(trimmed);
      if (!check.ok) {
        setErrorMsg(check.error);
        return;
      }
    } else if (mode === 'studentId') {
      const check = normalizeStudentId(trimmed);
      if (!check.ok) {
        setErrorMsg(check.error);
        return;
      }
    } else {
      const check = normalizeApplicationRef(trimmed);
      if (!check.ok) {
        setErrorMsg(check.error);
        return;
      }
    }

    setSearching(true);
    try {
      const res = await searchAdmissionTrackingApi({
        mode,
        query: trimmed,
      });

      if (!res.ok) {
        if (res.code === 'RATE_LIMITED' && res.retryAfterSeconds) {
          setRateLimitCountdown(res.retryAfterSeconds);
        }
        if (res.code === 'APPLICATION_NOT_FOUND') {
          setNotFound(true);
          return;
        }
        setErrorMsg(res.message);
        return;
      }

      setMaskedMobileLabel(res.maskedMobile);
      if (res.needsLegacyMobileConfirmation && res.indexSummary) {
        setLegacySummary(res.indexSummary);
        return;
      }

      if (res.records.length === 0) {
        setNotFound(true);
        return;
      }

      setRecords(res.records);
      if (res.records.length === 1) {
        setSelectedRecord(res.records[0]);
      }
    } catch (err) {
      console.error('Admission tracking lookup error:', err);
      setErrorMsg('Temporary Server Error. Please try again in a moment.');
    } finally {
      setSearching(false);
    }
  };

  const handleLegacyMobileUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!legacySummary || unlockingLegacy) return;

    const check = normalizeIndianMobile(legacyMobileInput);
    if (!check.ok) {
      setErrorMsg(check.error);
      return;
    }

    setErrorMsg('');
    setUnlockingLegacy(true);
    try {
      const res = await searchAdmissionTrackingApi({
        mode,
        query: queryInput.trim(),
        legacyMobile: check.mobile10,
      });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      if (res.records.length > 0) {
        setLegacySummary(null);
        setRecords(res.records);
        setSelectedRecord(res.records[0]);
      } else {
        setErrorMsg('Application Not Found.');
      }
    } catch (err) {
      console.error('Legacy record unlock error:', err);
      setErrorMsg('Temporary Server Error. Please try again in a moment.');
    } finally {
      setUnlockingLegacy(false);
    }
  };

  const idCardStudent = useMemo(() => {
    if (!selectedRecord || !selectedRecord.idCardAvailable) return null;
    return buildStudentRecordForIdCard(selectedRecord);
  }, [selectedRecord]);

  const handleDownloadPdfDirect = async () => {
    if (!idCardStudent || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      await downloadIdCardPdf(idCardStudent, settings);
    } finally {
      setDownloadingPdf(false);
    }
  };

  const activeStage: AdmissionStage | null =
    selectedRecord?.admissionStage || legacySummary?.admissionStage || null;
  const activeRank = activeStage ? getStageRank(activeStage) : -2;
  const hasAnyResult = records.length > 0 || Boolean(legacySummary) || notFound;

  return (
    <section
      id="track-my-admission"
      className={`app-card rounded-2xl bg-white ${compact ? 'p-5 sm:p-6' : 'p-5 sm:p-7'}`}
    >
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-gray-100">
        <div>
          <p className="text-[11px] font-semibold tracking-wider uppercase text-violet-700">
            Student Self-Service Portal
          </p>
          <h2 className="font-display text-lg sm:text-xl font-bold text-gray-900 mt-0.5">
            TRACK MY ADMISSION
          </h2>
          <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
            Search by Registered Mobile Number, Student ID Number, or Application Reference Number.
          </p>
        </div>
        {hasAnyResult && (
          <button
            type="button"
            onClick={() => {
              setQueryInput('');
              resetResults();
            }}
            className="self-start sm:self-center inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-xs font-medium text-gray-700 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            New Search
          </button>
        )}
      </div>

      {/* 3-Mode Selector + Single Search Input + SEARCH STATUS Button */}
      <form onSubmit={handleSearch} className="mt-4 space-y-3.5">
        <div className="grid grid-cols-1 sm:inline-grid sm:grid-cols-3 p-1 rounded-xl bg-gray-100 w-full sm:w-auto gap-1 sm:gap-0">
          <button
            type="button"
            onClick={() => handleModeSwitch('mobile')}
            className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'mobile'
                ? 'bg-white text-violet-700 shadow-2xs'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <Phone className="w-3.5 h-3.5" />
            Registered Mobile
          </button>
          <button
            type="button"
            onClick={() => handleModeSwitch('studentId')}
            className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'studentId'
                ? 'bg-white text-violet-700 shadow-2xs'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <IdCard className="w-3.5 h-3.5" />
            Student ID Number
          </button>
          <button
            type="button"
            onClick={() => handleModeSwitch('applicationRef')}
            className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'applicationRef'
                ? 'bg-white text-violet-700 shadow-2xs'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <Hash className="w-3.5 h-3.5" />
            Application Ref
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type={mode === 'mobile' ? 'tel' : 'text'}
              inputMode={mode === 'mobile' ? 'tel' : 'text'}
              maxLength={mode === 'mobile' ? 18 : 48}
              value={queryInput}
              onChange={(e) => {
                if (mode === 'mobile') {
                  // Preserve +, spaces, hyphens so pasted +91 6299475970 is never truncated
                  setQueryInput(e.target.value.replace(/[^0-9+\-\s()]/g, '').slice(0, 18));
                } else {
                  setQueryInput(e.target.value.toUpperCase());
                }
              }}
              placeholder={
                mode === 'mobile'
                  ? 'Enter Registered Mobile (e.g. 6299475970 or +91 6299475970)'
                  : mode === 'studentId'
                  ? 'Enter Student ID Number (e.g. ZOC-2026-482190)'
                  : 'Enter Application Reference (e.g. ZOC2026-37460)'
              }
              className="w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 pl-10 pr-3.5 py-3 text-sm font-mono text-gray-900 placeholder:font-sans placeholder-gray-400 focus:outline-none transition-colors"
            />
          </div>

          <button
            type="submit"
            disabled={searching || rateLimitCountdown > 0}
            className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold tracking-wide transition-colors whitespace-nowrap cursor-pointer shadow-xs"
          >
            {searching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                SEARCHING...
              </>
            ) : rateLimitCountdown > 0 ? (
              `WAIT ${rateLimitCountdown}s`
            ) : (
              <>
                <Search className="w-4 h-4" />
                SEARCH STATUS
              </>
            )}
          </button>
        </div>
      </form>

      {/* Validation / Server / Rate-Limit Error */}
      {errorMsg && (
        <div className="mt-4 rounded-xl bg-red-50 border border-red-200 p-3.5 flex items-start gap-2.5 text-xs sm:text-sm text-red-700">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Accurate Application Not Found State */}
      {notFound && (
        <div className="mt-4 rounded-xl bg-gray-50 border border-gray-200 p-4 text-center">
          <p className="text-sm font-semibold text-gray-900">Application Not Found.</p>
          <p className="mt-1 text-xs text-gray-500">
            Verify your{' '}
            {mode === 'mobile'
              ? 'Registered Mobile Number'
              : mode === 'studentId'
              ? 'Student ID Number'
              : 'Application Reference Number'}{' '}
            and try again. For help call{' '}
            <span className="font-mono text-gray-800">{settings.phone}</span>.
          </p>
        </div>
      )}

      {/* Multi-Application Selector (when multiple records share one mobile) */}
      {records.length > 1 && !selectedRecord && (
        <div className="mt-5 rounded-2xl bg-gray-50 border border-gray-200 p-4 space-y-3">
          <div>
            <p className="text-xs font-semibold text-violet-700">
              {records.length} Admissions Linked to {maskedMobileLabel || 'Registered Mobile'}
            </p>
            <p className="text-xs text-gray-500 mt-0.5">
              Select a student admission record below to view full status and ID card download.
            </p>
          </div>
          <div className="space-y-2">
            {records.map((rec) => (
              <button
                key={rec.applicationNumber || rec.studentId}
                type="button"
                onClick={() => setSelectedRecord(rec)}
                className="w-full text-left rounded-xl bg-white hover:border-violet-400 border border-gray-200 px-4 py-3 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-gray-900 truncate">{rec.studentName}</p>
                  <p className="font-mono text-xs text-violet-700 tabular-nums mt-0.5">
                    {rec.studentId ? `${rec.studentId} · ` : ''}
                    {rec.applicationNumber}
                  </p>
                  <p className="text-xs text-gray-600 truncate mt-0.5">
                    {rec.studentClass} · {rec.course} · {rec.batch}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${getStageColorClasses(
                      rec.admissionStage
                    )}`}
                  >
                    {rec.admissionStage}
                  </span>
                  <ChevronRight className="w-4 h-4 text-gray-400" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Legacy Pre-Backfill Record Unlock (Only shown if an older ID/Ref hasn't been backfilled yet) */}
      {legacySummary && !selectedRecord && activeStage && (
        <div className="mt-5 space-y-4">
          <div className="rounded-2xl bg-gray-50 border border-gray-200 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-200">
              <div>
                <p className="text-[11px] text-gray-500">Application Reference</p>
                <p className="font-mono text-sm sm:text-base font-bold text-gray-900 tabular-nums">
                  {legacySummary.applicationNumber}
                </p>
                <p className="text-xs text-gray-600 mt-0.5">{legacySummary.course}</p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border text-xs font-semibold ${getStageColorClasses(
                  activeStage
                )}`}
              >
                {activeStage === 'Rejected' ? (
                  <XCircle className="w-3.5 h-3.5" />
                ) : activeStage === 'Student ID Generated' || activeStage === 'Approved' ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <Clock className="w-3.5 h-3.5" />
                )}
                {activeStage}
              </span>
            </div>

            <form
              onSubmit={handleLegacyMobileUnlock}
              className="rounded-xl bg-white border border-violet-200 p-4 space-y-3"
            >
              <div>
                <p className="text-xs font-semibold text-violet-800">
                  Confirm Registered Mobile Number ({legacySummary.maskedMobile})
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  Enter your 10-digit registered mobile number ending in{' '}
                  <span className="font-mono font-semibold text-gray-800">
                    {legacySummary.maskedMobile.slice(-4)}
                  </span>{' '}
                  to load your full student admission profile and ID Card.
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="tel"
                  inputMode="tel"
                  maxLength={18}
                  value={legacyMobileInput}
                  onChange={(e) =>
                    setLegacyMobileInput(e.target.value.replace(/[^0-9+\-\s()]/g, '').slice(0, 18))
                  }
                  placeholder={`Enter registered mobile ending in ${legacySummary.maskedMobile.slice(-4)}`}
                  className="flex-1 rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3.5 py-2.5 text-sm font-mono text-gray-900 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={unlockingLegacy}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  {unlockingLegacy ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      LOADING...
                    </>
                  ) : (
                    'LOAD FULL RECORD'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Resolved Student Admission Timeline + Public Profile (Zero Fee/Sensitive Data) */}
      {selectedRecord && activeStage && (
        <div className="mt-5 space-y-4">
          {/* Status Timeline Card */}
          <div className="rounded-2xl bg-gray-50 border border-gray-200 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-200">
              <div>
                <p className="text-[11px] text-gray-500">Application Reference</p>
                <p className="font-mono text-sm sm:text-base font-bold text-gray-900 tabular-nums">
                  {selectedRecord.applicationNumber}
                </p>
                <p className="text-xs text-gray-600 mt-0.5">{selectedRecord.course}</p>
              </div>
              <div className="flex items-center gap-2">
                {records.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSelectedRecord(null)}
                    className="px-2.5 py-1 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-600 hover:text-gray-900 cursor-pointer"
                  >
                    Switch Record
                  </button>
                )}
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border text-xs font-semibold ${getStageColorClasses(
                    activeStage
                  )}`}
                >
                  {activeStage === 'Rejected' ? (
                    <XCircle className="w-3.5 h-3.5" />
                  ) : activeStage === 'Student ID Generated' || activeStage === 'Approved' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <Clock className="w-3.5 h-3.5" />
                  )}
                  {activeStage}
                </span>
              </div>
            </div>

            {/* Stage Progress Stepper */}
            {activeStage === 'Rejected' ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {(['Application Submitted', 'Under Review', 'Rejected'] as AdmissionStage[]).map(
                  (stageLabel) => {
                    const isRejected = stageLabel === 'Rejected';
                    return (
                      <div
                        key={stageLabel}
                        className={`rounded-xl border px-3 py-2.5 flex items-center gap-2.5 text-xs font-semibold ${
                          isRejected
                            ? 'bg-red-50 border-red-200 text-red-700'
                            : 'bg-white border-gray-200 text-gray-700'
                        }`}
                      >
                        {isRejected ? (
                          <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        )}
                        <span>{stageLabel}</span>
                      </div>
                    );
                  }
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {PROGRESS_STAGES.map((stageLabel, idx) => {
                  const completed = activeRank >= idx;
                  const isCurrent = activeRank === idx;
                  return (
                    <div
                      key={stageLabel}
                      className={`rounded-xl border px-3 py-2.5 flex items-start gap-2 transition-colors ${
                        completed
                          ? isCurrent
                            ? 'bg-violet-50 border-violet-300 text-violet-900'
                            : 'bg-white border-emerald-200 text-gray-900'
                          : 'bg-white/70 border-gray-200 text-gray-400'
                      }`}
                    >
                      <span
                        className={`mt-0.5 w-4 h-4 rounded-full flex items-center justify-center shrink-0 text-[10px] font-bold ${
                          completed
                            ? isCurrent
                              ? 'bg-violet-600 text-white'
                              : 'bg-emerald-600 text-white'
                            : 'bg-gray-200 text-gray-500'
                        }`}
                      >
                        {completed ? '✓' : idx + 1}
                      </span>
                      <span className="text-xs font-semibold leading-snug">{stageLabel}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Official Admission Record Card (Strictly Non-Sensitive Tracking Data) */}
          <div className="rounded-2xl bg-white border border-gray-200 p-4 sm:p-6 space-y-5 shadow-2xs">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 pb-4 border-b border-gray-100">
              <div className="w-20 h-24 rounded-xl overflow-hidden border border-gray-200 bg-gray-50 shrink-0 flex items-center justify-center">
                {selectedRecord.photoUrl || selectedRecord.photoDataUrl ? (
                  <img
                    src={selectedRecord.photoUrl || selectedRecord.photoDataUrl}
                    alt={selectedRecord.studentName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <User className="w-8 h-8 text-gray-300" />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-700">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Official Admission Record
                  </span>
                  {selectedRecord.maskedMobile && (
                    <span className="text-[11px] font-mono text-gray-500">
                      · {selectedRecord.maskedMobile}
                    </span>
                  )}
                </div>
                <h3 className="font-display text-lg sm:text-xl font-bold text-gray-900 mt-1 truncate">
                  {selectedRecord.studentName}
                </h3>
                <p className="text-xs text-gray-600 mt-0.5">
                  Father&apos;s Name:{' '}
                  <span className="font-medium text-gray-900">{selectedRecord.fatherName}</span>
                </p>
                {selectedRecord.studentId ? (
                  <p className="mt-1.5 font-mono text-sm font-bold text-violet-700 tabular-nums">
                    Student ID: {selectedRecord.studentId}
                  </p>
                ) : (
                  <p className="mt-1.5 font-mono text-xs text-amber-700">
                    Student ID Not Generated Yet.
                  </p>
                )}
              </div>
            </div>

            {/* Public Non-Sensitive Student Details Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 text-xs sm:text-sm">
              <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                <p className="text-[11px] text-gray-500">Student ID Number</p>
                <p className="font-mono font-bold text-violet-700 mt-0.5 tabular-nums">
                  {selectedRecord.studentId || 'Not Generated Yet'}
                </p>
              </div>
              <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                <p className="text-[11px] text-gray-500">Application Reference</p>
                <p className="font-mono font-semibold text-gray-900 mt-0.5 tabular-nums">
                  {selectedRecord.applicationNumber}
                </p>
              </div>
              <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                <p className="text-[11px] text-gray-500">Class</p>
                <p className="font-semibold text-gray-900 mt-0.5">
                  {selectedRecord.studentClass}
                </p>
              </div>
              <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                <p className="text-[11px] text-gray-500">Course</p>
                <p className="font-semibold text-gray-900 mt-0.5">{selectedRecord.course}</p>
              </div>
              <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                <p className="text-[11px] text-gray-500">Batch Timing</p>
                <p className="font-semibold text-gray-900 mt-0.5">{selectedRecord.batch}</p>
              </div>
              <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                <p className="text-[11px] text-gray-500">Admission Status</p>
                <p
                  className={`font-bold mt-0.5 ${
                    selectedRecord.status === 'approved'
                      ? 'text-emerald-700'
                      : selectedRecord.status === 'rejected'
                      ? 'text-red-600'
                      : 'text-amber-600'
                  }`}
                >
                  {selectedRecord.admissionStage}
                </p>
                <p className="text-[11px] text-gray-500 mt-0.5">
                  Session {selectedRecord.academicSession}
                </p>
              </div>
            </div>

            {selectedRecord.studentStatus === 'suspended' && (
              <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-700">
                This Student ID is currently marked <strong>SUSPENDED</strong>. Please contact{' '}
                {settings.instituteName} at <span className="font-mono">{settings.phone}</span>.
              </div>
            )}

            {selectedRecord.remarks && (
              <div className="rounded-xl bg-gray-50 border border-gray-200 p-3 text-xs text-gray-700">
                <span className="font-semibold text-gray-900">Institute Note: </span>
                {selectedRecord.remarks}
              </div>
            )}

            {/* Official Student ID Card Download Actions (Unlocked when Approved & Generated) */}
            {idCardStudent ? (
              <div className="pt-1 flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowIdCardModal(true)}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs sm:text-sm font-semibold tracking-wide transition-colors cursor-pointer"
                >
                  <IdCard className="w-4 h-4" />
                  VIEW ID CARD
                </button>
                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={() => void handleDownloadPdfDirect()}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white hover:bg-violet-50 border border-violet-200 text-violet-700 text-xs sm:text-sm font-semibold tracking-wide transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {downloadingPdf ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      PREPARING ID PDF...
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      DOWNLOAD ID CARD PDF
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-violet-50/60 border border-violet-100 p-3.5 flex items-start gap-2.5 text-xs text-violet-900">
                <FileText className="w-4 h-4 text-violet-600 shrink-0 mt-0.5" />
                <span>
                  {selectedRecord.status === 'rejected'
                    ? 'This application was not approved. Please contact the institute desk for assistance.'
                    : selectedRecord.status === 'pending'
                    ? 'Application Pending. Your official Student ID Card will unlock here automatically once approved by administration.'
                    : 'Student ID Not Generated Yet. Please check again shortly or contact the institute office.'}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Official Digital ID Card Modal (Read-Only for Student) */}
      {showIdCardModal && idCardStudent && (
        <DigitalIdCardModal
          student={idCardStudent}
          settings={settings}
          onClose={() => setShowIdCardModal(false)}
        />
      )}
    </section>
  );
};
