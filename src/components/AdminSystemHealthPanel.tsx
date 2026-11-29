import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Loader2,
  LogIn,
  LogOut,
  QrCode,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { formatIstDateTime } from '../lib/attendanceUtils';
import { fetchAdminSystemHealth } from '../lib/trackingApi';
import { AttendanceRecord, HealthComponentStatus, SystemHealthSnapshot } from '../types';

interface AdminSystemHealthPanelProps {
  attendance: AttendanceRecord[];
  onOpenScanner: () => void;
  onOpenAttendance: () => void;
}

function statusMeta(status: HealthComponentStatus): {
  label: string;
  badgeCls: string;
  dotCls: string;
} {
  switch (status) {
    case 'healthy':
      return {
        label: 'Healthy',
        badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        dotCls: 'bg-emerald-500',
      };
    case 'active':
      return {
        label: 'Active',
        badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        dotCls: 'bg-emerald-500',
      };
    case 'degraded':
      return {
        label: 'Degraded',
        badgeCls: 'bg-amber-50 text-amber-700 border-amber-200',
        dotCls: 'bg-amber-500',
      };
    case 'error':
      return {
        label: 'Error',
        badgeCls: 'bg-red-50 text-red-700 border-red-200',
        dotCls: 'bg-red-500',
      };
    default:
      return {
        label: 'Standby',
        badgeCls: 'bg-violet-50 text-violet-700 border-violet-200',
        dotCls: 'bg-violet-500',
      };
  }
}

function formatIsoIst(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return formatIstDateTime(d);
}

function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export const AdminSystemHealthPanel: React.FC<AdminSystemHealthPanelProps> = ({
  attendance,
  onOpenScanner,
  onOpenAttendance,
}) => {
  const [snapshot, setSnapshot] = useState<SystemHealthSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const runCheck = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    const res = await fetchAdminSystemHealth();
    if (res.ok) {
      setSnapshot(res.data);
    } else {
      setErrorMsg(res.error);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  // Fallback to live Firestore attendance collection if server booted recently
  const latestFirestoreAttendance = useMemo(() => {
    if (!attendance || attendance.length === 0) return null;
    const sorted = [...attendance]
      .filter((a) => a.attendanceStatus === 'Present' && (a.entryTime || a.exitTime))
      .sort((a, b) => {
        const ta = a.updatedAt?.toDate ? a.updatedAt.toDate().getTime() : 0;
        const tb = b.updatedAt?.toDate ? b.updatedAt.toDate().getTime() : 0;
        return tb - ta;
      });
    const rec = sorted[0];
    if (!rec) return null;
    const isExit = Boolean(rec.exitTime);
    const ts = isExit ? rec.exitTime : rec.entryTime || rec.updatedAt;
    return {
      type: (isExit ? 'EXIT' : 'ENTRY') as 'ENTRY' | 'EXIT',
      studentId: rec.studentId,
      studentName: rec.studentName,
      batchTiming: rec.batchTiming || rec.batchId,
      attendanceDate: rec.attendanceDate,
      timestampIso: ts?.toDate ? ts.toDate().toISOString() : '',
      recordedBy: rec.lastModifiedBy || rec.recordedBy,
    };
  }, [attendance]);

  const lastAttendance = snapshot?.lastSuccessfulAttendance || latestFirestoreAttendance;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-violet-600" />
            <h1 className="font-display text-lg sm:text-xl font-bold text-gray-900">
              System Health &amp; Error Monitoring
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
            Admin-only real-time diagnostics for Student Search API, Firebase Firestore, QR Scanner, and Entry/Exit endpoints.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenScanner}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-gray-50 border border-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5 text-violet-600" />
            QR Scanner
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void runCheck()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Run Live Health Check
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-2xl bg-red-50 border border-red-200 p-4 flex items-start gap-2.5 text-xs sm:text-sm text-red-700">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Unable to Load System Health</p>
            <p className="mt-0.5">{errorMsg}</p>
          </div>
        </div>
      )}

      {loading && !snapshot ? (
        <div className="app-card rounded-2xl p-10 flex flex-col items-center justify-center text-center">
          <Loader2 className="w-7 h-7 text-violet-600 animate-spin mb-2" />
          <p className="text-sm font-semibold text-gray-900">Probing Firebase &amp; API Health...</p>
          <p className="text-xs text-gray-500 mt-0.5">
            Verifying Firestore connectivity, Search API, and Attendance endpoints.
          </p>
        </div>
      ) : snapshot ? (
        <>
          {/* Core 6 Service Status Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* 1. Student Search API Status */}
            {(() => {
              const meta = statusMeta(snapshot.studentSearchApi.status);
              return (
                <div className="app-card rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                        <Search className="w-4 h-4" />
                      </div>
                      <p className="text-xs sm:text-sm font-bold text-gray-900">Student Search API</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold ${meta.badgeCls}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotCls}`} />
                      {meta.label}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-gray-50 border border-gray-100 p-2.5 text-center">
                    <div>
                      <p className="text-[10px] text-gray-500">Requests</p>
                      <p className="font-mono text-xs font-bold text-gray-900">
                        {snapshot.studentSearchApi.totalRequests}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-emerald-700">Success</p>
                      <p className="font-mono text-xs font-bold text-emerald-700">
                        {snapshot.studentSearchApi.successCount}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-red-600">Errors</p>
                      <p className="font-mono text-xs font-bold text-red-600">
                        {snapshot.studentSearchApi.errorCount}
                      </p>
                    </div>
                  </div>
                  <p className="text-[11px] text-gray-500">
                    Rate-limited: <span className="font-mono font-semibold">{snapshot.studentSearchApi.rateLimitedCount}</span> · Last OK: {formatIsoIst(snapshot.studentSearchApi.lastSuccessAt)}
                  </p>
                </div>
              );
            })()}

            {/* 2. Firebase Connection */}
            {(() => {
              const meta = statusMeta(snapshot.firebaseConnection.status);
              return (
                <div className="app-card rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                        <Server className="w-4 h-4" />
                      </div>
                      <p className="text-xs sm:text-sm font-bold text-gray-900">Firebase Connection</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold ${meta.badgeCls}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotCls}`} />
                      {meta.label}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600 leading-relaxed">
                    {snapshot.firebaseConnection.message}
                  </p>
                  <p className="text-[11px] font-mono text-gray-500 truncate">
                    Project: {snapshot.projectId} · Uptime: {formatUptime(snapshot.serverUptimeSeconds)}
                  </p>
                </div>
              );
            })()}

            {/* 3. Firestore Status */}
            {(() => {
              const meta = statusMeta(snapshot.firestoreStatus.status);
              return (
                <div className="app-card rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                        <Database className="w-4 h-4" />
                      </div>
                      <p className="text-xs sm:text-sm font-bold text-gray-900">Firestore Status</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold ${meta.badgeCls}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotCls}`} />
                      {meta.label}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600 leading-relaxed">
                    {snapshot.firestoreStatus.message}
                  </p>
                  <p className="text-[11px] font-mono text-gray-500">
                    Probe Latency:{' '}
                    {snapshot.firestoreStatus.latencyMs !== null
                      ? `${snapshot.firestoreStatus.latencyMs} ms`
                      : 'Unavailable'}
                  </p>
                </div>
              );
            })()}

            {/* 4. QR Scanner Status */}
            {(() => {
              const meta = statusMeta(snapshot.qrScanner.status);
              return (
                <div className="app-card rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                        <QrCode className="w-4 h-4" />
                      </div>
                      <p className="text-xs sm:text-sm font-bold text-gray-900">QR Scanner Status</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold ${meta.badgeCls}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotCls}`} />
                      {meta.label}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600">
                    Camera Mode:{' '}
                    <span className="font-semibold text-gray-900">
                      {snapshot.qrScanner.lastCameraFacing === 'user' ? 'Front Camera' : 'Rear Camera'}
                    </span>
                  </p>
                  <p className="text-[11px] text-gray-500">
                    Last Active: {formatIsoIst(snapshot.qrScanner.lastActiveAt)}
                  </p>
                  {snapshot.qrScanner.lastErrorMessage && (
                    <p className="text-[11px] text-red-600 truncate">
                      Last Error: {snapshot.qrScanner.lastErrorMessage}
                    </p>
                  )}
                </div>
              );
            })()}

            {/* 5. Entry API Status */}
            {(() => {
              const meta = statusMeta(snapshot.entryApi.status);
              return (
                <div className="app-card rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                        <LogIn className="w-4 h-4" />
                      </div>
                      <p className="text-xs sm:text-sm font-bold text-gray-900">Entry API Status</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold ${meta.badgeCls}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotCls}`} />
                      {meta.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 text-xs">
                    <span className="text-emerald-700 font-semibold font-mono">
                      OK: {snapshot.entryApi.successCount}
                    </span>
                    <span className="text-red-600 font-semibold font-mono">
                      Errors: {snapshot.entryApi.errorCount}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-500">
                    Last Entry: {formatIsoIst(snapshot.entryApi.lastSuccessAt)}
                  </p>
                </div>
              );
            })()}

            {/* 6. Exit API Status */}
            {(() => {
              const meta = statusMeta(snapshot.exitApi.status);
              return (
                <div className="app-card rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                        <LogOut className="w-4 h-4" />
                      </div>
                      <p className="text-xs sm:text-sm font-bold text-gray-900">Exit API Status</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold ${meta.badgeCls}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotCls}`} />
                      {meta.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 text-xs">
                    <span className="text-violet-700 font-semibold font-mono">
                      OK: {snapshot.exitApi.successCount}
                    </span>
                    <span className="text-red-600 font-semibold font-mono">
                      Errors: {snapshot.exitApi.errorCount}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-500">
                    Last Exit: {formatIsoIst(snapshot.exitApi.lastSuccessAt)}
                  </p>
                </div>
              );
            })()}
          </div>

          {/* Last Successful Attendance + Rate Limiter Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="app-card rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-violet-600" />
                  <h2 className="font-display text-sm sm:text-base font-bold text-gray-900">
                    Last Successful Attendance
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={onOpenAttendance}
                  className="text-xs font-semibold text-violet-700 hover:underline cursor-pointer"
                >
                  Open History
                </button>
              </div>

              {lastAttendance ? (
                <div className="rounded-xl bg-gray-50 border border-gray-200 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-bold text-gray-900 truncate">
                      {lastAttendance.studentName}
                    </p>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                        lastAttendance.type === 'EXIT'
                          ? 'bg-violet-100 text-violet-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {lastAttendance.type}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-violet-700">
                    {lastAttendance.studentId} · {lastAttendance.batchTiming || 'Batch'}
                  </p>
                  <p className="text-[11px] text-gray-500">
                    Recorded: {formatIsoIst(lastAttendance.timestampIso)} · Date: {lastAttendance.attendanceDate}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-gray-500 py-4 text-center">
                  No attendance entries recorded yet.
                </p>
              )}
            </div>

            <div className="app-card rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-violet-600" />
                <h2 className="font-display text-sm sm:text-base font-bold text-gray-900">
                  Tracking Rate-Limit &amp; Privacy Guard
                </h2>
              </div>
              <div className="rounded-xl bg-violet-50/60 border border-violet-100 p-3.5 space-y-1.5 text-xs text-gray-700">
                <p>
                  <span className="font-semibold text-gray-900">Architecture:</span>{' '}
                  {snapshot.rateLimiter.mode}
                </p>
                <p>
                  <span className="font-semibold text-gray-900">Limit:</span>{' '}
                  <span className="font-mono font-semibold text-violet-700">
                    {snapshot.rateLimiter.maxSearchPerWindow} searches /{' '}
                    {Math.round(snapshot.rateLimiter.windowSeconds / 60)} min
                  </span>{' '}
                  per client IP
                </p>
                <p>
                  <span className="font-semibold text-gray-900">Active Windows:</span>{' '}
                  <span className="font-mono">{snapshot.rateLimiter.activeBuckets}</span> · Last Checked:{' '}
                  {formatIsoIst(snapshot.checkedAtIso)}
                </p>
              </div>
            </div>
          </div>

          {/* Recent Errors (Sanitized — Zero Tokens, Secrets, or PII) */}
          <div className="app-card rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <h2 className="font-display text-sm sm:text-base font-bold text-gray-900">
                  Recent System Errors (Redacted Debug Log)
                </h2>
              </div>
              <span className="text-xs font-mono text-gray-500">
                {snapshot.recentErrors.length} logged
              </span>
            </div>

            {snapshot.recentErrors.length === 0 ? (
              <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-4 flex items-center gap-2.5 text-xs sm:text-sm text-emerald-800">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>No system or API errors recorded since server startup.</span>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-gray-500">
                      <th className="pb-2 font-medium">Time (IST)</th>
                      <th className="pb-2 font-medium">Component</th>
                      <th className="pb-2 font-medium">Code</th>
                      <th className="pb-2 font-medium">Details (Sanitized)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 text-gray-700">
                    {snapshot.recentErrors.map((err) => (
                      <tr key={err.id} className="hover:bg-gray-50/70">
                        <td className="py-2 font-mono text-[11px] whitespace-nowrap text-gray-500">
                          {formatIsoIst(err.timestampIso)}
                        </td>
                        <td className="py-2 font-semibold text-gray-900 whitespace-nowrap">
                          {err.component}
                        </td>
                        <td className="py-2 font-mono text-red-600 whitespace-nowrap">
                          {err.code}
                          {err.statusCode ? ` (${err.statusCode})` : ''}
                        </td>
                        <td className="py-2 text-gray-600 break-words max-w-md">{err.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
};
