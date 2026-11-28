import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  Filter,
  ImageIcon,
  Loader2,
  MessageCircle,
  Plus,
  Power,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { CLASS_OPTIONS } from '../config/defaults';
import {
  deleteTeacherBanner,
  saveTeacherBanner,
  setTeacherBannerStatus,
  toggleTeacherBannerActive,
} from '../lib/firestoreService';
import { BatchItem, TeacherBannerItem, TeacherRecord } from '../types';
import { ResolvedImage } from './ResolvedImage';

interface TeacherBannersPanelProps {
  mode: 'admin' | 'teacher';
  teacherEmail: string;
  teacherName: string;
  assignedBatchIds?: string[];
  batches: BatchItem[];
  teachers?: TeacherRecord[];
  teacherBanners: TeacherBannerItem[];
  onToast?: (msg: string) => void;
}

const inputCls =
  'w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3.5 py-2.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none transition-colors';

export const TeacherBannersPanel: React.FC<TeacherBannersPanelProps> = ({
  mode,
  teacherEmail,
  teacherName,
  assignedBatchIds,
  batches,
  teachers = [],
  teacherBanners,
  onToast,
}) => {
  const isAdminMode = mode === 'admin';

  // Teacher sees ONLY their assigned active batches; Admin sees all non-archived batches
  const availableBatches = useMemo(() => {
    const activeNonArchived = batches.filter((b) => !b.archived);
    if (isAdminMode) return activeNonArchived;
    if (assignedBatchIds && assignedBatchIds.length > 0) {
      return activeNonArchived.filter(
        (b) =>
          assignedBatchIds.includes(b.id) ||
          (b.teacherEmail && b.teacherEmail.toLowerCase() === teacherEmail.toLowerCase())
      );
    }
    return activeNonArchived.filter(
      (b) => b.teacherEmail && b.teacherEmail.toLowerCase() === teacherEmail.toLowerCase()
    );
  }, [batches, isAdminMode, assignedBatchIds, teacherEmail]);

  // Admin filters
  const [filterTeacher, setFilterTeacher] = useState('');
  const [filterClass, setFilterClass] = useState('');
  const [filterBatchId, setFilterBatchId] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');

  // Create / Edit Form
  const [showForm, setShowForm] = useState(false);
  const [editingBanner, setEditingBanner] = useState<TeacherBannerItem | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [className, setClassName] = useState('Class 12');
  const [selectedBatchId, setSelectedBatchId] = useState(availableBatches[0]?.id || '');
  const [whatsappUrl, setWhatsappUrl] = useState('');
  const [telegramUrl, setTelegramUrl] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Live Preview Modal
  const [previewModalBanner, setPreviewModalBanner] = useState<TeacherBannerItem | null>(null);

  const visibleBanners = useMemo(() => {
    return teacherBanners.filter((b) => {
      if (!isAdminMode && b.teacherEmail.toLowerCase() !== teacherEmail.toLowerCase()) {
        return false;
      }
      if (isAdminMode) {
        if (filterTeacher && b.teacherEmail.toLowerCase() !== filterTeacher.toLowerCase()) {
          return false;
        }
        if (filterClass && b.className !== filterClass) return false;
        if (filterBatchId && b.batchId !== filterBatchId) return false;
        if (filterStatus !== 'all' && b.status !== filterStatus) return false;
      }
      return true;
    });
  }, [
    teacherBanners,
    isAdminMode,
    teacherEmail,
    filterTeacher,
    filterClass,
    filterBatchId,
    filterStatus,
  ]);

  const uniqueTeacherEmails = useMemo(() => {
    const set = new Set<string>();
    teachers.forEach((t) => set.add(t.email.toLowerCase()));
    teacherBanners.forEach((b) => set.add(b.teacherEmail.toLowerCase()));
    return Array.from(set);
  }, [teachers, teacherBanners]);

  const pendingCount = useMemo(
    () => teacherBanners.filter((b) => b.status === 'pending').length,
    [teacherBanners]
  );

  const handleOpenCreate = () => {
    const defaultBatch = availableBatches[0];
    setEditingBanner(null);
    setTitle('');
    setDescription('');
    setClassName(defaultBatch?.className || 'Class 12');
    setSelectedBatchId(defaultBatch?.id || '');
    setWhatsappUrl(defaultBatch?.whatsappUrl || '');
    setTelegramUrl(defaultBatch?.telegramUrl || '');
    setImageFile(null);
    setPreviewUrl('');
    setErrorMsg('');
    setShowForm(true);
  };

  const handleOpenEdit = (b: TeacherBannerItem) => {
    setEditingBanner(b);
    setTitle(b.title || '');
    setDescription(b.description || '');
    setClassName(b.className || 'Class 12');
    setSelectedBatchId(b.batchId || availableBatches[0]?.id || '');
    setWhatsappUrl(b.whatsappUrl || '');
    setTelegramUrl(b.telegramUrl || '');
    setImageFile(null);
    setPreviewUrl(b.imageUrl || '');
    setErrorMsg('');
    setShowForm(true);
  };

  const handleBatchSelectionChange = (bid: string) => {
    setSelectedBatchId(bid);
    const matched = availableBatches.find((b) => b.id === bid);
    if (matched) {
      if (matched.className) setClassName(matched.className);
      if (!whatsappUrl && matched.whatsappUrl) setWhatsappUrl(matched.whatsappUrl);
      if (!telegramUrl && matched.telegramUrl) setTelegramUrl(matched.telegramUrl);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setErrorMsg('Please enter a banner title.');
      return;
    }
    if (!selectedBatchId) {
      setErrorMsg('Please select an assigned batch for this banner.');
      return;
    }

    const matchedBatch = availableBatches.find((bt) => bt.id === selectedBatchId);
    if (!matchedBatch) {
      setErrorMsg('Selected batch is not assigned to your account.');
      return;
    }

    setBusy(true);
    setErrorMsg('');
    try {
      await saveTeacherBanner(
        {
          id: editingBanner?.id,
          teacherEmail: editingBanner?.teacherEmail || teacherEmail,
          title,
          description,
          className: matchedBatch.className || className,
          batchId: matchedBatch.id,
          batchName: matchedBatch.name,
          batchTiming: matchedBatch.timing,
          whatsappUrl,
          telegramUrl,
          active: true,
          status: isAdminMode ? editingBanner?.status || 'approved' : 'pending',
        },
        imageFile,
        { isAdminEdit: isAdminMode }
      );
      setShowForm(false);
      onToast?.(
        isAdminMode
          ? `Batch banner "${title.trim()}" saved.`
          : `Batch banner "${title.trim()}" submitted for Admin approval.`
      );
    } catch (err) {
      console.error('Teacher banner save error:', err);
      setErrorMsg(err instanceof Error ? err.message : 'Banner upload failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveReject = async (b: TeacherBannerItem, nextStatus: 'approved' | 'rejected') => {
    try {
      await setTeacherBannerStatus(b.id, nextStatus);
      onToast?.(
        nextStatus === 'approved'
          ? `Approved banner "${b.title}" — now live above ${b.batchName}.`
          : `Rejected banner "${b.title}".`
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not update banner status.');
    }
  };

  const handleToggleActive = async (b: TeacherBannerItem) => {
    try {
      await toggleTeacherBannerActive(b.id, !b.active);
      onToast?.(`Banner "${b.title}" ${!b.active ? 'activated' : 'deactivated'}.`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not toggle banner visibility.');
    }
  };

  const handleDelete = async (b: TeacherBannerItem) => {
    if (!window.confirm(`Delete batch banner "${b.title}"?`)) return;
    try {
      await deleteTeacherBanner(b.id);
      onToast?.(`Deleted banner "${b.title}".`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to delete banner.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-display text-lg sm:text-xl font-bold text-gray-950">
              {isAdminMode ? 'Teacher Batch Banners & Approvals' : `My Batches (${teacherName})`}
            </h1>
            {isAdminMode && pendingCount > 0 && (
              <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs font-bold">
                {pendingCount} Pending
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-gray-600 mt-0.5">
            {isAdminMode
              ? 'Review, approve, reject, or manage promotional banners submitted by teachers. Approved banners render strictly above their exact assigned batch.'
              : 'Manage banners for your assigned batches. Submitted banners require Admin approval before appearing on the public website.'}
          </p>
        </div>

        <button
          type="button"
          disabled={availableBatches.length === 0}
          onClick={handleOpenCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors shadow-xs whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          {isAdminMode ? 'Add Batch Banner' : 'Upload Batch Banner'}
        </button>
      </div>

      {/* Teacher Mode: Assigned Batches Overview */}
      {!isAdminMode && (
        <div className="app-card rounded-2xl p-4 space-y-2.5">
          <p className="text-xs font-bold text-violet-700 uppercase tracking-wider">
            Your Assigned Batches ({availableBatches.length})
          </p>
          {availableBatches.length === 0 ? (
            <p className="text-xs text-gray-500">
              No batches are currently assigned to your account ({teacherEmail}). Contact Admin to assign batches.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {availableBatches.map((b) => (
                <div
                  key={b.id}
                  className="px-3 py-2 rounded-xl bg-violet-50 border border-violet-200 text-xs"
                >
                  <span className="font-bold text-violet-900">{b.name}</span>
                  <span className="text-violet-700 ml-1.5">
                    ({b.className || 'All'} · {b.timing})
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Admin Filter Bar */}
      {isAdminMode && (
        <div className="app-card rounded-2xl p-3.5 flex flex-wrap items-center gap-2.5">
          <Filter className="w-4 h-4 text-violet-600 shrink-0" />
          <select
            value={filterStatus}
            onChange={(e) =>
              setFilterStatus(e.target.value as 'all' | 'pending' | 'approved' | 'rejected')
            }
            className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700"
          >
            <option value="all">All Statuses</option>
            <option value="pending">Pending Approval</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>

          <select
            value={filterTeacher}
            onChange={(e) => setFilterTeacher(e.target.value)}
            className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700"
          >
            <option value="">All Teachers</option>
            {uniqueTeacherEmails.map((em) => (
              <option key={em} value={em}>
                {em}
              </option>
            ))}
          </select>

          <select
            value={filterClass}
            onChange={(e) => setFilterClass(e.target.value)}
            className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700"
          >
            <option value="">All Classes</option>
            {CLASS_OPTIONS.map((cls) => (
              <option key={cls} value={cls}>
                {cls}
              </option>
            ))}
          </select>

          <select
            value={filterBatchId}
            onChange={(e) => setFilterBatchId(e.target.value)}
            className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700"
          >
            <option value="">All Batches</option>
            {availableBatches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.timing})
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Banner Create / Edit Form */}
      {showForm && (
        <div className="app-card rounded-2xl p-5 sm:p-6 border-2 border-violet-200 bg-violet-50/20 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-gray-200">
            <h3 className="font-display text-base font-bold text-gray-900">
              {editingBanner ? 'Edit Batch Banner' : 'Create New Batch Banner'}
            </h3>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="text-xs text-gray-500 hover:text-gray-900 font-medium cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Target Assigned Batch *
                </label>
                <select
                  required
                  value={selectedBatchId}
                  onChange={(e) => handleBatchSelectionChange(e.target.value)}
                  className={inputCls}
                >
                  {availableBatches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.className ? `[${b.className}] ` : ''}
                      {b.name} — {b.timing}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Banner Title *
                </label>
                <input
                  type="text"
                  required
                  maxLength={140}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Target NEET 2026 New Batch Admissions Open"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  WhatsApp Group Join Link (Optional)
                </label>
                <input
                  type="url"
                  value={whatsappUrl}
                  onChange={(e) => setWhatsappUrl(e.target.value)}
                  placeholder="https://chat.whatsapp.com/..."
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Telegram Group Join Link (Optional)
                </label>
                <input
                  type="url"
                  value={telegramUrl}
                  onChange={(e) => setTelegramUrl(e.target.value)}
                  placeholder="https://t.me/..."
                  className={inputCls}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Banner Image (Recommended 16:9)
              </label>
              <label className="flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-white hover:bg-violet-50 border border-dashed border-violet-300 text-xs font-semibold text-violet-700 cursor-pointer transition-colors">
                <Upload className="w-4 h-4" />
                {imageFile ? imageFile.name : previewUrl ? 'Replace Banner Image' : 'Choose Banner Image'}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setImageFile(f);
                    if (f) setPreviewUrl(URL.createObjectURL(f));
                  }}
                  className="hidden"
                />
              </label>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Short Description / Highlights
              </label>
              <textarea
                rows={2}
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Mention syllabus schedule, weekly tests, or DPP sheets..."
                className={inputCls}
              />
            </div>

            {previewUrl && (
              <div className="rounded-xl overflow-hidden border border-gray-200 h-36 bg-gray-900">
                <img src={previewUrl} alt="Banner Preview" className="w-full h-full object-cover" />
              </div>
            )}

            {errorMsg && <p className="text-xs font-semibold text-red-600">{errorMsg}</p>}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 text-xs font-semibold text-gray-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                {isAdminMode
                  ? editingBanner
                    ? 'Save Banner'
                    : 'Publish Approved Banner'
                  : editingBanner
                  ? 'Update & Resubmit for Approval'
                  : 'Submit for Admin Approval'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Banners List */}
      {visibleBanners.length === 0 ? (
        <div className="app-card rounded-2xl p-10 text-center">
          <ImageIcon className="w-8 h-8 text-violet-300 mx-auto mb-2" />
          <p className="text-sm font-semibold text-gray-900">No Batch Banners Found</p>
          <p className="text-xs text-gray-500 mt-1">
            {isAdminMode
              ? 'Teacher-submitted batch banners will appear here for approval.'
              : 'Upload your first banner for an assigned batch and submit it for Admin approval.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {visibleBanners.map((b) => (
            <div
              key={b.id}
              className="app-card rounded-2xl overflow-hidden flex flex-col justify-between border border-gray-200"
            >
              <div>
                {b.imageUrl && (
                  <div className="h-36 bg-gray-100 overflow-hidden relative">
                    <ResolvedImage
                      url={b.imageUrl}
                      mediaId={b.mediaId}
                      alt={b.title}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                      <span className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider shadow-xs bg-white/95">
                        {b.status === 'approved' ? (
                          <span className="text-emerald-700">Approved</span>
                        ) : b.status === 'rejected' ? (
                          <span className="text-red-600">Rejected</span>
                        ) : (
                          <span className="text-amber-600">Pending Review</span>
                        )}
                      </span>
                      {!b.active && (
                        <span className="px-2 py-1 rounded-lg text-[10px] font-bold uppercase bg-gray-900/80 text-white">
                          Hidden
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-md bg-violet-50 border border-violet-100 text-[10px] font-bold text-violet-700">
                      {b.className}
                    </span>
                    <span className="text-xs font-semibold text-gray-800">{b.batchName}</span>
                    {b.batchTiming && (
                      <span className="text-[11px] text-gray-500 inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {b.batchTiming}
                      </span>
                    )}
                    {!b.imageUrl && (
                      <span
                        className={`ml-auto px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          b.status === 'approved'
                            ? 'bg-emerald-50 text-emerald-700'
                            : b.status === 'rejected'
                            ? 'bg-red-50 text-red-600'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {b.status}
                      </span>
                    )}
                  </div>

                  <h3 className="font-display text-sm font-bold text-gray-900">{b.title}</h3>
                  {b.description && (
                    <p className="text-xs text-gray-600 line-clamp-2">{b.description}</p>
                  )}
                  <p className="text-[11px] font-mono text-gray-400">By: {b.teacherEmail}</p>
                </div>
              </div>

              <div className="px-4 py-3 bg-gray-50 border-t border-gray-100 space-y-2">
                {isAdminMode && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {b.status !== 'approved' && (
                      <button
                        type="button"
                        onClick={() => void handleApproveReject(b, 'approved')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve
                      </button>
                    )}
                    {b.status !== 'rejected' && (
                      <button
                        type="button"
                        onClick={() => void handleApproveReject(b, 'rejected')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-semibold cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleActive(b)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-gray-200 hover:bg-gray-100 text-gray-700 text-xs font-semibold cursor-pointer"
                    >
                      <Power className="w-3 h-3" />
                      {b.active ? 'Hide' : 'Show'}
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5">
                    {b.whatsappUrl && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                        <MessageCircle className="w-3 h-3" />
                        WhatsApp
                      </span>
                    )}
                    {b.telegramUrl && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-sky-700 bg-sky-50 px-2 py-0.5 rounded-md border border-sky-200">
                        <Send className="w-3 h-3" />
                        Telegram
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPreviewModalBanner(b)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-gray-200 hover:bg-violet-50 text-violet-700 font-semibold cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(b)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-gray-200 hover:bg-gray-100 font-semibold text-gray-700 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(b)}
                      className="p-1.5 rounded-lg hover:bg-red-50 text-red-600 cursor-pointer"
                      title="Delete Banner"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Public Preview Modal */}
      {previewModalBanner && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewModalBanner(null)}
        >
          <div
            className="max-w-lg w-full bg-white rounded-2xl border border-gray-200 shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-violet-700">
                <ShieldCheck className="w-4 h-4" />
                Homepage Batch Preview ({previewModalBanner.batchName})
              </div>
              <button
                type="button"
                onClick={() => setPreviewModalBanner(null)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4">
              <div className="rounded-xl overflow-hidden border border-violet-200 bg-violet-50/50 p-3.5 space-y-2.5">
                {previewModalBanner.imageUrl && (
                  <div className="h-40 rounded-lg overflow-hidden bg-gray-100">
                    <ResolvedImage
                      url={previewModalBanner.imageUrl}
                      mediaId={previewModalBanner.mediaId}
                      alt={previewModalBanner.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                )}
                <div>
                  <p className="text-sm font-bold text-violet-950">{previewModalBanner.title}</p>
                  {previewModalBanner.description && (
                    <p className="text-xs text-gray-600 mt-1">{previewModalBanner.description}</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {previewModalBanner.whatsappUrl && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold">
                      <MessageCircle className="w-3.5 h-3.5" />
                      Join Batch WhatsApp
                    </span>
                  )}
                  {previewModalBanner.telegramUrl && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold">
                      <Send className="w-3.5 h-3.5" />
                      Join Batch Telegram
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
