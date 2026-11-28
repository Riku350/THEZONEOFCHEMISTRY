import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Download,
  IndianRupee,
  Loader2,
  Phone,
  Receipt,
  Search,
  User,
  X,
} from 'lucide-react';
import { CLASS_OPTIONS } from '../config/defaults';
import { getClientIstNow } from '../lib/attendanceUtils';
import { cleanPhone, recordVerifiedPayment } from '../lib/firestoreService';
import { downloadPaymentReceiptPdf } from '../lib/idCardRenderer';
import {
  BatchItem,
  InstituteSettings,
  PaymentMethod,
  PaymentRecord,
  StudentRecord,
} from '../types';
import { ResolvedImage } from './ResolvedImage';

interface AdminPaymentCollectionProps {
  students: StudentRecord[];
  payments: PaymentRecord[];
  batches: BatchItem[];
  settings: InstituteSettings;
  adminEmail: string;
  initialStudentId?: string | null;
  onClearInitialStudent?: () => void;
  onToast: (msg: string) => void;
}

const PAYMENT_MODES: PaymentMethod[] = ['Cash', 'UPI', 'Bank Transfer', 'Other'];

const inputCls =
  'w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3.5 py-2.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none transition-colors';

export const AdminPaymentCollection: React.FC<AdminPaymentCollectionProps> = ({
  students,
  payments,
  batches,
  settings,
  adminEmail,
  initialStudentId,
  onClearInitialStudent,
  onToast,
}) => {
  const [filterClass, setFilterClass] = useState('');
  const [filterBatch, setFilterBatch] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState<string>(initialStudentId || '');

  // Payment Form State
  const [amountInput, setAmountInput] = useState('');
  const [paymentDate, setPaymentDate] = useState(getClientIstNow().date);
  const [method, setMethod] = useState<PaymentMethod>('Cash');
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastReceipt, setLastReceipt] = useState<{
    payment: PaymentRecord;
    totalFee: number;
    totalPaid: number;
  } | null>(null);

  useEffect(() => {
    if (initialStudentId) {
      setSelectedStudentId(initialStudentId);
      setLastReceipt(null);
      setErrorMsg('');
      onClearInitialStudent?.();
    }
  }, [initialStudentId, onClearInitialStudent]);

  const uniqueBatches = useMemo(
    () => Array.from(new Set([...batches.map((b) => b.timing), ...students.map((s) => s.batch)])),
    [batches, students]
  );

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim();
    const qLower = q.toLowerCase();
    const qMobile = cleanPhone(q);
    const qDigits = q.replace(/[^0-9]/g, '');
    const qCode = q.replace(/^ZOC:/i, '').trim().toUpperCase();

    return students.filter((s) => {
      if (filterClass && s.studentClass !== filterClass) return false;
      if (filterBatch && s.batch !== filterBatch) return false;
      if (!q) return true;

      const sMob = cleanPhone(s.studentMobile);
      const sWa = cleanPhone(s.studentWhatsapp);
      const fMob = cleanPhone(s.fatherMobile);

      const mobileMatch =
        (qMobile.length >= 4 && (sMob.includes(qMobile) || sWa.includes(qMobile) || fMob.includes(qMobile))) ||
        (qDigits.length >= 4 && (sMob.includes(qDigits) || sWa.includes(qDigits)));

      const nameMatch =
        s.studentName.toLowerCase().includes(qLower) ||
        s.fatherName.toLowerCase().includes(qLower);

      const idMatch =
        s.studentId.toUpperCase().includes(qCode) ||
        s.applicationNumber.toUpperCase().includes(qCode);

      return mobileMatch || nameMatch || idMatch;
    });
  }, [students, filterClass, filterBatch, searchQuery]);

  const selectedStudent = useMemo(
    () => students.find((s) => s.studentId === selectedStudentId) || null,
    [students, selectedStudentId]
  );

  const selectedStudentPayments = useMemo(() => {
    if (!selectedStudent) return [];
    return payments.filter(
      (p) =>
        p.studentId === selectedStudent.studentId ||
        (selectedStudent.applicationId && p.applicationId === selectedStudent.applicationId)
    );
  }, [payments, selectedStudent]);

  const remainingBalance = selectedStudent
    ? Math.max(0, (selectedStudent.feeAmount || 0) - (selectedStudent.paidAmount || 0))
    : 0;

  const handleSelectStudent = (stu: StudentRecord) => {
    setSelectedStudentId(stu.studentId);
    setAmountInput('');
    setReferenceNo('');
    setNotes('');
    setErrorMsg('');
    setLastReceipt(null);
  };

  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !selectedStudent) return;

    const amount = Math.round(Number(amountInput));
    if (!Number.isFinite(amount) || amount <= 0) {
      setErrorMsg('Please enter a valid payment amount greater than ₹0.');
      return;
    }
    if (selectedStudent.feeAmount > 0 && amount > remainingBalance) {
      setErrorMsg(
        `Amount cannot exceed remaining balance of ₹${remainingBalance.toLocaleString('en-IN')}.`
      );
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const payment = await recordVerifiedPayment({
        student: selectedStudent,
        amount,
        method,
        paymentDate,
        referenceNo,
        notes,
        adminEmail,
      });

      setLastReceipt({
        payment,
        totalFee: selectedStudent.feeAmount,
        totalPaid: payment.updatedPaid ?? selectedStudent.paidAmount + amount,
      });
      setAmountInput('');
      setReferenceNo('');
      setNotes('');
      onToast(
        `Recorded ₹${amount.toLocaleString('en-IN')} payment for ${selectedStudent.studentName} (${payment.receiptNumber}).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Payment recording failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-lg sm:text-xl font-bold text-gray-900">
          Payment Collection
        </h1>
        <p className="text-xs sm:text-sm text-gray-500">
          Search any student by registered mobile number, name, or ID, record verified fee payments atomically, and download official receipts.
        </p>
      </div>

      {/* Filter & Mobile Search Bar */}
      <div className="app-card rounded-2xl p-4 border border-violet-200 bg-violet-50/20 grid grid-cols-1 sm:grid-cols-12 gap-3">
        <div className="sm:col-span-6 relative">
          <Search className="w-4 h-4 text-violet-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Mobile (+91 or 10-digit), Name, Student ID, App No..."
            className="w-full rounded-xl bg-white border border-violet-200 focus:border-violet-600 pl-10 pr-8 py-2.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="sm:col-span-3">
          <select
            value={filterClass}
            onChange={(e) => setFilterClass(e.target.value)}
            className="w-full rounded-xl bg-white border border-gray-200 px-3 py-2.5 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
          >
            <option value="">All Classes</option>
            {CLASS_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-3">
          <select
            value={filterBatch}
            onChange={(e) => setFilterBatch(e.target.value)}
            className="w-full rounded-xl bg-white border border-gray-200 px-3 py-2.5 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
          >
            <option value="">All Batches</option>
            {uniqueBatches.map((bt) => (
              <option key={bt} value={bt}>
                {bt}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column: Matching Student Selector */}
        <div className="lg:col-span-5 app-card rounded-2xl overflow-hidden">
          <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
            <h2 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
              Select Student ({filteredStudents.length})
            </h2>
            <span className="text-[11px] text-gray-500">Tap to collect fee</span>
          </div>

          <div className="max-h-[540px] overflow-y-auto divide-y divide-gray-100">
            {filteredStudents.length === 0 ? (
              <div className="p-8 text-center text-xs text-gray-500">
                No students match your search criteria.
              </div>
            ) : (
              filteredStudents.slice(0, 60).map((stu) => {
                const rem = Math.max(0, (stu.feeAmount || 0) - (stu.paidAmount || 0));
                const isSelected = stu.studentId === selectedStudentId;
                return (
                  <button
                    key={stu.id}
                    type="button"
                    onClick={() => handleSelectStudent(stu)}
                    className={`w-full text-left p-3.5 flex items-center gap-3 transition-colors cursor-pointer ${
                      isSelected ? 'bg-violet-50 border-l-4 border-l-violet-600' : 'hover:bg-gray-50'
                    }`}
                  >
                    <div className="w-10 h-12 rounded-lg overflow-hidden border border-gray-200 bg-white shrink-0">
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
                      <p className="text-xs sm:text-sm font-bold text-gray-900 truncate">
                        {stu.studentName}
                      </p>
                      <p className="text-[11px] font-mono text-violet-700 truncate">
                        {stu.studentId} · {stu.studentMobile}
                      </p>
                      <p className="text-[11px] text-gray-500 truncate">
                        {stu.studentClass} · {stu.batch}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-bold ${
                          stu.paymentStatus === 'PAID'
                            ? 'bg-emerald-50 text-emerald-700'
                            : stu.paymentStatus === 'PARTIAL'
                            ? 'bg-amber-50 text-amber-700'
                            : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {stu.paymentStatus}
                      </span>
                      <p
                        className={`font-mono text-xs font-bold mt-1 tabular-nums ${
                          rem > 0 ? 'text-red-600' : 'text-emerald-600'
                        }`}
                      >
                        {rem > 0 ? `Due ₹${rem.toLocaleString('en-IN')}` : 'Paid'}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Selected Student Profile + Add Payment Form + Receipt + History */}
        <div className="lg:col-span-7 space-y-4">
          {!selectedStudent ? (
            <div className="app-card rounded-2xl p-10 text-center min-h-[320px] flex flex-col items-center justify-center">
              <div className="w-12 h-12 rounded-2xl bg-violet-50 border border-violet-100 text-violet-600 flex items-center justify-center mb-3">
                <IndianRupee className="w-6 h-6" />
              </div>
              <h3 className="font-display text-base font-bold text-gray-900">
                Select a Student to Collect Payment
              </h3>
              <p className="mt-1 text-xs sm:text-sm text-gray-500 max-w-sm">
                Search by mobile number, name, or Student ID on the left to inspect fees, record a verified payment, and generate a receipt PDF.
              </p>
            </div>
          ) : (
            <>
              {/* Student Fee Summary Card */}
              <div className="app-card rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex items-center gap-4">
                  <div className="w-14 h-16 rounded-xl overflow-hidden border border-violet-200 bg-gray-50 shrink-0">
                    <ResolvedImage
                      url={selectedStudent.photoUrl}
                      mediaId={selectedStudent.photoMediaId}
                      isPrivate
                      alt={selectedStudent.studentName}
                      className="w-full h-full object-cover"
                      fallbackLabel={selectedStudent.studentName}
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-base sm:text-lg font-bold text-gray-900 truncate">
                        {selectedStudent.studentName}
                      </h2>
                      <span
                        className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          selectedStudent.paymentStatus === 'PAID'
                            ? 'bg-emerald-100 text-emerald-800'
                            : selectedStudent.paymentStatus === 'PARTIAL'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {selectedStudent.paymentStatus}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-violet-700 font-semibold mt-0.5">
                      {selectedStudent.studentId} · App: {selectedStudent.applicationNumber}
                    </p>
                    <p className="text-xs text-gray-600 mt-0.5 flex flex-wrap items-center gap-x-3">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Phone className="w-3 h-3 text-gray-400" />
                        {selectedStudent.studentMobile}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <User className="w-3 h-3 text-gray-400" />
                        {selectedStudent.studentClass} · {selectedStudent.batch}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-xl bg-gray-50 border border-gray-200 p-3">
                    <p className="text-[10px] font-bold uppercase text-gray-500">Total Fees</p>
                    <p className="font-mono text-base sm:text-lg font-bold text-gray-900 mt-0.5 tabular-nums">
                      ₹{(selectedStudent.feeAmount || 0).toLocaleString('en-IN')}
                    </p>
                  </div>
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
                    <p className="text-[10px] font-bold uppercase text-emerald-700">Paid Fees</p>
                    <p className="font-mono text-base sm:text-lg font-bold text-emerald-700 mt-0.5 tabular-nums">
                      ₹{(selectedStudent.paidAmount || 0).toLocaleString('en-IN')}
                    </p>
                  </div>
                  <div
                    className={`rounded-xl border p-3 ${
                      remainingBalance > 0
                        ? 'bg-red-50 border-red-200'
                        : 'bg-emerald-50 border-emerald-200'
                    }`}
                  >
                    <p
                      className={`text-[10px] font-bold uppercase ${
                        remainingBalance > 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      Remaining Fees
                    </p>
                    <p
                      className={`font-mono text-base sm:text-xl font-black mt-0.5 tabular-nums ${
                        remainingBalance > 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      ₹{remainingBalance.toLocaleString('en-IN')}
                    </p>
                  </div>
                </div>
              </div>

              {/* Instant Post-Payment Receipt Banner */}
              {lastReceipt && (
                <div className="rounded-2xl bg-emerald-50 border-2 border-emerald-300 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-emerald-950">
                        Payment Saved Successfully! ({lastReceipt.payment.receiptNumber})
                      </p>
                      <p className="text-xs text-emerald-800 mt-0.5">
                        Received ₹{lastReceipt.payment.amount.toLocaleString('en-IN')} via{' '}
                        {lastReceipt.payment.method}. Updated Total Paid: ₹
                        {lastReceipt.totalPaid.toLocaleString('en-IN')}.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void downloadPaymentReceiptPdf(
                        lastReceipt.payment,
                        settings,
                        lastReceipt.totalFee,
                        lastReceipt.totalPaid
                      )
                    }
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    Download Receipt PDF
                  </button>
                </div>
              )}

              {/* Add Payment Form */}
              <div className="app-card rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-gray-100">
                  <div className="flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-violet-600" />
                    <h3 className="font-display text-sm sm:text-base font-bold text-gray-900">
                      Add New Payment
                    </h3>
                  </div>
                  {remainingBalance > 0 && (
                    <button
                      type="button"
                      onClick={() => setAmountInput(String(remainingBalance))}
                      className="text-xs font-semibold text-violet-700 hover:text-violet-900 cursor-pointer"
                    >
                      Fill Full Balance (₹{remainingBalance.toLocaleString('en-IN')})
                    </button>
                  )}
                </div>

                {remainingBalance <= 0 ? (
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-center text-xs font-semibold text-emerald-800">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 mx-auto mb-1" />
                    Full course fees have been paid for this student (₹0 remaining).
                  </div>
                ) : (
                  <form onSubmit={handleSavePayment} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div>
                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                          Payment Amount (₹) *
                        </label>
                        <input
                          type="number"
                          required
                          min={1}
                          max={remainingBalance}
                          value={amountInput}
                          onChange={(e) => setAmountInput(e.target.value)}
                          placeholder={`Max ₹${remainingBalance}`}
                          className={`${inputCls} font-mono font-bold`}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                          Payment Date *
                        </label>
                        <input
                          type="date"
                          required
                          value={paymentDate}
                          onChange={(e) => setPaymentDate(e.target.value)}
                          className={`${inputCls} font-mono`}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                          Payment Mode *
                        </label>
                        <select
                          value={method}
                          onChange={(e) => setMethod(e.target.value as PaymentMethod)}
                          className={inputCls}
                        >
                          {PAYMENT_MODES.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                          Transaction ID / UTR (Optional)
                        </label>
                        <input
                          type="text"
                          maxLength={100}
                          value={referenceNo}
                          onChange={(e) => setReferenceNo(e.target.value)}
                          placeholder="e.g., UPI Ref / Bank Txn ID"
                          className={`${inputCls} font-mono`}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                          Remarks (Optional)
                        </label>
                        <input
                          type="text"
                          maxLength={300}
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder="e.g., 2nd installment received by Sonu Sir"
                          className={inputCls}
                        />
                      </div>
                    </div>

                    {errorMsg && (
                      <div className="rounded-xl bg-red-50 border border-red-200 p-3 flex items-start gap-2 text-xs text-red-700">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{errorMsg}</span>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-sm font-bold shadow-xs transition-colors cursor-pointer"
                    >
                      {submitting ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      {submitting ? 'Saving Payment...' : 'SAVE PAYMENT'}
                    </button>
                  </form>
                )}
              </div>

              {/* Payment History for Selected Student */}
              <div className="app-card rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-violet-600" />
                    <h3 className="font-display text-sm font-bold text-gray-900">
                      Payment History ({selectedStudentPayments.length})
                    </h3>
                  </div>
                </div>

                {selectedStudentPayments.length === 0 ? (
                  <p className="text-xs text-gray-500 py-4 text-center">
                    No previous payments recorded for {selectedStudent.studentName}.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-gray-200 text-gray-500">
                          <th className="pb-2 font-semibold">Receipt</th>
                          <th className="pb-2 font-semibold">Date</th>
                          <th className="pb-2 font-semibold">Mode</th>
                          <th className="pb-2 font-semibold text-right">Amount</th>
                          <th className="pb-2 font-semibold text-right">PDF</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {selectedStudentPayments.map((p) => (
                          <tr key={p.id}>
                            <td className="py-2.5 font-mono font-semibold text-violet-700">
                              {p.receiptNumber}
                            </td>
                            <td className="py-2.5 font-mono text-gray-600">
                              {p.paymentDate ||
                                (p.paidAt?.toDate
                                  ? p.paidAt.toDate().toLocaleDateString('en-IN')
                                  : '—')}
                            </td>
                            <td className="py-2.5 text-gray-700">
                              {p.method}
                              {p.referenceNo ? (
                                <span className="block text-[10px] font-mono text-gray-400">
                                  {p.referenceNo}
                                </span>
                              ) : null}
                            </td>
                            <td className="py-2.5 text-right font-mono font-bold text-emerald-700 tabular-nums">
                              ₹{p.amount.toLocaleString('en-IN')}
                            </td>
                            <td className="py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  void downloadPaymentReceiptPdf(
                                    p,
                                    settings,
                                    selectedStudent.feeAmount,
                                    p.updatedPaid ?? selectedStudent.paidAmount
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-50 hover:bg-violet-100 text-violet-700 font-semibold cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                                Receipt
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
