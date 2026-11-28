import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  CreditCard,
  Download,
  Edit3,
  FileText,
  GraduationCap,
  History,
  IdCard,
  Loader2,
  MapPin,
  Phone,
  Search,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import { CLASS_OPTIONS } from '../config/defaults';
import { generateAdmissionFormPdf } from '../lib/admissionPdfGenerator';
import {
  computeStudentAttendanceAnalytics,
  DEFAULT_SCHEDULED_DAYS,
  formatIstDisplayDate,
  formatIstShortTime,
  getClientIstNow,
  resolveStudentBatch,
  toEpochMs,
} from '../lib/attendanceUtils';
import { cleanPhone, overrideStudentFeeWithAudit } from '../lib/firestoreService';
import { downloadPaymentReceiptPdf } from '../lib/idCardRenderer';
import {
  AdmissionApplication,
  AttendanceHoliday,
  AttendanceRecord,
  BatchItem,
  FeeAuditLog,
  InstituteSettings,
  PaymentRecord,
  StudentAttendanceDayEntry,
  StudentRecord,
} from '../types';
import { ResolvedImage } from './ResolvedImage';

// =============================================================================
// REUSABLE COMPLETE STUDENT RECORD MODAL (Personal, Academic, Fees, Attendance, Docs)
// =============================================================================
export interface CompleteStudentRecordModalProps {
  student: StudentRecord;
  applications: AdmissionApplication[];
  payments: PaymentRecord[];
  attendance: AttendanceRecord[];
  attendanceHolidays: AttendanceHoliday[];
  batches: BatchItem[];
  feeAuditLogs: FeeAuditLog[];
  settings: InstituteSettings;
  adminEmail: string;
  onClose: () => void;
  onOpenIdCard: (student: StudentRecord) => void;
  onJumpCollectPayment: (student: StudentRecord) => void;
  onToast: (msg: string) => void;
}

export const CompleteStudentRecordModal: React.FC<CompleteStudentRecordModalProps> = ({
  student,
  applications,
  payments,
  attendance,
  attendanceHolidays,
  batches,
  feeAuditLogs,
  settings,
  adminEmail,
  onClose,
  onOpenIdCard,
  onJumpCollectPayment,
  onToast,
}) => {
  const [tab, setTab] = useState<'overview' | 'fees' | 'attendance' | 'documents'>('overview');
  const [downloadingAppPdf, setDownloadingAppPdf] = useState(false);

  // Fee Override State
  const [showOverride, setShowOverride] = useState(false);
  const [overrideFeeInput, setOverrideFeeInput] = useState(String(student.feeAmount));
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [overrideError, setOverrideError] = useState('');

  const linkedApp = useMemo(
    () =>
      applications.find(
        (a) =>
          a.id === student.applicationId ||
          a.applicationNumber === student.applicationNumber ||
          a.studentId === student.studentId
      ),
    [applications, student]
  );

  const studentPayments = useMemo(
    () =>
      payments.filter(
        (p) =>
          p.studentId === student.studentId ||
          (student.applicationId && p.applicationId === student.applicationId)
      ),
    [payments, student]
  );

  const studentAuditLogs = useMemo(
    () => feeAuditLogs.filter((l) => l.studentId === student.studentId),
    [feeAuditLogs, student.studentId]
  );

  const studentAttendanceList = useMemo(
    () => attendance.filter((a) => a.studentId === student.studentId),
    [attendance, student.studentId]
  );

  const istNow = getClientIstNow();
  const [attYear] = useState(istNow.year);
  const [attMonth, setAttMonth] = useState(istNow.month);

  const attendanceAnalytics = useMemo(() => {
    const matchedBatch = resolveStudentBatch(student.batch, batches);
    const recordsByDate: Record<string, StudentAttendanceDayEntry> = {};
    for (const r of studentAttendanceList) {
      recordsByDate[r.attendanceDate] = {
        status: r.attendanceStatus,
        entryTimeMs: toEpochMs(r.entryTime),
        exitTimeMs: toEpochMs(r.exitTime),
        batchTiming: r.batchTiming || student.batch,
      };
    }

    const approvedMs = toEpochMs(student.approvedAt);
    const enrolledDate = approvedMs
      ? new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(approvedMs))
      : undefined;

    return computeStudentAttendanceAnalytics({
      batchId: matchedBatch?.batchId || student.batch,
      batchTiming: matchedBatch?.batchTiming || student.batch,
      enrolledDate,
      scheduleStartDate: matchedBatch?.scheduleStartDate,
      scheduledDays: matchedBatch?.scheduledDays || DEFAULT_SCHEDULED_DAYS,
      recordsByDate,
      holidays: attendanceHolidays,
      year: attYear,
      selectedMonth: attMonth,
      todayIst: istNow.date,
    });
  }, [student, batches, studentAttendanceList, attendanceHolidays, attYear, attMonth, istNow.date]);

  const remainingFee = Math.max(0, (student.feeAmount || 0) - (student.paidAmount || 0));

  const statusBadgeCls =
    student.paymentStatus === 'PAID'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : student.paymentStatus === 'PARTIAL'
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : 'bg-red-50 text-red-700 border-red-200';

  const handleDownloadAdmissionPdf = async () => {
    if (downloadingAppPdf) return;
    setDownloadingAppPdf(true);
    try {
      const appPayload: AdmissionApplication = linkedApp || {
        id: student.applicationId || student.applicationNumber,
        applicationNumber: student.applicationNumber,
        trackingKey: '',
        studentName: student.studentName,
        studentMobile: student.studentMobile,
        studentWhatsapp: student.studentWhatsapp || student.studentMobile,
        fatherName: student.fatherName,
        fatherMobile: student.fatherMobile || '',
        motherName: student.motherName || '—',
        motherMobile: student.motherMobile || '',
        dob: student.dob,
        gender: student.gender || 'Male',
        address: student.address || '—',
        village: student.village || '—',
        postOffice: student.postOffice || '—',
        district: student.district || '—',
        state: student.state || 'Bihar',
        pinCode: student.pinCode || '—',
        studentClass: (student.studentClass as AdmissionApplication['studentClass']) || 'Class 12',
        stream: (student.stream as AdmissionApplication['stream']) || 'Science',
        course: student.course,
        batch: student.batch,
        photoUrl: student.photoUrl,
        photoMediaId: student.photoMediaId,
        feeAmount: student.feeAmount,
        paidAmount: student.paidAmount,
        paymentStatus: student.paymentStatus,
        status: 'approved',
        declarationAccepted: true,
        studentId: student.studentId,
        submittedAt: student.approvedAt,
        updatedAt: student.updatedAt,
      };
      await generateAdmissionFormPdf(appPayload, settings);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to generate admission form PDF.');
    } finally {
      setDownloadingAppPdf(false);
    }
  };

  const handleSaveFeeOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (overrideBusy) return;
    setOverrideError('');
    setOverrideBusy(true);
    try {
      await overrideStudentFeeWithAudit({
        student,
        newFeeAmount: Number(overrideFeeInput),
        reason: overrideReason,
        adminEmail,
      });
      setShowOverride(false);
      setOverrideReason('');
      onToast(`Updated fee for ${student.studentName} and logged audit trail.`);
    } catch (err) {
      setOverrideError(err instanceof Error ? err.message : 'Fee override failed.');
    } finally {
      setOverrideBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="max-w-4xl w-full bg-white border border-gray-200 rounded-2xl shadow-2xl overflow-hidden my-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Student Identity Header */}
        <div className="px-5 py-4 bg-violet-50/70 border-b border-violet-100 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-12 h-14 rounded-xl overflow-hidden border border-violet-200 bg-white shrink-0">
              <ResolvedImage
                url={student.photoUrl}
                mediaId={student.photoMediaId}
                isPrivate
                alt={student.studentName}
                className="w-full h-full object-cover"
                fallbackLabel={student.studentName}
              />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base sm:text-lg font-bold text-gray-950 truncate">
                  {student.studentName}
                </h2>
                <span
                  className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${statusBadgeCls}`}
                >
                  {student.paymentStatus}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                    student.status === 'active'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-red-100 text-red-700'
                  }`}
                >
                  {student.status}
                </span>
              </div>
              <p className="text-xs font-mono text-violet-700 font-semibold mt-0.5 truncate">
                {student.studentId} · App: {student.applicationNumber} · +91 {student.studentMobile}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close student record"
            className="p-1.5 rounded-xl text-gray-500 hover:text-gray-900 hover:bg-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-Navigation Tabs */}
        <div className="px-5 pt-3 border-b border-gray-200 flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'overview', label: 'Personal & Academic', icon: User },
              { id: 'fees', label: `Fees & Payments (${studentPayments.length})`, icon: CreditCard },
              { id: 'attendance', label: 'Attendance', icon: CalendarCheck },
              { id: 'documents', label: 'Documents & ID Card', icon: FileText },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                  tab === item.id
                    ? 'border-violet-600 text-violet-700'
                    : 'border-transparent text-gray-500 hover:text-gray-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="p-5 max-h-[68vh] overflow-y-auto space-y-5">
          {/* TAB 1: PERSONAL & ACADEMIC */}
          {tab === 'overview' && (
            <div className="space-y-5">
              {/* Quick Fee Strip */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl bg-gray-50 border border-gray-200 p-3.5">
                  <p className="text-[11px] font-semibold text-gray-500">Total Course Fees</p>
                  <p className="font-mono text-lg font-bold text-gray-900 mt-0.5 tabular-nums">
                    ₹{(student.feeAmount || 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5">
                  <p className="text-[11px] font-semibold text-emerald-700">Verified Paid Fees</p>
                  <p className="font-mono text-lg font-bold text-emerald-700 mt-0.5 tabular-nums">
                    ₹{(student.paidAmount || 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <div
                  className={`rounded-xl border p-3.5 ${
                    remainingFee > 0 ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'
                  }`}
                >
                  <p
                    className={`text-[11px] font-semibold ${
                      remainingFee > 0 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    Remaining Balance
                  </p>
                  <p
                    className={`font-mono text-lg font-black mt-0.5 tabular-nums ${
                      remainingFee > 0 ? 'text-red-600' : 'text-emerald-700'
                    }`}
                  >
                    ₹{remainingFee.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Personal Details */}
                <div className="rounded-2xl border border-gray-200 p-4 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-violet-700 uppercase tracking-wider">
                    <User className="w-3.5 h-3.5" />
                    Personal Details
                  </div>
                  <div className="grid grid-cols-2 gap-y-2 gap-x-3 text-xs">
                    <div>
                      <span className="text-gray-500 block">Student Name</span>
                      <span className="font-semibold text-gray-900">{student.studentName}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Gender</span>
                      <span className="font-semibold text-gray-900">{student.gender || '—'}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Registered Mobile</span>
                      <span className="font-mono font-semibold text-gray-900">{student.studentMobile}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">WhatsApp</span>
                      <span className="font-mono font-semibold text-gray-900">
                        {student.studentWhatsapp || student.studentMobile}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Father&apos;s Name</span>
                      <span className="font-semibold text-gray-900">{student.fatherName}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Father&apos;s Mobile</span>
                      <span className="font-mono font-semibold text-gray-900">
                        {student.fatherMobile || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Mother&apos;s Name</span>
                      <span className="font-semibold text-gray-900">{student.motherName || '—'}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Mother&apos;s Mobile</span>
                      <span className="font-mono font-semibold text-gray-900">
                        {student.motherMobile || '—'}
                      </span>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-gray-100 text-xs">
                    <span className="text-gray-500 inline-flex items-center gap-1 mb-0.5">
                      <MapPin className="w-3 h-3" />
                      Address
                    </span>
                    <p className="font-medium text-gray-900">
                      {[student.address, student.village, student.postOffice, student.district, student.state, student.pinCode]
                        .filter(Boolean)
                        .join(', ') || '—'}
                    </p>
                  </div>
                </div>

                {/* Academic Details */}
                <div className="rounded-2xl border border-gray-200 p-4 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-violet-700 uppercase tracking-wider">
                    <GraduationCap className="w-3.5 h-3.5" />
                    Academic Details
                  </div>
                  <div className="grid grid-cols-2 gap-y-2.5 gap-x-3 text-xs">
                    <div>
                      <span className="text-gray-500 block">Student ID</span>
                      <span className="font-mono font-bold text-violet-700">{student.studentId}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Application No</span>
                      <span className="font-mono font-semibold text-gray-900">
                        {student.applicationNumber}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Class</span>
                      <span className="font-semibold text-gray-900">{student.studentClass}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Stream</span>
                      <span className="font-semibold text-gray-900">{student.stream || 'Science'}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Course</span>
                      <span className="font-semibold text-gray-900">{student.course}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Batch Timing</span>
                      <span className="font-semibold text-gray-900">{student.batch}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Session</span>
                      <span className="font-mono font-semibold text-gray-900">
                        {student.academicSession}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Security Code</span>
                      <span className="font-mono font-bold text-gray-900">{student.securityCode}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: FEES, PAYMENT HISTORY & AUDITED FEE OVERRIDE */}
          {tab === 'fees' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-sm font-bold text-gray-900">
                    Fee Ledger &amp; Payment History
                  </h3>
                  <p className="text-xs text-gray-500">
                    Total: ₹{student.feeAmount.toLocaleString('en-IN')} · Paid: ₹
                    {student.paidAmount.toLocaleString('en-IN')} · Remaining: ₹
                    {remainingFee.toLocaleString('en-IN')}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setOverrideFeeInput(String(student.feeAmount));
                      setOverrideError('');
                      setShowOverride((s) => !s);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-800 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Override Fee (Audited)
                  </button>
                  {remainingFee > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onJumpCollectPayment(student);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      <CreditCard className="w-3.5 h-3.5" />
                      Collect Payment
                    </button>
                  )}
                </div>
              </div>

              {showOverride && (
                <form
                  onSubmit={handleSaveFeeOverride}
                  className="rounded-2xl border-2 border-violet-200 bg-violet-50/40 p-4 space-y-3"
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-violet-900">
                    <ShieldAlert className="w-4 h-4 text-violet-600" />
                    Individual Student Fee Override (Logged in Fee Audit Trail)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        New Total Fee (₹) *
                      </label>
                      <input
                        type="number"
                        min={student.paidAmount}
                        max={500000}
                        required
                        value={overrideFeeInput}
                        onChange={(e) => setOverrideFeeInput(e.target.value)}
                        className="w-full rounded-xl bg-white border border-gray-200 px-3 py-2 text-sm font-mono focus:outline-none focus:border-violet-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        Reason for Adjustment *
                      </label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        maxLength={300}
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                        placeholder="e.g., Merit scholarship / sibling discount"
                        className="w-full rounded-xl bg-white border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:border-violet-500"
                      />
                    </div>
                  </div>
                  {overrideError && (
                    <p className="text-xs font-semibold text-red-600">{overrideError}</p>
                  )}
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowOverride(false)}
                      className="px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={overrideBusy}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      {overrideBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Apply Override
                    </button>
                  </div>
                </form>
              )}

              {/* Payments Table */}
              {studentPayments.length === 0 ? (
                <div className="rounded-2xl border border-gray-200 p-6 text-center text-xs text-gray-500">
                  No fee payments recorded for this student yet.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-gray-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                      <tr>
                        <th className="py-2.5 px-3 font-semibold">Receipt No</th>
                        <th className="py-2.5 px-3 font-semibold">Date</th>
                        <th className="py-2.5 px-3 font-semibold">Mode</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Amount</th>
                        <th className="py-2.5 px-3 font-semibold">Remarks</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Receipt</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {studentPayments.map((p) => (
                        <tr key={p.id} className="hover:bg-gray-50/70">
                          <td className="py-2.5 px-3 font-mono font-semibold text-violet-700">
                            {p.receiptNumber}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-gray-600">
                            {p.paymentDate ||
                              (p.paidAt?.toDate ? p.paidAt.toDate().toLocaleDateString('en-IN') : '—')}
                          </td>
                          <td className="py-2.5 px-3 text-gray-700">{p.method}</td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                            ₹{p.amount.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-3 text-gray-600 max-w-[160px] truncate">
                            {p.notes || p.referenceNo || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                void downloadPaymentReceiptPdf(
                                  p,
                                  settings,
                                  student.feeAmount,
                                  p.updatedPaid ?? student.paidAmount
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-50 hover:bg-violet-100 text-violet-700 font-semibold cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              PDF
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Audit Logs for this Student */}
              {studentAuditLogs.length > 0 && (
                <div className="rounded-2xl border border-gray-200 p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-gray-700">
                    <History className="w-3.5 h-3.5 text-violet-600" />
                    Fee Override Audit Log ({studentAuditLogs.length})
                  </div>
                  <div className="divide-y divide-gray-100 text-xs">
                    {studentAuditLogs.map((log) => (
                      <div key={log.id} className="py-2 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold text-gray-900">
                            ₹{log.previousFee.toLocaleString('en-IN')} → ₹
                            {log.newFee.toLocaleString('en-IN')}
                          </span>
                          <p className="text-[11px] text-gray-600">{log.reason}</p>
                        </div>
                        <div className="text-right text-[10px] text-gray-500">
                          <p>{log.modifiedBy}</p>
                          <p className="font-mono">
                            {log.modifiedAt?.toDate
                              ? log.modifiedAt.toDate().toLocaleDateString('en-IN')
                              : 'Just now'}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: ATTENDANCE DETAILS */}
          {tab === 'attendance' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl bg-violet-50 border border-violet-200 p-3.5">
                  <p className="text-[11px] font-semibold text-violet-700">Yearly Attendance %</p>
                  <p className="font-mono text-xl font-black text-violet-800 mt-0.5">
                    {attendanceAnalytics.yearlySummary.percentage}%
                  </p>
                </div>
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5">
                  <p className="text-[11px] font-semibold text-emerald-700">Total Present</p>
                  <p className="font-mono text-xl font-bold text-emerald-700 mt-0.5">
                    {attendanceAnalytics.yearlySummary.presentDays}
                  </p>
                </div>
                <div className="rounded-xl bg-red-50 border border-red-200 p-3.5">
                  <p className="text-[11px] font-semibold text-red-700">Total Absent</p>
                  <p className="font-mono text-xl font-bold text-red-600 mt-0.5">
                    {attendanceAnalytics.yearlySummary.absentDays}
                  </p>
                </div>
                <div className="rounded-xl bg-gray-50 border border-gray-200 p-3.5">
                  <p className="text-[11px] font-semibold text-gray-600">Scheduled Days ({attYear})</p>
                  <p className="font-mono text-xl font-bold text-gray-900 mt-0.5">
                    {attendanceAnalytics.yearlySummary.scheduledDays}
                  </p>
                </div>
              </div>

              {/* Month-wise Breakdown */}
              <div className="rounded-2xl border border-gray-200 p-4 space-y-2.5">
                <h4 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                  Month-wise Summary ({attYear})
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                  {attendanceAnalytics.monthlyBreakdown.map((m) => (
                    <button
                      key={m.month}
                      type="button"
                      onClick={() => setAttMonth(m.month)}
                      className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                        attMonth === m.month
                          ? 'bg-violet-50 border-violet-300'
                          : 'bg-gray-50 border-gray-200 hover:bg-white'
                      }`}
                    >
                      <p className="text-[11px] font-bold text-gray-900">{m.monthShort}</p>
                      <p className="font-mono text-xs font-bold text-violet-700 mt-0.5">
                        {m.percentage}%
                      </p>
                      <p className="text-[10px] text-gray-500">
                        P:{m.presentDays} · A:{m.absentDays}
                      </p>
                    </button>
                  ))}
                </div>
              </div>

              {/* Daily Entry / Exit Records */}
              <div className="rounded-2xl border border-gray-200 overflow-hidden">
                <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                  <h4 className="text-xs font-bold text-gray-900">
                    Recorded Daily Entry / Exit Log ({studentAttendanceList.length})
                  </h4>
                </div>
                {studentAttendanceList.length === 0 ? (
                  <p className="p-6 text-center text-xs text-gray-500">
                    No attendance logs recorded yet for this student.
                  </p>
                ) : (
                  <div className="overflow-x-auto max-h-60">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-gray-50 text-gray-500 border-b border-gray-100">
                        <tr>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3">Entry Time</th>
                          <th className="py-2 px-3">Exit Time</th>
                          <th className="py-2 px-3">Source</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {studentAttendanceList.slice(0, 40).map((a) => (
                          <tr key={a.id}>
                            <td className="py-2 px-3 font-mono text-gray-900">
                              {formatIstDisplayDate(a.attendanceDate)}
                            </td>
                            <td className="py-2 px-3">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                  a.attendanceStatus === 'Present'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-red-50 text-red-700'
                                }`}
                              >
                                {a.attendanceStatus}
                              </span>
                            </td>
                            <td className="py-2 px-3 font-mono text-emerald-700">
                              {a.entryTime ? formatIstShortTime(a.entryTime) : '—'}
                            </td>
                            <td className="py-2 px-3 font-mono text-violet-700">
                              {a.exitTime ? formatIstShortTime(a.exitTime) : '—'}
                            </td>
                            <td className="py-2 px-3 text-gray-500 uppercase text-[10px]">
                              {a.source}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: DOCUMENTS & DOWNLOADS */}
          {tab === 'documents' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => void handleDownloadAdmissionPdf()}
                  disabled={downloadingAppPdf}
                  className="app-card rounded-2xl p-4 text-left hover:border-violet-300 transition-colors cursor-pointer space-y-2"
                >
                  <div className="w-9 h-9 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                    {downloadingAppPdf ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FileText className="w-4 h-4" />
                    )}
                  </div>
                  <p className="text-xs font-bold text-gray-900">Admission Form PDF</p>
                  <p className="text-[11px] text-gray-500">
                    Download complete official admission summary PDF.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenIdCard(student);
                  }}
                  className="app-card rounded-2xl p-4 text-left hover:border-violet-300 transition-colors cursor-pointer space-y-2"
                >
                  <div className="w-9 h-9 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                    <IdCard className="w-4 h-4" />
                  </div>
                  <p className="text-xs font-bold text-gray-900">Student ID Card</p>
                  <p className="text-[11px] text-gray-500">
                    View &amp; download Front + Back CR80 ID Card (QR enabled).
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('fees')}
                  className="app-card rounded-2xl p-4 text-left hover:border-violet-300 transition-colors cursor-pointer space-y-2"
                >
                  <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                    <Download className="w-4 h-4" />
                  </div>
                  <p className="text-xs font-bold text-gray-900">
                    Payment Receipts ({studentPayments.length})
                  </p>
                  <p className="text-[11px] text-gray-500">
                    Download any verified fee payment receipt PDF.
                  </p>
                </button>
              </div>

              {/* Uploaded Verification Documents */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-gray-200 p-4 space-y-2">
                  <p className="text-xs font-bold text-gray-900">Uploaded Identity Proof</p>
                  {student.idProofUrl || student.idProofMediaId ? (
                    <div className="h-44 rounded-xl overflow-hidden border border-gray-200 bg-gray-50">
                      <ResolvedImage
                        url={student.idProofUrl}
                        mediaId={student.idProofMediaId}
                        isPrivate
                        alt="Identity Proof"
                        className="w-full h-full object-contain"
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-gray-400">No identity proof uploaded.</p>
                  )}
                </div>

                <div className="rounded-2xl border border-gray-200 p-4 space-y-2">
                  <p className="text-xs font-bold text-gray-900">Uploaded Marksheet</p>
                  {student.marksheetUrl || student.marksheetMediaId ? (
                    <div className="h-44 rounded-xl overflow-hidden border border-gray-200 bg-gray-50">
                      <ResolvedImage
                        url={student.marksheetUrl}
                        mediaId={student.marksheetMediaId}
                        isPrivate
                        alt="Marksheet"
                        className="w-full h-full object-contain"
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-gray-400">No marksheet uploaded.</p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// =============================================================================
// PART 3: SEARCH ANY STUDENT DEDICATED ADMIN PANEL
// =============================================================================
interface AdminStudentSearchPanelProps {
  students: StudentRecord[];
  applications: AdmissionApplication[];
  batches: BatchItem[];
  onSelectStudent: (student: StudentRecord) => void;
  onSelectApplication: (app: AdmissionApplication) => void;
  onJumpCollectPayment: (student: StudentRecord) => void;
}

export const AdminStudentSearchPanel: React.FC<AdminStudentSearchPanelProps> = ({
  students,
  applications,
  batches,
  onSelectStudent,
  onSelectApplication,
  onJumpCollectPayment,
}) => {
  const [queryText, setQueryText] = useState('');
  const [filterClass, setFilterClass] = useState('');
  const [filterBatch, setFilterBatch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(24);

  const normalizedQuery = queryText.trim();
  const normalizedLower = normalizedQuery.toLowerCase();
  const normalizedMobileDigits = cleanPhone(normalizedQuery);
  const rawDigitsOnly = normalizedQuery.replace(/[^0-9]/g, '');
  const normalizedCode = normalizedQuery.replace(/^ZOC:/i, '').trim().toUpperCase();

  const matchedStudents = useMemo(() => {
    return students.filter((s) => {
      if (filterClass && s.studentClass !== filterClass) return false;
      if (filterBatch && s.batch !== filterBatch) return false;
      if (!normalizedQuery) return true;

      const sMob = cleanPhone(s.studentMobile);
      const sWa = cleanPhone(s.studentWhatsapp);
      const fMob = cleanPhone(s.fatherMobile);
      const mMob = cleanPhone(s.motherMobile);

      const mobileMatch =
        (normalizedMobileDigits.length >= 4 &&
          (sMob.includes(normalizedMobileDigits) ||
            sWa.includes(normalizedMobileDigits) ||
            fMob.includes(normalizedMobileDigits) ||
            mMob.includes(normalizedMobileDigits))) ||
        (rawDigitsOnly.length >= 4 &&
          (sMob.includes(rawDigitsOnly) || sWa.includes(rawDigitsOnly)));

      const nameMatch =
        s.studentName.toLowerCase().includes(normalizedLower) ||
        s.fatherName.toLowerCase().includes(normalizedLower);

      const idMatch =
        s.studentId.toUpperCase().includes(normalizedCode) ||
        s.applicationNumber.toUpperCase().includes(normalizedCode);

      return mobileMatch || nameMatch || idMatch;
    });
  }, [students, filterClass, filterBatch, normalizedQuery, normalizedLower, normalizedMobileDigits, rawDigitsOnly, normalizedCode]);

  const matchedPendingApps = useMemo(() => {
    if (!normalizedQuery) return [];
    return applications.filter((a) => {
      if (a.status === 'approved' && a.studentId) return false;
      if (filterClass && a.studentClass !== filterClass) return false;
      if (filterBatch && a.batch !== filterBatch) return false;

      const aMob = cleanPhone(a.studentMobile);
      const mobileMatch =
        (normalizedMobileDigits.length >= 4 && aMob.includes(normalizedMobileDigits)) ||
        (rawDigitsOnly.length >= 4 && aMob.includes(rawDigitsOnly));
      const nameMatch =
        a.studentName.toLowerCase().includes(normalizedLower) ||
        a.fatherName.toLowerCase().includes(normalizedLower);
      const idMatch = a.applicationNumber.toUpperCase().includes(normalizedCode);

      return mobileMatch || nameMatch || idMatch;
    });
  }, [applications, filterClass, filterBatch, normalizedQuery, normalizedLower, normalizedMobileDigits, rawDigitsOnly, normalizedCode]);

  const uniqueBatchTimings = useMemo(
    () => Array.from(new Set([...batches.map((b) => b.timing), ...students.map((s) => s.batch)])),
    [batches, students]
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-lg sm:text-xl font-bold text-gray-900">
          Search Any Student
        </h1>
        <p className="text-xs sm:text-sm text-gray-500">
          Instantly look up any student by Registered Mobile Number (with or without +91), Student Name, Student ID, or Application Number.
        </p>
      </div>

      {/* Prominent Search Card */}
      <div className="app-card rounded-2xl p-4 sm:p-5 border border-violet-200 bg-violet-50/25 space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-violet-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={queryText}
              onChange={(e) => {
                setQueryText(e.target.value);
                setVisibleLimit(24);
              }}
              placeholder="Enter Mobile (e.g. 6299475970 or +91 ...), Student Name, ZOC-2026-..., or App No..."
              className="w-full rounded-xl bg-white border border-violet-200 focus:border-violet-600 pl-10 pr-9 py-2.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none shadow-2xs"
            />
            {queryText && (
              <button
                type="button"
                onClick={() => setQueryText('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <select
            value={filterClass}
            onChange={(e) => setFilterClass(e.target.value)}
            className="rounded-xl bg-white border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
          >
            <option value="">All Classes</option>
            {CLASS_OPTIONS.map((cls) => (
              <option key={cls} value={cls}>
                {cls}
              </option>
            ))}
          </select>

          <select
            value={filterBatch}
            onChange={(e) => setFilterBatch(e.target.value)}
            className="rounded-xl bg-white border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
          >
            <option value="">All Batches</option>
            {uniqueBatchTimings.map((bt) => (
              <option key={bt} value={bt}>
                {bt}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
          <span>
            Showing <strong className="text-violet-700 font-mono">{matchedStudents.length}</strong>{' '}
            enrolled student{matchedStudents.length === 1 ? '' : 's'}
            {matchedPendingApps.length > 0 && (
              <>
                {' '}
                and <strong className="text-amber-700 font-mono">{matchedPendingApps.length}</strong>{' '}
                pending/unapproved application{matchedPendingApps.length === 1 ? '' : 's'}
              </>
            )}
          </span>
          {normalizedQuery && matchedStudents.length > 1 && (
            <span className="text-[11px] font-semibold text-violet-700">
              Multiple matches found — select a student below to open their complete record
            </span>
          )}
        </div>
      </div>

      {/* Enrolled Student Matches */}
      {matchedStudents.length === 0 && matchedPendingApps.length === 0 ? (
        <div className="app-card rounded-2xl p-10 text-center">
          <AlertCircle className="w-8 h-8 text-gray-300 mx-auto mb-2" />
          <p className="text-sm font-semibold text-gray-900">No Matching Students Found</p>
          <p className="text-xs text-gray-500 mt-1">
            Try searching by 10-digit mobile number, first name, Student ID, or Application Number.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {matchedStudents.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {matchedStudents.slice(0, visibleLimit).map((stu) => {
                const rem = Math.max(0, (stu.feeAmount || 0) - (stu.paidAmount || 0));
                return (
                  <div
                    key={stu.id}
                    className="app-card rounded-2xl p-4 hover:border-violet-300 transition-all flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-12 h-14 rounded-xl overflow-hidden border border-gray-200 bg-gray-50 shrink-0">
                        <ResolvedImage
                          url={stu.photoUrl}
                          mediaId={stu.photoMediaId}
                          isPrivate
                          alt={stu.studentName}
                          className="w-full h-full object-cover"
                          fallbackLabel={stu.studentName}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-display text-sm font-bold text-gray-900 truncate">
                            {stu.studentName}
                          </h3>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase shrink-0 ${
                              stu.paymentStatus === 'PAID'
                                ? 'bg-emerald-50 text-emerald-700'
                                : stu.paymentStatus === 'PARTIAL'
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-red-50 text-red-700'
                            }`}
                          >
                            {stu.paymentStatus}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono font-semibold text-violet-700 truncate mt-0.5">
                          {stu.studentId} · {stu.applicationNumber}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-600">
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Phone className="w-3 h-3 text-gray-400" />
                            {stu.studentMobile}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <BookOpen className="w-3 h-3 text-gray-400" />
                            {stu.studentClass} · {stu.batch}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-gray-100 flex items-center justify-between gap-2">
                      <div className="text-xs font-mono">
                        <span className="text-gray-500">Due: </span>
                        <span className={rem > 0 ? 'font-bold text-red-600' : 'font-bold text-emerald-600'}>
                          ₹{rem.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {rem > 0 && (
                          <button
                            type="button"
                            onClick={() => onJumpCollectPayment(stu)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 text-xs font-semibold cursor-pointer"
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            Collect Fee
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectStudent(stu)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
                        >
                          Open Complete Record
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {matchedStudents.length > visibleLimit && (
            <div className="text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((v) => v + 24)}
                className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
              >
                Load More ({matchedStudents.length - visibleLimit} remaining)
              </button>
            </div>
          )}

          {/* Pending/Unapproved Applications matching query */}
          {matchedPendingApps.length > 0 && (
            <div className="app-card rounded-2xl p-4 space-y-3">
              <h3 className="text-xs font-bold text-amber-800 uppercase tracking-wider">
                Matching Admission Applications (Not Yet Approved)
              </h3>
              <div className="divide-y divide-gray-100">
                {matchedPendingApps.slice(0, 10).map((app) => (
                  <div
                    key={app.id}
                    className="py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <p className="font-bold text-gray-900">{app.studentName}</p>
                      <p className="font-mono text-gray-500">
                        {app.applicationNumber} · {app.studentMobile} · {app.studentClass} · {app.batch}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectApplication(app)}
                      className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 font-semibold cursor-pointer"
                    >
                      Review Application
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
