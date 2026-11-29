import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  LogIn,
  LogOut as ExitIcon,
  QrCode,
  RefreshCw,
  Search,
  SwitchCamera,
  UserCheck,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import {
  formatIstDisplayDate,
  formatIstShortTime,
  formatIstTime,
  getSyncedServerIstNow,
  syncServerIstOffset,
} from '../lib/attendanceUtils';
import { CameraFacing, FastQrCameraEngine } from '../lib/fastQrEngine';
import {
  QrAttendanceResult,
  recordQrAttendanceTransaction,
  recordStudentExitTransaction,
  ScannerAttendanceMode,
} from '../lib/firestoreService';
import { reportAdminTelemetryEvent } from '../lib/trackingApi';
import {
  AttendanceRecord,
  BatchItem,
  InstituteSettings,
  ScanHistoryEntry,
  StudentRecord,
} from '../types';
import { ResolvedImage } from './ResolvedImage';

interface AdminQrScannerProps {
  adminEmail: string;
  batches: BatchItem[];
  students?: StudentRecord[];
  attendance: AttendanceRecord[];
  scanHistory: ScanHistoryEntry[];
  settings: InstituteSettings;
  onToggleExitTracking?: (enabled: boolean) => Promise<void>;
}

interface CameraErrorState {
  title: string;
  detail: string;
  isPermissionDenied: boolean;
}

const SCANNER_MODE_STORAGE_KEY = 'zoc_attendance_scanner_mode';
const SAME_CODE_COOLDOWN_MS = 2200;
const OVERLAY_AUTO_HIDE_MS = 2600;

function getInitialScannerMode(): ScannerAttendanceMode {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const saved = window.sessionStorage.getItem(SCANNER_MODE_STORAGE_KEY);
      if (saved === 'EXIT') return 'EXIT';
      if (saved === 'ENTRY') return 'ENTRY';
    }
  } catch {
    // Ignore storage access errors in restricted iframe contexts
  }
  return 'ENTRY';
}

interface CameraViewportProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  cameraActive: boolean;
  cameraStarting: boolean;
  cameraError: CameraErrorState | null;
  facingMode: CameraFacing;
  scanMode: ScannerAttendanceMode;
  overlayResult: QrAttendanceResult | null;
  pendingCount: number;
  onRestartCamera: () => void;
}

/**
 * Isolated memoized video viewport:
 * Keeps the live <video> element stably mounted so mode switches, result updates,
 * and session feed renders NEVER remount, flicker, or interrupt the continuous 720p QR camera stream.
 */
const CameraVideoViewport = React.memo<CameraViewportProps>(
  ({
    videoRef,
    cameraActive,
    cameraStarting,
    cameraError,
    facingMode,
    scanMode,
    overlayResult,
    pendingCount,
    onRestartCamera,
  }) => {
    const isEntryMode = scanMode === 'ENTRY';
    const bracketColorClass = isEntryMode ? 'border-emerald-400' : 'border-red-400';

    const overlayStyle = useMemo(() => {
      if (!overlayResult) return null;
      if (overlayResult.outcome === 'MARKED_PRESENT') {
        return {
          container: 'bg-emerald-600/95 border-emerald-300/60 text-white',
          subtext: 'text-emerald-50',
          icon: <CheckCircle2 className="w-4 h-4 text-white shrink-0" />,
        };
      }
      if (overlayResult.outcome === 'EXIT_RECORDED') {
        return {
          container: 'bg-red-600/95 border-red-300/60 text-white',
          subtext: 'text-red-50',
          icon: <ExitIcon className="w-4 h-4 text-white shrink-0" />,
        };
      }
      if (
        overlayResult.outcome === 'ALREADY_PRESENT' ||
        overlayResult.outcome === 'ALREADY_EXITED'
      ) {
        return {
          container: 'bg-amber-500/95 border-amber-200/70 text-white',
          subtext: 'text-amber-50',
          icon: <Clock className="w-4 h-4 text-white shrink-0" />,
        };
      }
      return {
        container: 'bg-red-700/95 border-red-300/60 text-white',
        subtext: 'text-red-50',
        icon: <XCircle className="w-4 h-4 text-white shrink-0" />,
      };
    }, [overlayResult]);

    return (
      <div className="relative rounded-xl overflow-hidden bg-gray-950 border border-gray-200 aspect-[4/3] min-h-[260px] flex items-center justify-center">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover ${
            facingMode === 'user' ? 'scale-x-[-1]' : ''
          } ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
        />

        {/* Live Mode Badge pinned top-left over camera feed */}
        {cameraActive && (
          <div
            className={`pointer-events-none absolute top-2.5 left-2.5 rounded-lg px-2.5 py-1 text-[11px] font-bold tracking-wide text-white shadow-sm flex items-center gap-1.5 ${
              isEntryMode ? 'bg-emerald-600/95' : 'bg-red-600/95'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
            CURRENT MODE: {scanMode}
          </div>
        )}

        {/* Crisp static corner viewfinder colored by active mode */}
        {cameraActive && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative w-52 h-52 sm:w-56 sm:h-56">
              <span
                className={`absolute top-0 left-0 w-7 h-7 border-t-3 border-l-3 ${bracketColorClass} rounded-tl-xl transition-colors`}
              />
              <span
                className={`absolute top-0 right-0 w-7 h-7 border-t-3 border-r-3 ${bracketColorClass} rounded-tr-xl transition-colors`}
              />
              <span
                className={`absolute bottom-0 left-0 w-7 h-7 border-b-3 border-l-3 ${bracketColorClass} rounded-bl-xl transition-colors`}
              />
              <span
                className={`absolute bottom-0 right-0 w-7 h-7 border-b-3 border-r-3 ${bracketColorClass} rounded-br-xl transition-colors`}
              />
            </div>
          </div>
        )}

        {/* Tiny non-blocking indicator when a Firebase commit is in flight */}
        {cameraActive && pendingCount > 0 && (
          <div className="pointer-events-none absolute top-2.5 right-2.5 rounded-lg bg-gray-900/80 px-2.5 py-1 text-[11px] font-medium text-white flex items-center gap-1.5">
            <Loader2 className="w-3 h-3 animate-spin" />
            Saving{pendingCount > 1 ? ` (${pendingCount})` : ''}
          </div>
        )}

        {/* Auto-Disappearing Scan Result Overlay — camera keeps scanning underneath */}
        {overlayResult && overlayStyle && (
          <div
            role="status"
            aria-live="polite"
            className={`pointer-events-none absolute inset-x-2.5 bottom-2.5 rounded-xl border px-3 py-2.5 shadow-lg ${overlayStyle.container}`}
          >
            <div className="flex items-center gap-2.5">
              {overlayResult.student ? (
                <div className="w-10 h-12 rounded-lg overflow-hidden border border-white/40 bg-white/15 shrink-0">
                  <ResolvedImage
                    url={overlayResult.student.photoUrl}
                    mediaId={overlayResult.student.photoMediaId}
                    isPrivate
                    alt={overlayResult.student.studentName}
                    className="w-full h-full object-cover"
                    fallbackLabel={overlayResult.student.studentName}
                  />
                </div>
              ) : (
                <div className="w-9 h-9 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                  {overlayStyle.icon}
                </div>
              )}

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  {overlayStyle.icon}
                  <p className="text-xs sm:text-[13px] font-bold truncate leading-tight">
                    {overlayResult.title}
                  </p>
                </div>
                {overlayResult.student ? (
                  <>
                    <p className="text-xs font-semibold truncate mt-0.5">
                      {overlayResult.student.studentName}
                    </p>
                    <p className={`text-[11px] font-mono truncate ${overlayStyle.subtext}`}>
                      {overlayResult.student.studentId} ·{' '}
                      {overlayResult.outcome === 'NO_ACTIVE_ENTRY' ||
                      overlayResult.outcome === 'ALREADY_EXITED'
                        ? overlayResult.message
                        : overlayResult.exitTimeLabel
                        ? `Exit ${overlayResult.exitTimeLabel}`
                        : overlayResult.entryTimeLabel || overlayResult.timeLabel}
                    </p>
                  </>
                ) : (
                  <p className={`text-[11px] truncate mt-0.5 ${overlayStyle.subtext}`}>
                    {overlayResult.message}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Idle / Starting / Error Overlay when camera is not active */}
        {!cameraActive && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center bg-gray-50">
            <div className="w-11 h-11 rounded-2xl bg-violet-50 border border-violet-100 text-violet-600 flex items-center justify-center mb-2.5">
              {cameraStarting ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : cameraError ? (
                <AlertTriangle className="w-5 h-5 text-amber-600" />
              ) : (
                <QrCode className="w-5 h-5" />
              )}
            </div>
            <p className="text-sm font-semibold text-gray-900">
              {cameraStarting
                ? 'Starting Rear Camera...'
                : cameraError
                ? cameraError.title
                : 'Camera Paused'}
            </p>
            <p className="mt-1 text-xs text-gray-500 max-w-xs leading-relaxed">
              {cameraStarting
                ? 'Preparing continuous 720p QR scanner.'
                : cameraError
                ? cameraError.detail
                : 'Tap Restart Camera to resume continuous student QR scanning.'}
            </p>
            {!cameraStarting && (
              <button
                type="button"
                onClick={onRestartCamera}
                className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Restart Camera
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
);
CameraVideoViewport.displayName = 'CameraVideoViewport';

export const AdminQrScanner: React.FC<AdminQrScannerProps> = ({
  adminEmail,
  batches,
  students,
  attendance,
  scanHistory,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<FastQrCameraEngine | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const overlayTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const cameraWantedRef = useRef(true);
  const facingRef = useRef<CameraFacing>('environment');

  // Strict Manual Scanner Mode (Default: ENTRY, persisted for current session)
  const [scanMode, setScanMode] = useState<ScannerAttendanceMode>(getInitialScannerMode);
  // Synchronous ref read inside QR callback — prevents stale React closure bugs completely
  const scanModeRef = useRef<ScannerAttendanceMode>(scanMode);

  // Per-QR processing lock & mode-scoped cooldown maps
  // Prevents duplicate processing of the same QR during one request while allowing instant switch to next student or next mode
  const inFlightCodesRef = useRef<Map<string, number>>(new Map());
  const recentCodesRef = useRef<Map<string, number>>(new Map());
  const activeRequestsRef = useRef(0);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(true);
  const [facingMode, setFacingMode] = useState<CameraFacing>('environment');
  const [cameraError, setCameraError] = useState<CameraErrorState | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [overlayResult, setOverlayResult] = useState<QrAttendanceResult | null>(null);
  const [latestResult, setLatestResult] = useState<QrAttendanceResult | null>(null);
  const [sessionFeed, setSessionFeed] = useState<QrAttendanceResult[]>([]);
  const [manualInput, setManualInput] = useState('');
  const [studentSearchQuery, setStudentSearchQuery] = useState('');
  const [selectedStudent, setSelectedStudent] = useState<StudentRecord | null>(null);
  const [manualActionBusy, setManualActionBusy] = useState<'entry' | 'exit' | null>(null);
  const [exitingStudentIds, setExitingStudentIds] = useState<Set<string>>(() => new Set());

  // Mutable refs for live callback access without ever restarting the camera stream
  const batchesRef = useRef(batches);
  const soundRef = useRef(soundEnabled);
  const studentBatchHintMapRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    scanModeRef.current = scanMode;
  }, [scanMode]);

  useEffect(() => {
    batchesRef.current = batches;
  }, [batches]);

  useEffect(() => {
    soundRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    const map = new Map<string, string>();
    if (students) {
      for (const s of students) {
        if (s.studentId && s.batch) {
          map.set(s.studentId, s.batch);
        }
      }
    }
    studentBatchHintMapRef.current = map;
  }, [students]);

  /**
   * Immediate Mode Switcher (ENTRY <-> EXIT):
   * - Updates mutable scanModeRef synchronously so the very next QR frame obeys the new mode
   * - Updates React UI state & sessionStorage immediately without page refresh or camera restart
   * - Clears QR cooldown map so the same student can be scanned immediately after switching modes
   * - Preserves all existing attendance records and session history
   */
  const handleSelectScanMode = useCallback((nextMode: ScannerAttendanceMode) => {
    scanModeRef.current = nextMode;
    setScanMode(nextMode);
    recentCodesRef.current.clear();
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(SCANNER_MODE_STORAGE_KEY, nextMode);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const playFeedbackTone = useCallback((kind: 'success' | 'info' | 'error') => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      const now = ctx.currentTime;
      if (kind === 'success') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.setValueAtTime(1174.66, now + 0.06);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.start(now);
        osc.stop(now + 0.17);
      } else if (kind === 'info') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(622.25, now);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        osc.start(now);
        osc.stop(now + 0.15);
      } else {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.setValueAtTime(175, now + 0.08);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
        osc.start(now);
        osc.stop(now + 0.21);
      }
    } catch {
      // Optional audio feedback
    }
  }, []);

  const showTemporaryOverlay = useCallback((res: QrAttendanceResult) => {
    if (overlayTimerRef.current !== null) {
      window.clearTimeout(overlayTimerRef.current);
    }
    setOverlayResult(res);
    overlayTimerRef.current = window.setTimeout(() => {
      overlayTimerRef.current = null;
      if (mountedRef.current) {
        setOverlayResult(null);
      }
    }, OVERLAY_AUTO_HIDE_MS);
  }, []);

  /**
   * Mode-Aware QR Processor with Processing Lock:
   * - Always reads the latest selected mode from scanModeRef.current (zero stale closures)
   * - Locks per student QR while a Firestore transaction is in-flight to prevent duplicate processing
   * - ENTRY mode executes atomic ENTRY transaction ONLY (never records exitTime)
   * - EXIT mode executes atomic EXIT transaction ONLY (never creates a new entry)
   * - Automatically clears prior manual selection, resets lock, and keeps camera scanning for the next student
   */
  const processScannedCode = useCallback(
    async (
      decodedText: string,
      bypassCooldown = false,
      explicitModeOverride?: ScannerAttendanceMode
    ) => {
      const normalized = decodedText
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
        .trim();
      if (!normalized) return;

      // Always read the live mode ref at scan time (never stale React state)
      const activeMode: ScannerAttendanceMode = explicitModeOverride ?? scanModeRef.current;

      const canonicalKey = /^ZOC:/i.test(normalized)
        ? normalized.slice(4).trim().replace(/\s+/g, '').toUpperCase()
        : normalized.replace(/\s+/g, '').toUpperCase();

      const cooldownKey = `${activeMode}:${canonicalKey}`;
      const now = Date.now();

      // Strict processing lock: block concurrent duplicate requests for the same student QR
      if (inFlightCodesRef.current.has(canonicalKey)) {
        return;
      }

      // Same-mode debounce so holding the same ID card in front of camera doesn't spam Firestore
      if (!bypassCooldown) {
        const lastAt = recentCodesRef.current.get(cooldownKey);
        if (lastAt !== undefined && now - lastAt < SAME_CODE_COOLDOWN_MS) {
          return;
        }
      }

      // Periodically prune expired cooldown entries
      if (recentCodesRef.current.size > 40) {
        for (const [k, ts] of recentCodesRef.current.entries()) {
          if (now - ts > SAME_CODE_COOLDOWN_MS * 2) {
            recentCodesRef.current.delete(k);
          }
        }
      }

      inFlightCodesRef.current.set(canonicalKey, now);
      recentCodesRef.current.set(cooldownKey, now);
      activeRequestsRef.current += 1;

      if (mountedRef.current) {
        setPendingCount(activeRequestsRef.current);
        if (activeMode === 'EXIT') {
          setExitingStudentIds((prev) => {
            const next = new Set(prev);
            next.add(canonicalKey);
            return next;
          });
        }
      }

      try {
        const res =
          activeMode === 'EXIT'
            ? await recordStudentExitTransaction(
                normalized,
                batchesRef.current,
                adminEmail,
                studentBatchHintMapRef.current
              )
            : await recordQrAttendanceTransaction(
                normalized,
                batchesRef.current,
                adminEmail,
                false,
                studentBatchHintMapRef.current,
                'entry'
              );

        if (!mountedRef.current) return;

        // Refresh cooldown anchor only if mode hasn't changed while request was in flight
        if (scanModeRef.current === activeMode) {
          recentCodesRef.current.set(cooldownKey, Date.now());
        }

        showTemporaryOverlay(res);
        setLatestResult(res);
        setSessionFeed((prev) => [res, ...prev].slice(0, 20));

        // Automatically clear previous student selection/search inputs & prepare for next student
        setSelectedStudent(null);
        setStudentSearchQuery('');

        // Report real confirmed commit to Admin System Health telemetry
        if (res.outcome === 'MARKED_PRESENT') {
          void reportAdminTelemetryEvent({
            type: 'entry_success',
            studentId: res.student?.studentId,
            studentName: res.student?.studentName,
            batchTiming: res.batchTiming,
          });
        } else if (res.outcome === 'EXIT_RECORDED') {
          void reportAdminTelemetryEvent({
            type: 'exit_success',
            studentId: res.student?.studentId,
            studentName: res.student?.studentName,
            batchTiming: res.batchTiming,
          });
        } else if (
          res.outcome === 'REJECTED_INVALID' ||
          res.outcome === 'REJECTED_SUSPENDED'
        ) {
          void reportAdminTelemetryEvent({
            type: activeMode === 'EXIT' ? 'exit_error' : 'entry_error',
            message: res.message,
          });
        }

        if (soundRef.current) {
          if (res.outcome === 'MARKED_PRESENT' || res.outcome === 'EXIT_RECORDED') {
            playFeedbackTone('success');
          } else if (
            res.outcome === 'ALREADY_PRESENT' ||
            res.outcome === 'ALREADY_EXITED'
          ) {
            playFeedbackTone('info');
          } else {
            playFeedbackTone('error');
          }
        }
      } catch (err) {
        console.error(`${activeMode} QR attendance error:`, err);
        const errMessage =
          err instanceof Error
            ? err.message
            : 'Could not reach Firebase. Check internet connection and re-scan.';
        void reportAdminTelemetryEvent({
          type: activeMode === 'EXIT' ? 'exit_error' : 'entry_error',
          message: errMessage,
        });
        const nowIst = getSyncedServerIstNow();
        const fallbackRes: QrAttendanceResult = {
          outcome: 'REJECTED_INVALID',
          scanMode: activeMode,
          title: activeMode === 'EXIT' ? 'Exit Recording Failed' : 'Entry Recording Failed',
          message: errMessage,
          scannedCode: normalized,
          attendanceDate: nowIst.date,
          timeLabel: `${nowIst.time} IST`,
        };
        // Allow immediate retry after transient network error
        recentCodesRef.current.delete(cooldownKey);
        if (mountedRef.current) {
          showTemporaryOverlay(fallbackRes);
          setLatestResult(fallbackRes);
          setSessionFeed((prev) => [fallbackRes, ...prev].slice(0, 20));
          if (soundRef.current) playFeedbackTone('error');
        }
      } finally {
        // Release processing lock so QR detection is immediately ready for the next scan
        inFlightCodesRef.current.delete(canonicalKey);
        activeRequestsRef.current = Math.max(0, activeRequestsRef.current - 1);
        if (mountedRef.current) {
          setPendingCount(activeRequestsRef.current);
          if (activeMode === 'EXIT') {
            setExitingStudentIds((prev) => {
              const next = new Set(prev);
              next.delete(canonicalKey);
              return next;
            });
          }
        }
      }
    },
    [adminEmail, playFeedbackTone, showTemporaryOverlay]
  );

  // Stable callback ref so FastQrCameraEngine ALWAYS invokes the newest processScannedCode without restarting camera
  const processScannedCodeRef = useRef(processScannedCode);
  useEffect(() => {
    processScannedCodeRef.current = processScannedCode;
  }, [processScannedCode]);

  const handleExplicitExit = useCallback(
    async (rawCode: string) => {
      await processScannedCodeRef.current(rawCode, true, 'EXIT');
    },
    []
  );

  const handleExplicitEntry = useCallback(
    async (studentCode: string) => {
      setManualActionBusy('entry');
      try {
        await processScannedCodeRef.current(studentCode, true, 'ENTRY');
      } finally {
        if (mountedRef.current) setManualActionBusy(null);
      }
    },
    []
  );

  const stopCamera = useCallback((userInitiated = false) => {
    if (userInitiated) {
      cameraWantedRef.current = false;
    }
    engineRef.current?.stop();
    if (mountedRef.current) {
      setCameraActive(false);
      setCameraStarting(false);
    }
  }, []);

  const startCamera = useCallback(async (targetFacing: CameraFacing) => {
    if (!mountedRef.current) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    cameraWantedRef.current = true;
    facingRef.current = targetFacing;
    setCameraError(null);
    setCameraStarting(true);

    if (!engineRef.current) {
      engineRef.current = new FastQrCameraEngine();
    }

    try {
      await engineRef.current.start({
        videoEl,
        facingMode: targetFacing,
        onDetect: (rawCode) => {
          // Always invokes the latest handler & live scanModeRef
          void processScannedCodeRef.current(rawCode, false);
        },
        onInterrupted: (reason) => {
          if (!mountedRef.current) return;
          setCameraActive(false);
          setCameraError({
            title: 'Camera Stream Interrupted',
            detail: reason,
            isPermissionDenied: false,
          });
          void reportAdminTelemetryEvent({
            type: 'scanner_error',
            message: reason,
          });
        },
      });

      if (mountedRef.current) {
        setFacingMode(targetFacing);
        setCameraActive(true);
        setCameraStarting(false);
        void reportAdminTelemetryEvent({
          type: 'scanner_ready',
          facingMode: targetFacing,
        });
      }
    } catch (err) {
      console.error('Camera start failed:', err);
      const errName = err instanceof DOMException ? err.name : '';
      const errMsg = err instanceof Error ? err.message : String(err);
      const isPermission =
        errName === 'NotAllowedError' ||
        errName === 'PermissionDeniedError' ||
        errName === 'SecurityError' ||
        /permission|denied|notallowed/i.test(errMsg);

      void reportAdminTelemetryEvent({
        type: 'scanner_error',
        message: isPermission ? 'Camera permission denied' : errMsg || 'Camera unavailable',
      });

      if (mountedRef.current) {
        setCameraActive(false);
        setCameraStarting(false);
        setCameraError(
          isPermission
            ? {
                title: 'Camera Permission Required',
                detail:
                  'Allow camera access in your browser address bar or site settings, then tap Restart Camera.',
                isPermissionDenied: true,
              }
            : {
                title: 'Camera Unavailable',
                detail:
                  errName === 'NotReadableError'
                    ? 'Camera is currently being used by another app. Close the other app and tap Restart Camera.'
                    : 'Unable to open rear camera on this device. Try switching camera, Restart Camera, or use Quick ID Input below.',
                isPermissionDenied: false,
              }
        );
      }
    }
  }, []);

  // Immediately activate rear camera + warm server IST offset on mount
  useEffect(() => {
    mountedRef.current = true;
    void syncServerIstOffset();
    void startCamera('environment');

    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        mountedRef.current &&
        cameraWantedRef.current &&
        engineRef.current &&
        !engineRef.current.isRunning
      ) {
        void startCamera(facingRef.current);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      mountedRef.current = false;
      cameraWantedRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (overlayTimerRef.current !== null) {
        window.clearTimeout(overlayTimerRef.current);
        overlayTimerRef.current = null;
      }
      engineRef.current?.stop();
      engineRef.current = null;
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [startCamera]);

  const handleRestartCamera = useCallback(() => {
    void startCamera(facingRef.current);
  }, [startCamera]);

  const handleSwitchCamera = useCallback(() => {
    const nextFacing: CameraFacing = facingRef.current === 'environment' ? 'user' : 'environment';
    void startCamera(nextFacing);
  }, [startCamera]);

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = manualInput.trim();
    if (!code) return;
    setManualInput('');
    // Follows the active selected mode (ENTRY or EXIT) immediately
    await processScannedCodeRef.current(code, true);
  };

  const todayIst = getSyncedServerIstNow().date;
  const todaysAttendance = useMemo(
    () => attendance.filter((a) => a.attendanceDate === todayIst && a.attendanceStatus === 'Present'),
    [attendance, todayIst]
  );

  const todayByStudentId = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    for (const rec of todaysAttendance) {
      map.set(rec.studentId.toUpperCase(), rec);
    }
    return map;
  }, [todaysAttendance]);

  const studentSearchMatches = useMemo(() => {
    const q = studentSearchQuery.trim();
    if (!students || q.length < 2) return [];
    const qLower = q.toLowerCase();
    const qDigits = q.replace(/[^0-9]/g, '');
    return students
      .filter((s) => {
        if (s.studentName.toLowerCase().includes(qLower)) return true;
        if (s.studentId.toUpperCase().includes(q.toUpperCase())) return true;
        if (qDigits.length >= 4 && s.studentMobile.replace(/[^0-9]/g, '').includes(qDigits)) {
          return true;
        }
        return false;
      })
      .slice(0, 6);
  }, [students, studentSearchQuery]);

  const outcomeTone = (outcome: QrAttendanceResult['outcome']) => {
    switch (outcome) {
      case 'MARKED_PRESENT':
        return {
          banner: 'bg-emerald-50 border-emerald-200 text-emerald-900',
          icon: <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />,
        };
      case 'EXIT_RECORDED':
        return {
          banner: 'bg-red-50 border-red-200 text-red-900',
          icon: <ExitIcon className="w-5 h-5 text-red-600 shrink-0" />,
        };
      case 'ALREADY_PRESENT':
      case 'ALREADY_EXITED':
        return {
          banner: 'bg-amber-50 border-amber-200 text-amber-900',
          icon: <Clock className="w-5 h-5 text-amber-600 shrink-0" />,
        };
      case 'NO_ACTIVE_ENTRY':
        return {
          banner: 'bg-red-50 border-red-200 text-red-900',
          icon: <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />,
        };
      default:
        return {
          banner: 'bg-red-50 border-red-200 text-red-900',
          icon: <XCircle className="w-5 h-5 text-red-600 shrink-0" />,
        };
    }
  };

  const isEntryMode = scanMode === 'ENTRY';

  return (
    <div className="space-y-5">
      {/* Header + Camera Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg sm:text-xl font-bold text-gray-900">
            QR Attendance Scanner
          </h2>
          <p className="text-xs sm:text-sm text-gray-500">
            Manual Entry &amp; Exit Mode Control · Attendance Date in IST ({formatIstDisplayDate(todayIst)})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSoundEnabled((s) => !s)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-gray-50 border border-gray-200 text-gray-700 text-xs font-semibold cursor-pointer"
            title={soundEnabled ? 'Mute scan beep' : 'Enable scan beep'}
          >
            {soundEnabled ? (
              <Volume2 className="w-3.5 h-3.5 text-violet-600" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 text-gray-400" />
            )}
            {soundEnabled ? 'Sound On' : 'Muted'}
          </button>

          <button
            type="button"
            disabled={cameraStarting}
            onClick={handleRestartCamera}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
              cameraActive
                ? 'bg-white hover:bg-gray-50 border border-gray-200 text-gray-700'
                : 'bg-violet-600 hover:bg-violet-700 text-white'
            }`}
          >
            {cameraStarting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {cameraStarting ? 'Starting...' : 'Restart Camera'}
          </button>

          {cameraActive && (
            <>
              <button
                type="button"
                onClick={handleSwitchCamera}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-700 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <SwitchCamera className="w-3.5 h-3.5" />
                {facingMode === 'environment' ? 'Front' : 'Rear'}
              </button>
              <button
                type="button"
                onClick={() => stopCamera(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-gray-50 border border-gray-200 text-gray-700 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <CameraOff className="w-3.5 h-3.5" />
                Stop
              </button>
            </>
          )}
        </div>
      </div>

      {/* Prominent ENTRY MODE / EXIT MODE Control Bar directly above QR Scanner */}
      <div className="app-card rounded-2xl p-4 sm:p-5 space-y-3 border-2 border-violet-100">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className={`w-3 h-3 rounded-full shrink-0 ${
                isEntryMode
                  ? 'bg-emerald-500 ring-4 ring-emerald-100'
                  : 'bg-red-500 ring-4 ring-red-100'
              }`}
            />
            <span
              className={`text-sm sm:text-base font-extrabold tracking-wide ${
                isEntryMode ? 'text-emerald-700' : 'text-red-700'
              }`}
              data-testid="current-scanner-mode"
            >
              CURRENT MODE: {scanMode}
            </span>
          </div>
          <span className="text-xs font-medium text-gray-500">
            Switch anytime without refreshing · Next QR scan follows selected mode immediately
          </span>
        </div>

        <div
          role="group"
          aria-label="Attendance Scanner Mode"
          className="grid grid-cols-2 gap-3"
        >
          <button
            type="button"
            aria-pressed={isEntryMode}
            data-testid="mode-btn-entry"
            onClick={() => handleSelectScanMode('ENTRY')}
            className={`flex items-center justify-center gap-2.5 px-4 py-3.5 rounded-xl border-2 text-sm sm:text-base font-extrabold tracking-wide transition-all cursor-pointer ${
              isEntryMode
                ? 'bg-emerald-600 border-emerald-600 text-white shadow-md ring-4 ring-emerald-100'
                : 'bg-white hover:bg-emerald-50 border-gray-200 text-gray-700 hover:border-emerald-300'
            }`}
          >
            <LogIn className="w-5 h-5 shrink-0" />
            <span>ENTRY MODE</span>
          </button>

          <button
            type="button"
            aria-pressed={!isEntryMode}
            data-testid="mode-btn-exit"
            onClick={() => handleSelectScanMode('EXIT')}
            className={`flex items-center justify-center gap-2.5 px-4 py-3.5 rounded-xl border-2 text-sm sm:text-base font-extrabold tracking-wide transition-all cursor-pointer ${
              !isEntryMode
                ? 'bg-red-600 border-red-600 text-white shadow-md ring-4 ring-red-100'
                : 'bg-white hover:bg-red-50 border-gray-200 text-gray-700 hover:border-red-300'
            }`}
          >
            <ExitIcon className="w-5 h-5 shrink-0" />
            <span>EXIT MODE</span>
          </button>
        </div>

        <p
          className={`text-xs font-medium rounded-xl px-3.5 py-2 border ${
            isEntryMode
              ? 'bg-emerald-50/80 border-emerald-200 text-emerald-800'
              : 'bg-red-50/80 border-red-200 text-red-800'
          }`}
        >
          {isEntryMode
            ? 'ENTRY MODE active: Every valid student QR scan records Entry Time (server timestamp) and prevents duplicate entry. Exit Time is never recorded in ENTRY mode.'
            : 'EXIT MODE active: Every valid student QR scan records Exit Time (server timestamp) on today’s active entry session. Never creates a new entry record.'}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column: Live Continuous Camera + Quick Manual Input */}
        <div className="lg:col-span-5 space-y-4">
          <div className="app-card rounded-2xl p-4 sm:p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Camera
                  className={`w-3.5 h-3.5 ${
                    cameraActive
                      ? isEntryMode
                        ? 'text-emerald-600'
                        : 'text-red-600'
                      : 'text-gray-400'
                  }`}
                />
                <p className="text-xs font-semibold text-gray-900">
                  {cameraActive
                    ? `Continuous Scan · ${facingMode === 'environment' ? 'Rear Camera' : 'Front Camera'}`
                    : cameraStarting
                    ? 'Activating Rear Camera...'
                    : 'Camera Paused'}
                </p>
              </div>
              <span className="text-[11px] font-mono text-gray-500 tabular-nums">
                Present: {todaysAttendance.length}
              </span>
            </div>

            <CameraVideoViewport
              videoRef={videoRef}
              cameraActive={cameraActive}
              cameraStarting={cameraStarting}
              cameraError={cameraError}
              facingMode={facingMode}
              scanMode={scanMode}
              overlayResult={overlayResult}
              pendingCount={pendingCount}
              onRestartCamera={handleRestartCamera}
            />

            {cameraError && (
              <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-1.5">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">{cameraError.title}</p>
                    <p className="text-amber-800 leading-relaxed mt-0.5">{cameraError.detail}</p>
                  </div>
                </div>
                {cameraError.isPermissionDenied && (
                  <ol className="list-decimal list-inside text-[11px] text-amber-800 space-y-0.5 pl-6">
                    <li>Tap the lock / camera icon in your browser address bar.</li>
                    <li>Set Camera permission to Allow for this website.</li>
                    <li>Tap Restart Camera above to start scanning immediately.</li>
                  </ol>
                )}
              </div>
            )}
          </div>

          {/* Quick Manual / USB Barcode Scanner Input (follows CURRENT MODE) */}
          <div className="app-card rounded-2xl p-4 sm:p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-gray-900 mb-1">
                Quick ID / Barcode Input
              </h3>
              <p className="text-xs text-gray-500 mb-3">
                Type or scan a Student ID — submits in{' '}
                <span className={`font-bold ${isEntryMode ? 'text-emerald-700' : 'text-red-700'}`}>
                  {scanMode} MODE
                </span>{' '}
                immediately.
              </p>
              <form onSubmit={handleManualSubmit} className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="ZOC-2026-123456"
                  className="flex-1 min-w-[140px] rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3 py-2 text-sm font-mono text-gray-900 placeholder-gray-400 focus:outline-none transition-colors"
                />
                <button
                  type="submit"
                  disabled={!manualInput.trim()}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-white text-xs font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    isEntryMode
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {isEntryMode ? (
                    <LogIn className="w-3.5 h-3.5" />
                  ) : (
                    <ExitIcon className="w-3.5 h-3.5" />
                  )}
                  {isEntryMode ? 'RECORD ENTRY' : 'RECORD EXIT'}
                </button>
              </form>
            </div>

            {/* Direct Student Selector for Manual ENTRY / EXIT */}
            <div className="pt-3 border-t border-gray-100">
              <h4 className="text-xs font-semibold text-gray-900 mb-1.5 flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-violet-600" />
                Select Student Manually
              </h4>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={studentSearchQuery}
                  onChange={(e) => setStudentSearchQuery(e.target.value)}
                  placeholder="Search by student name, ID, or mobile..."
                  className="w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 pl-8 pr-8 py-2 text-xs text-gray-900 placeholder-gray-400 focus:outline-none transition-colors"
                />
                {studentSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setStudentSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {studentSearchMatches.length > 0 && (
                <div className="mt-2 rounded-xl border border-gray-200 bg-white divide-y divide-gray-100 max-h-48 overflow-y-auto">
                  {studentSearchMatches.map((stu) => {
                    const rec = todayByStudentId.get(stu.studentId.toUpperCase());
                    return (
                      <button
                        key={stu.id}
                        type="button"
                        onClick={() => {
                          setSelectedStudent(stu);
                          setStudentSearchQuery('');
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-violet-50/70 flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-gray-900 truncate">{stu.studentName}</p>
                          <p className="font-mono text-[11px] text-gray-500 truncate">
                            {stu.studentId} · {stu.batch}
                          </p>
                        </div>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-md shrink-0 ${
                            rec?.exitTime
                              ? 'bg-red-50 text-red-700'
                              : rec
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          {rec?.exitTime ? 'Exited' : rec ? 'Active In' : 'Not In'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedStudent && (() => {
                const liveRec = todayByStudentId.get(selectedStudent.studentId.toUpperCase());
                const exitBusy =
                  manualActionBusy === 'exit' ||
                  exitingStudentIds.has(selectedStudent.studentId.toUpperCase());
                return (
                  <div className="mt-2.5 rounded-xl bg-violet-50/60 border border-violet-200 p-3 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-gray-900 truncate">
                          {selectedStudent.studentName}
                        </p>
                        <p className="font-mono text-[11px] text-violet-700 truncate">
                          {selectedStudent.studentId} · {selectedStudent.batch}
                        </p>
                        <p className="text-[11px] text-gray-600 mt-0.5">
                          {liveRec?.exitTime
                            ? `Completed · In ${
                                liveRec.entryTime ? formatIstShortTime(liveRec.entryTime) : '—'
                              } · Out ${formatIstShortTime(liveRec.exitTime)}`
                            : liveRec
                            ? `Active Entry · In ${
                                liveRec.entryTime ? formatIstShortTime(liveRec.entryTime) : '—'
                              }`
                            : 'No active entry today'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedStudent(null)}
                        className="text-gray-400 hover:text-gray-700 cursor-pointer"
                        title="Clear selection"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={manualActionBusy !== null}
                        onClick={() => void handleExplicitEntry(selectedStudent.studentId)}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                      >
                        {manualActionBusy === 'entry' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <LogIn className="w-3.5 h-3.5" />
                        )}
                        MARK ENTRY
                      </button>
                      <button
                        type="button"
                        disabled={exitBusy || manualActionBusy !== null}
                        onClick={async () => {
                          setManualActionBusy('exit');
                          try {
                            await handleExplicitExit(selectedStudent.studentId);
                          } finally {
                            if (mountedRef.current) setManualActionBusy(null);
                          }
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                      >
                        {exitBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ExitIcon className="w-3.5 h-3.5" />
                        )}
                        MARK EXIT
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>

        {/* Right Column: Live Scan Result Card (Zero Next Scan Button) + Session Feed */}
        <div className="lg:col-span-7 space-y-4">
          {!latestResult ? (
            <div className="app-card rounded-2xl p-8 text-center min-h-[240px] flex flex-col items-center justify-center">
              <div
                className={`w-12 h-12 rounded-2xl border flex items-center justify-center mb-3 ${
                  isEntryMode
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-600'
                    : 'bg-red-50 border-red-200 text-red-600'
                }`}
              >
                <QrCode className="w-6 h-6" />
              </div>
              <h3 className="font-display text-base font-bold text-gray-900">
                Scanner Ready · {scanMode} MODE
              </h3>
              <p className="mt-1 text-xs sm:text-sm text-gray-500 max-w-sm">
                {isEntryMode
                  ? 'Point the camera at any Student ID QR code to record ENTRY. Camera stays active automatically for the next student.'
                  : 'Point the camera at any Student ID QR code to record EXIT on their active entry session. Camera stays active automatically.'}
              </p>
            </div>
          ) : (
            (() => {
              const tone = outcomeTone(latestResult.outcome);
              const stu = latestResult.student;
              const liveRec = stu ? todayByStudentId.get(stu.studentId.toUpperCase()) : undefined;
              const displayEntryTime =
                latestResult.entryTimeLabel ||
                (liveRec?.entryTime ? formatIstTime(liveRec.entryTime) : '—');
              const displayExitTime =
                latestResult.exitTimeLabel ||
                (liveRec?.exitTime ? formatIstTime(liveRec.exitTime) : '—');

              return (
                <div className="app-card rounded-2xl overflow-hidden">
                  <div className={`px-4 py-3.5 border-b flex items-center justify-between gap-3 ${tone.banner}`}>
                    <div className="flex items-center gap-2.5 min-w-0">
                      {tone.icon}
                      <div className="min-w-0">
                        <p className="font-display text-sm sm:text-base font-bold truncate">
                          {latestResult.title}
                        </p>
                        <p className="text-xs font-medium opacity-90">{latestResult.message}</p>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono font-semibold whitespace-nowrap shrink-0 tabular-nums">
                      {latestResult.timeLabel}
                    </span>
                  </div>

                  <div className="p-4 sm:p-5">
                    {stu ? (
                      <div>
                        <div className="flex items-start gap-4">
                          <div className="w-16 h-20 rounded-xl overflow-hidden border border-gray-200 bg-gray-50 shrink-0">
                            <ResolvedImage
                              url={stu.photoUrl}
                              mediaId={stu.photoMediaId}
                              isPrivate
                              alt={stu.studentName}
                              className="w-full h-full object-cover"
                              fallbackLabel={stu.studentName}
                            />
                          </div>
                          <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
                            <div className="sm:col-span-2">
                              <p className="font-display text-base font-bold text-gray-900 truncate">
                                {stu.studentName}
                              </p>
                              <p className="font-mono text-xs font-semibold text-violet-700">
                                ID: {stu.studentId}
                              </p>
                            </div>
                            <div>
                              <span className="text-gray-500">Class: </span>
                              <span className="font-semibold text-gray-900">
                                {stu.studentClass}
                              </span>
                            </div>
                            <div>
                              <span className="text-gray-500">Batch: </span>
                              <span className="font-semibold text-gray-900">
                                {latestResult.batchTiming || stu.batch}
                              </span>
                            </div>
                            <div>
                              <span className="text-gray-500">Entry Time: </span>
                              <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                                {displayEntryTime}
                              </span>
                            </div>
                            <div>
                              <span className="text-gray-500">Exit Time: </span>
                              <span className="font-mono font-semibold text-red-700 tabular-nums">
                                {displayExitTime}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Fee Summary & Remaining Fees */}
                        {(() => {
                          const totalF = stu.feeAmount || 0;
                          const paidF = stu.paidAmount || 0;
                          const remF = Math.max(0, totalF - paidF);
                          return (
                            <div className="mt-4 rounded-xl bg-violet-50/70 border border-violet-200 p-3.5 grid grid-cols-3 gap-2 text-center">
                              <div>
                                <p className="text-[11px] text-gray-600 font-semibold">TOTAL FEES</p>
                                <p className="font-mono text-xs sm:text-sm font-bold text-gray-900 mt-0.5">
                                  ₹{totalF.toLocaleString('en-IN')}
                                </p>
                              </div>
                              <div>
                                <p className="text-[11px] text-emerald-700 font-semibold">PAID FEES</p>
                                <p className="font-mono text-xs sm:text-sm font-bold text-emerald-700 mt-0.5">
                                  ₹{paidF.toLocaleString('en-IN')}
                                </p>
                              </div>
                              <div className="bg-white rounded-lg p-1.5 border border-red-200 shadow-xs">
                                <p className="text-[10px] text-red-600 font-black uppercase tracking-wider">
                                  REMAINING
                                </p>
                                <p className="font-mono text-sm sm:text-base font-black text-red-600 mt-0.5">
                                  ₹{remF.toLocaleString('en-IN')}
                                </p>
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    ) : (
                      <div className="text-xs sm:text-sm text-gray-700 space-y-1">
                        <p>
                          Scanned Value:{' '}
                          <span className="font-mono text-red-600 break-all">
                            {latestResult.scannedCode}
                          </span>
                        </p>
                        {latestResult.application && (
                          <p className="text-gray-500">
                            Applicant: {latestResult.application.studentName} (
                            {latestResult.application.applicationNumber})
                          </p>
                        )}
                      </div>
                    )}

                    <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between text-[11px] text-gray-500">
                      <span
                        className={`font-semibold ${
                          isEntryMode ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        Ready for next student ({scanMode} MODE) — camera active
                      </span>
                      <span className="font-mono tabular-nums">
                        Today Present: {todaysAttendance.length}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })()
          )}

          {/* Live Current Session Feed */}
          {sessionFeed.length > 0 && (
            <div className="app-card rounded-2xl p-4 sm:p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-display text-sm font-bold text-gray-900">
                  Live Scan Feed (This Session)
                </h3>
                <span className="text-xs font-mono text-gray-500 tabular-nums">
                  {sessionFeed.length} scans
                </span>
              </div>
              <div className="divide-y divide-gray-100">
                {sessionFeed.slice(0, 8).map((item, idx) => (
                  <div
                    key={`${item.scannedCode}-${item.timeLabel}-${idx}`}
                    className="py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-900 truncate">
                        {item.student?.studentName || item.application?.studentName || item.scannedCode}
                      </p>
                      <p className="text-[11px] text-gray-500 truncate">
                        {item.student?.studentId || item.scannedCode} · {item.title}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`text-[11px] font-semibold ${
                          item.outcome === 'MARKED_PRESENT'
                            ? 'text-emerald-600'
                            : item.outcome === 'EXIT_RECORDED'
                            ? 'text-red-600'
                            : item.outcome === 'ALREADY_PRESENT' ||
                              item.outcome === 'ALREADY_EXITED'
                            ? 'text-amber-600'
                            : 'text-red-600'
                        }`}
                      >
                        {item.outcome === 'MARKED_PRESENT'
                          ? 'ENTRY SUCCESSFUL'
                          : item.outcome === 'EXIT_RECORDED'
                          ? 'EXIT SUCCESSFUL'
                          : item.outcome === 'ALREADY_PRESENT'
                          ? 'Duplicate Entry'
                          : item.outcome === 'ALREADY_EXITED'
                          ? 'Exit Already Recorded'
                          : item.outcome === 'NO_ACTIVE_ENTRY'
                          ? 'No Active Entry'
                          : 'Rejected'}
                      </span>
                      <p className="font-mono text-[10px] text-gray-400 tabular-nums">
                        {item.timeLabel}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Today's Recorded Attendance Table (IST) */}
      <div className="app-card rounded-2xl p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-violet-600" />
            <h3 className="font-display text-base font-bold text-gray-900">
              Today&apos;s Present Students ({formatIstDisplayDate(todayIst)})
            </h3>
          </div>
          <span className="text-xs font-mono text-violet-700 font-semibold tabular-nums">
            {todaysAttendance.length} present · {scanHistory.length} total scans
          </span>
        </div>

        {todaysAttendance.length === 0 ? (
          <p className="text-xs sm:text-sm text-gray-500 py-6 text-center">
            No attendance marked today yet. Scan a Student ID QR code in ENTRY MODE to start recording.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-xs text-gray-500">
                  <th className="pb-2.5 font-medium">Student</th>
                  <th className="pb-2.5 font-medium">ID</th>
                  <th className="pb-2.5 font-medium">Batch</th>
                  <th className="pb-2.5 font-medium">Entry (IST)</th>
                  <th className="pb-2.5 font-medium">Exit (IST)</th>
                  <th className="pb-2.5 font-medium">Mode</th>
                  <th className="pb-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-700">
                {todaysAttendance.slice(0, 40).map((rec) => {
                  const rowExitBusy = exitingStudentIds.has(rec.studentId.toUpperCase());
                  return (
                    <tr key={rec.id} className="hover:bg-gray-50/70">
                      <td className="py-2.5 font-semibold text-gray-900">{rec.studentName}</td>
                      <td className="py-2.5 font-mono text-xs text-violet-700">{rec.studentId}</td>
                      <td className="py-2.5 text-xs text-gray-600">
                        {rec.batchTiming || rec.batchId}
                      </td>
                      <td className="py-2.5 font-mono text-xs text-emerald-700 tabular-nums whitespace-nowrap">
                        {rec.entryTime ? formatIstShortTime(rec.entryTime) : '—'}
                      </td>
                      <td className="py-2.5 font-mono text-xs text-red-700 tabular-nums whitespace-nowrap">
                        {rec.exitTime ? formatIstTime(rec.exitTime) : '—'}
                      </td>
                      <td className="py-2.5 text-xs text-gray-500 uppercase">{rec.source}</td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        {rec.exitTime ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg">
                            <CheckCircle2 className="w-3 h-3" />
                            Exited
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={rowExitBusy}
                            onClick={() => void handleExplicitExit(rec.studentId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                          >
                            {rowExitBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <ExitIcon className="w-3 h-3" />
                            )}
                            {rowExitBusy ? 'Exiting...' : 'MARK EXIT'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
