import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  GraduationCap,
  Image as ImageIcon,
  Instagram,
  Layers,
  Loader2,
  MessageCircle,
  Plus,
  Power,
  Search,
  Send,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  archiveOrDeleteBatch,
  deleteTeacher,
  duplicateBatch,
  saveBatch,
  saveTeacher,
  uploadBatchBanner,
} from '../lib/firestoreService';
import {
  AdmissionApplication,
  BatchItem,
  CourseItem,
  InstituteSettings,
  StudentRecord,
  TeacherRecord,
} from '../types';
import { ResolvedImage } from './ResolvedImage';

interface AdminBatchManagerProps {
  batches: BatchItem[];
  courses: CourseItem[];
  teachers: TeacherRecord[];
  students: StudentRecord[];
  applications: AdmissionApplication[];
  settings: InstituteSettings;
  initialSection?: 'batches' | 'teachers';
  onToast: (msg: string) => void;
}

const BATCH_CLASSES = ['Class 10', 'Class 11', 'Class 12'];
const DEFAULT_COURSE_TYPES = ['Foundation', 'NEET', 'JEE', 'Other'];
const TIMING_PRESETS = [
  '8 AM – 10 AM',
  '10 AM – 12 PM',
  '1 PM – 2 PM',
  '2 PM – 4 PM',
  '4 PM – 6 PM',
];

const WEEKDAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' },
];

const inputCls =
  'w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3.5 py-2.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none transition-colors';

export const AdminBatchManager: React.FC<AdminBatchManagerProps> = ({
  batches,
  courses,
  teachers,
  students,
  applications,
  settings,
  initialSection = 'batches',
  onToast,
}) => {
  const [section, setSection] = useState<'batches' | 'teachers'>(initialSection);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterClass, setFilterClass] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'inactive' | 'archived'>('all');

  // Batch Form State
  const [showBatchForm, setShowBatchForm] = useState(false);
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [className, setClassName] = useState('Class 12');
  const [courseName, setCourseName] = useState('NEET');
  const [timingPreset, setTimingPreset] = useState(TIMING_PRESETS[0]);
  const [customTiming, setCustomTiming] = useState('');
  const [feeOverride, setFeeOverride] = useState<string>('5500');
  const [teacherId, setTeacherId] = useState('');
  const [teacherName, setTeacherName] = useState(settings.teacherName || 'SONU SIR #BABA');
  const [teacherEmail, setTeacherEmail] = useState('');
  const [description, setDescription] = useState('');
  const [capacity, setCapacity] = useState('60');
  const [scheduledDays, setScheduledDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [whatsappUrl, setWhatsappUrl] = useState('');
  const [telegramUrl, setTelegramUrl] = useState('');
  const [instagramUrl, setInstagramUrl] = useState('');
  const [bannerUrl, setBannerUrl] = useState('');
  const [bannerMediaId, setBannerMediaId] = useState('');
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [bannerPreview, setBannerPreview] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [logoMediaId, setLogoMediaId] = useState('');
  const [active, setActive] = useState(true);
  const [order, setOrder] = useState('1');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  // Teacher Form State
  const [showTeacherForm, setShowTeacherForm] = useState(false);
  const [editingTeacherId, setEditingTeacherId] = useState<string | null>(null);
  const [tName, setTName] = useState('');
  const [tEmail, setTEmail] = useState('');
  const [tUid, setTUid] = useState('');
  const [tPhone, setTPhone] = useState('');
  const [tSpec, setTSpec] = useState('Chemistry');
  const [tAssignedBatchIds, setTAssignedBatchIds] = useState<string[]>([]);
  const [tCanCollectFees, setTCanCollectFees] = useState(false);
  const [tActive, setTActive] = useState(true);
  const [tBusy, setTBusy] = useState(false);
  const [tError, setTError] = useState('');

  const courseOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_COURSE_TYPES);
    courses.forEach((c) => {
      if (c.title) set.add(c.title);
    });
    batches.forEach((b) => {
      if (b.courseName) set.add(b.courseName);
    });
    return Array.from(set);
  }, [courses, batches]);

  const batchLinkedCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of batches) {
      const nName = b.name.trim().toLowerCase();
      const nTime = b.timing.trim().toLowerCase();
      const nId = b.id.toLowerCase();
      let count = 0;
      for (const s of students) {
        const sb = (s.batch || '').trim().toLowerCase();
        if (sb === nId || sb === nName || sb === nTime) count += 1;
      }
      map.set(b.id, count);
    }
    return map;
  }, [batches, students]);

  const filteredBatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return batches.filter((b) => {
      if (filterClass && b.className !== filterClass) return false;
      if (filterStatus === 'active' && (!b.active || b.archived)) return false;
      if (filterStatus === 'inactive' && (b.active || b.archived)) return false;
      if (filterStatus === 'archived' && !b.archived) return false;
      if (q) {
        const hay = `${b.name} ${b.timing} ${b.className || ''} ${b.courseName || ''} ${b.teacherName || ''} ${b.description || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [batches, searchQuery, filterClass, filterStatus]);

  const openCreateBatch = () => {
    setEditingBatchId(null);
    setName('');
    setClassName('Class 12');
    setCourseName('NEET');
    setTimingPreset(TIMING_PRESETS[0]);
    setCustomTiming('');
    setFeeOverride(String(settings.defaultFee || 5500));
    setTeacherId('');
    setTeacherName(settings.teacherName || 'SONU SIR #BABA');
    setTeacherEmail('');
    setDescription('');
    setCapacity('60');
    setScheduledDays([1, 2, 3, 4, 5, 6]);
    setWhatsappUrl('');
    setTelegramUrl('');
    setInstagramUrl('');
    setBannerUrl('');
    setBannerMediaId('');
    setBannerFile(null);
    setBannerPreview('');
    setLogoUrl('');
    setLogoMediaId('');
    setActive(true);
    setOrder(String(batches.length + 1));
    setFormError('');
    setShowBatchForm(true);
  };

  const openEditBatch = (b: BatchItem) => {
    setEditingBatchId(b.id);
    setName(b.name);
    setClassName(b.className || 'Class 12');
    setCourseName(b.courseName || 'NEET');
    if (TIMING_PRESETS.includes(b.timing)) {
      setTimingPreset(b.timing);
      setCustomTiming('');
    } else {
      setTimingPreset('CUSTOM');
      setCustomTiming(b.timing);
    }
    setFeeOverride(b.feeOverride ? String(b.feeOverride) : '');
    setTeacherId(b.teacherId || '');
    setTeacherName(b.teacherName || settings.teacherName || 'SONU SIR #BABA');
    setTeacherEmail(b.teacherEmail || '');
    setDescription(b.description || '');
    setCapacity(String(b.capacity || 60));
    setScheduledDays(b.scheduledDays && b.scheduledDays.length > 0 ? b.scheduledDays : [1, 2, 3, 4, 5, 6]);
    setWhatsappUrl(b.whatsappUrl || '');
    setTelegramUrl(b.telegramUrl || '');
    setInstagramUrl(b.instagramUrl || '');
    setBannerUrl(b.bannerUrl || '');
    setBannerMediaId(b.bannerMediaId || '');
    setBannerFile(null);
    setBannerPreview(b.bannerUrl || '');
    setLogoUrl(b.logoUrl || '');
    setLogoMediaId(b.logoMediaId || '');
    setActive(b.active && !b.archived);
    setOrder(String(b.order || 1));
    setFormError('');
    setShowBatchForm(true);
  };

  const handleTeacherDropdownChange = (selectedId: string) => {
    setTeacherId(selectedId);
    if (!selectedId) {
      setTeacherEmail('');
      return;
    }
    const found = teachers.find((t) => t.id === selectedId);
    if (found) {
      setTeacherName(found.name);
      setTeacherEmail(found.email);
    }
  };

  const toggleWeekday = (day: number) => {
    setScheduledDays((prev) =>
      prev.includes(day) ? (prev.length > 1 ? prev.filter((d) => d !== day) : prev) : [...prev, day].sort()
    );
  };

  const handleSaveBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;

    const finalTiming = timingPreset === 'CUSTOM' ? customTiming.trim() : timingPreset;
    if (name.trim().length < 2) {
      setFormError('Please enter a valid Batch Name.');
      return;
    }
    if (finalTiming.length < 2) {
      setFormError('Please select or enter a Batch Timing.');
      return;
    }

    setBusy(true);
    setFormError('');
    try {
      let nextBannerUrl = bannerUrl;
      let nextBannerMediaId = bannerMediaId;
      if (bannerFile) {
        const uploaded = await uploadBatchBanner(bannerFile, bannerFile.name);
        nextBannerUrl = uploaded.url;
        nextBannerMediaId = uploaded.mediaId;
      }

      const parsedFee = feeOverride.trim() ? Math.max(0, Number(feeOverride)) : null;

      await saveBatch({
        id: editingBatchId || undefined,
        name: name.trim(),
        timing: finalTiming,
        className,
        courseName,
        capacity: Math.max(1, Number(capacity) || 60),
        feeOverride: parsedFee && parsedFee > 0 ? parsedFee : null,
        teacherId: teacherId || '',
        teacherName: teacherName.trim() || settings.teacherName || 'SONU SIR #BABA',
        teacherEmail: teacherEmail.trim().toLowerCase(),
        description: description.trim(),
        bannerUrl: nextBannerUrl,
        bannerMediaId: nextBannerMediaId,
        logoUrl,
        logoMediaId,
        whatsappUrl: whatsappUrl.trim(),
        telegramUrl: telegramUrl.trim(),
        instagramUrl: instagramUrl.trim(),
        socialLinksActive: true,
        scheduledDays,
        archived: false,
        active,
        order: Number(order) || batches.length + 1,
      });

      setShowBatchForm(false);
      onToast(
        editingBatchId
          ? `Batch "${name.trim()}" updated successfully.`
          : `New batch "${name.trim()}" created and synced to Firestore.`
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save batch.');
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicateBatch = async (b: BatchItem) => {
    try {
      await duplicateBatch(b, batches.length + 1);
      onToast(`Duplicated batch "${b.name}". You can now edit its timing or fee.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to duplicate batch.');
    }
  };

  const handleToggleActive = async (b: BatchItem) => {
    try {
      await saveBatch({
        ...b,
        active: !b.active,
        archived: false,
      });
      onToast(`Batch "${b.name}" ${!b.active ? 'activated' : 'deactivated'}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update batch status.');
    }
  };

  const handleArchiveOrDelete = async (b: BatchItem) => {
    const linked = batchLinkedCounts.get(b.id) || 0;
    const promptMsg =
      linked > 0
        ? `"${b.name}" has ${linked} linked student record(s). It will be ARCHIVED & DEACTIVATED (never destructively deleted) so all historical student & fee records remain safe. Continue?`
        : `Delete batch "${b.name}" permanently? No students are currently enrolled in this batch.`;
    if (!window.confirm(promptMsg)) return;

    try {
      const res = await archiveOrDeleteBatch(b, students, applications);
      if (res.action === 'archived') {
        onToast(
          `Batch "${b.name}" archived (${res.linkedCount} historical record(s) preserved safely).`
        );
      } else {
        onToast(`Batch "${b.name}" deleted.`);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to archive/delete batch.');
    }
  };

  // Teacher CRUD handlers
  const openCreateTeacher = () => {
    setEditingTeacherId(null);
    setTName('');
    setTEmail('');
    setTUid('');
    setTPhone('');
    setTSpec('Chemistry');
    setTAssignedBatchIds([]);
    setTCanCollectFees(false);
    setTActive(true);
    setTError('');
    setShowTeacherForm(true);
  };

  const openEditTeacher = (t: TeacherRecord) => {
    setEditingTeacherId(t.id);
    setTName(t.name);
    setTEmail(t.email);
    setTUid(t.uid || '');
    setTPhone(t.phone || '');
    setTSpec(t.specialization || 'Chemistry');
    setTAssignedBatchIds(t.assignedBatchIds || []);
    setTCanCollectFees(Boolean(t.canCollectFees));
    setTActive(t.active);
    setTError('');
    setShowTeacherForm(true);
  };

  const toggleTeacherBatch = (bid: string) => {
    setTAssignedBatchIds((prev) =>
      prev.includes(bid) ? prev.filter((id) => id !== bid) : [...prev, bid]
    );
  };

  const handleSaveTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tBusy) return;
    if (tName.trim().length < 2 || !tEmail.includes('@')) {
      setTError('Please enter a valid Teacher Name and Email address.');
      return;
    }

    setTBusy(true);
    setTError('');
    try {
      await saveTeacher({
        id: editingTeacherId || (tUid.trim() ? tUid.trim() : undefined),
        uid: tUid.trim(),
        name: tName.trim(),
        email: tEmail.trim().toLowerCase(),
        phone: tPhone.trim(),
        specialization: tSpec.trim() || 'Chemistry',
        assignedBatchIds: tAssignedBatchIds,
        canCollectFees: tCanCollectFees,
        active: tActive,
      });
      setShowTeacherForm(false);
      onToast(
        editingTeacherId
          ? `Teacher "${tName.trim()}" updated.`
          : `Teacher "${tName.trim()}" added and assigned ${tAssignedBatchIds.length} batch(es).`
      );
    } catch (err) {
      setTError(err instanceof Error ? err.message : 'Failed to save teacher.');
    } finally {
      setTBusy(false);
    }
  };

  const handleDeleteTeacher = async (t: TeacherRecord) => {
    if (!window.confirm(`Remove teacher "${t.name}" (${t.email})?`)) return;
    try {
      await deleteTeacher(t.id);
      onToast(`Removed teacher "${t.name}".`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to remove teacher.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Section Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg sm:text-xl font-bold text-gray-900">
            Batch &amp; Teacher Management
          </h1>
          <p className="text-xs sm:text-sm text-gray-500">
            Create unlimited batches, set fees &amp; banners, assign teachers, and preserve historical student data.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex p-1 rounded-xl bg-gray-100">
            <button
              type="button"
              onClick={() => setSection('batches')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                section === 'batches'
                  ? 'bg-white text-violet-700 shadow-2xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Batches ({batches.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('teachers')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                section === 'teachers'
                  ? 'bg-white text-violet-700 shadow-2xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Teachers ({teachers.length})
            </button>
          </div>

          {section === 'batches' ? (
            <button
              type="button"
              onClick={openCreateBatch}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold shadow-xs whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add New Batch
            </button>
          ) : (
            <button
              type="button"
              onClick={openCreateTeacher}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold shadow-xs whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add Teacher
            </button>
          )}
        </div>
      </div>

      {/* ================================================================= */}
      {/* BATCH MANAGEMENT SECTION                                          */}
      {/* ================================================================= */}
      {section === 'batches' && (
        <div className="space-y-4">
          {/* Add / Edit Batch Form */}
          {showBatchForm && (
            <div className="app-card rounded-2xl p-5 sm:p-6 border-2 border-violet-200 bg-violet-50/20 space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-gray-200">
                <div>
                  <h2 className="font-display text-base font-bold text-gray-900">
                    {editingBatchId ? 'Edit Batch Details' : 'Add New Batch'}
                  </h2>
                  <p className="text-xs text-gray-500">
                    All fields sync immediately to Firestore and appear on the public website &amp; admission form.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBatchForm(false)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveBatch} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {/* 1. Batch Name */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      1. Batch Name *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g., Target NEET Morning Batch"
                      className={inputCls}
                    />
                  </div>

                  {/* 2. Select Class */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      2. Select Class *
                    </label>
                    <select
                      value={className}
                      onChange={(e) => setClassName(e.target.value)}
                      className={inputCls}
                    >
                      {BATCH_CLASSES.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* 3. Select Course */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      3. Select Course *
                    </label>
                    <select
                      value={courseName}
                      onChange={(e) => setCourseName(e.target.value)}
                      className={inputCls}
                    >
                      {courseOptions.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* 4. Batch Timing */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      4. Batch Timing *
                    </label>
                    <select
                      value={timingPreset}
                      onChange={(e) => setTimingPreset(e.target.value)}
                      className={inputCls}
                    >
                      {TIMING_PRESETS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                      <option value="CUSTOM">Custom Timing...</option>
                    </select>
                    {timingPreset === 'CUSTOM' && (
                      <input
                        type="text"
                        required
                        maxLength={80}
                        value={customTiming}
                        onChange={(e) => setCustomTiming(e.target.value)}
                        placeholder="e.g., 6:30 AM – 8:00 AM"
                        className={`${inputCls} mt-2`}
                      />
                    )}
                  </div>

                  {/* 5. Total Batch Fees */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      5. Total Batch Fees (₹) *
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={500000}
                      required
                      value={feeOverride}
                      onChange={(e) => setFeeOverride(e.target.value)}
                      placeholder="5500"
                      className={`${inputCls} font-mono`}
                    />
                    <p className="text-[10px] text-gray-500 mt-1">
                      Applies to new admissions only; existing admitted students keep their locked fee.
                    </p>
                  </div>

                  {/* 6. Teacher Name & Assignment */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      6. Teacher Name *
                    </label>
                    {teachers.length > 0 && (
                      <select
                        value={teacherId}
                        onChange={(e) => handleTeacherDropdownChange(e.target.value)}
                        className={`${inputCls} mb-1.5`}
                      >
                        <option value="">Custom / Default Teacher</option>
                        {teachers.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.email})
                          </option>
                        ))}
                      </select>
                    )}
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={teacherName}
                      onChange={(e) => setTeacherName(e.target.value)}
                      placeholder="SONU SIR #BABA"
                      className={inputCls}
                    />
                  </div>
                </div>

                {/* 7. Batch Description */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">
                    7. Batch Description
                  </label>
                  <textarea
                    rows={2}
                    maxLength={600}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Key highlights, syllabus coverage, weekly tests, DPP sheets..."
                    className={inputCls}
                  />
                </div>

                {/* 8. Batch Banner Image Upload */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      8. Batch Banner Image Upload
                    </label>
                    <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white hover:bg-violet-50 border border-dashed border-violet-300 text-xs font-semibold text-violet-700 cursor-pointer transition-colors">
                      <Upload className="w-4 h-4" />
                      {bannerFile ? bannerFile.name : bannerPreview ? 'Replace Banner Image' : 'Upload Batch Banner (16:9)'}
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const f = e.target.files?.[0] || null;
                          setBannerFile(f);
                          if (f) setBannerPreview(URL.createObjectURL(f));
                        }}
                        className="hidden"
                      />
                    </label>
                    {bannerPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setBannerFile(null);
                          setBannerPreview('');
                          setBannerUrl('');
                          setBannerMediaId('');
                        }}
                        className="mt-1.5 text-[11px] font-semibold text-red-600 hover:underline cursor-pointer"
                      >
                        Remove Banner Image
                      </button>
                    )}
                  </div>

                  {bannerPreview && (
                    <div className="rounded-xl overflow-hidden border border-gray-200 h-28 bg-gray-100">
                      <img
                        src={bannerPreview}
                        alt="Batch banner preview"
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}
                </div>

                {/* 9, 10, 11. Social Links */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      9. WhatsApp Group Link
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
                      10. Telegram Group Link
                    </label>
                    <input
                      type="url"
                      value={telegramUrl}
                      onChange={(e) => setTelegramUrl(e.target.value)}
                      placeholder="https://t.me/..."
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      11. Instagram Link
                    </label>
                    <input
                      type="url"
                      value={instagramUrl}
                      onChange={(e) => setInstagramUrl(e.target.value)}
                      placeholder="https://instagram.com/..."
                      className={inputCls}
                    />
                  </div>
                </div>

                {/* 12. Batch Status, Capacity, Scheduled Days */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      12. Batch Status
                    </label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setActive(true)}
                        className={`flex-1 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                          active
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                            : 'bg-white border-gray-200 text-gray-600'
                        }`}
                      >
                        Active
                      </button>
                      <button
                        type="button"
                        onClick={() => setActive(false)}
                        className={`flex-1 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                          !active
                            ? 'bg-amber-50 border-amber-300 text-amber-700'
                            : 'bg-white border-gray-200 text-gray-600'
                        }`}
                      >
                        Inactive
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Seat Capacity
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={2000}
                      value={capacity}
                      onChange={(e) => setCapacity(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Scheduled Class Days
                    </label>
                    <div className="flex flex-wrap gap-1">
                      {WEEKDAYS.map((w) => (
                        <button
                          key={w.day}
                          type="button"
                          onClick={() => toggleWeekday(w.day)}
                          className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                            scheduledDays.includes(w.day)
                              ? 'bg-violet-600 border-violet-600 text-white'
                              : 'bg-white border-gray-200 text-gray-600'
                          }`}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {formError && (
                  <p className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                    {formError}
                  </p>
                )}

                <div className="flex items-center justify-end gap-3 pt-2 border-t border-gray-200">
                  <button
                    type="button"
                    onClick={() => setShowBatchForm(false)}
                    className="px-4 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 text-xs font-semibold text-gray-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                    {editingBatchId ? 'Save Batch Changes' : 'Create Batch'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Filter Bar */}
          <div className="app-card rounded-2xl p-3.5 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search batches by name, timing, course, or teacher..."
                className="w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 pl-9 pr-3 py-2 text-xs sm:text-sm text-gray-900 placeholder-gray-400 focus:outline-none"
              />
            </div>
            <select
              value={filterClass}
              onChange={(e) => setFilterClass(e.target.value)}
              className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
            >
              <option value="">All Classes</option>
              {BATCH_CLASSES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as 'all' | 'active' | 'inactive' | 'archived')}
              className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active Only</option>
              <option value="inactive">Inactive Only</option>
              <option value="archived">Archived</option>
            </select>
          </div>

          {/* Batches Grid */}
          {filteredBatches.length === 0 ? (
            <div className="app-card rounded-2xl p-10 text-center">
              <Layers className="w-8 h-8 text-violet-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-gray-900">No batches match your filter</p>
              <p className="text-xs text-gray-500 mt-1">
                Click &ldquo;Add New Batch&rdquo; to create a batch for any class, course, or timing.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredBatches.map((b) => {
                const enrolledCount = batchLinkedCounts.get(b.id) || 0;
                return (
                  <div
                    key={b.id}
                    className={`app-card rounded-2xl overflow-hidden flex flex-col justify-between border ${
                      b.archived
                        ? 'border-gray-200 opacity-75'
                        : b.active
                        ? 'border-gray-200'
                        : 'border-amber-200 bg-amber-50/10'
                    }`}
                  >
                    <div>
                      {b.bannerUrl && (
                        <div className="h-32 bg-gray-100 relative overflow-hidden">
                          <ResolvedImage
                            url={b.bannerUrl}
                            mediaId={b.bannerMediaId}
                            alt={b.name}
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase tracking-wider shadow-xs ${
                                b.archived
                                  ? 'bg-gray-800 text-white'
                                  : b.active
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-amber-500 text-white'
                              }`}
                            >
                              {b.archived ? 'Archived' : b.active ? 'Active' : 'Inactive'}
                            </span>
                          </div>
                        </div>
                      )}

                      <div className="p-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-1">
                              {b.className && (
                                <span className="px-2 py-0.5 rounded-md bg-violet-50 border border-violet-100 text-[10px] font-bold text-violet-700">
                                  {b.className}
                                </span>
                              )}
                              {b.courseName && (
                                <span className="px-2 py-0.5 rounded-md bg-gray-100 text-[10px] font-semibold text-gray-700">
                                  {b.courseName}
                                </span>
                              )}
                              {!b.bannerUrl && (
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                    b.archived
                                      ? 'bg-gray-200 text-gray-700'
                                      : b.active
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                                  }`}
                                >
                                  {b.archived ? 'Archived' : b.active ? 'Active' : 'Inactive'}
                                </span>
                              )}
                            </div>
                            <h3 className="font-display text-sm sm:text-base font-bold text-gray-900 truncate">
                              {b.name}
                            </h3>
                          </div>

                          <div className="text-right shrink-0">
                            <p className="text-[10px] font-semibold text-gray-500 uppercase">Batch Fee</p>
                            <p className="font-mono text-sm font-bold text-violet-700 tabular-nums">
                              ₹{(b.feeOverride || settings.defaultFee || 5500).toLocaleString('en-IN')}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
                          <span className="inline-flex items-center gap-1 font-medium text-gray-900">
                            <Clock className="w-3.5 h-3.5 text-violet-600" />
                            {b.timing}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <GraduationCap className="w-3.5 h-3.5 text-gray-400" />
                            {b.teacherName || settings.teacherName}
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                            <Users className="w-3.5 h-3.5 text-gray-400" />
                            {enrolledCount}/{b.capacity || 60}
                          </span>
                        </div>

                        {b.description && (
                          <p className="text-xs text-gray-600 line-clamp-2 leading-relaxed">
                            {b.description}
                          </p>
                        )}

                        {(b.whatsappUrl || b.telegramUrl || b.instagramUrl) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {b.whatsappUrl && (
                              <a
                                href={b.whatsappUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-700"
                              >
                                <MessageCircle className="w-3 h-3" />
                                WhatsApp
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                            {b.telegramUrl && (
                              <a
                                href={b.telegramUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 border border-sky-200 text-[10px] font-semibold text-sky-700"
                              >
                                <Send className="w-3 h-3" />
                                Telegram
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                            {b.instagramUrl && (
                              <a
                                href={b.instagramUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-pink-50 border border-pink-200 text-[10px] font-semibold text-pink-700"
                              >
                                <Instagram className="w-3 h-3" />
                                Instagram
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Action Controls */}
                    <div className="px-4 py-2.5 bg-gray-50 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditBatch(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-gray-200 hover:bg-violet-50 hover:border-violet-200 hover:text-violet-700 font-semibold text-gray-700 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDuplicateBatch(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-gray-200 hover:bg-gray-100 font-semibold text-gray-700 cursor-pointer"
                          title="Duplicate Batch"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          Duplicate
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleActive(b)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                            b.active && !b.archived
                              ? 'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100'
                              : 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          {b.active && !b.archived ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleArchiveOrDelete(b)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg hover:bg-red-50 text-red-600 font-semibold cursor-pointer"
                          title={enrolledCount > 0 ? 'Archive Batch (Preserves Records)' : 'Delete Batch'}
                        >
                          {enrolledCount > 0 ? (
                            <Archive className="w-3.5 h-3.5" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TEACHER MANAGEMENT SECTION                                        */}
      {/* ================================================================= */}
      {section === 'teachers' && (
        <div className="space-y-4">
          {showTeacherForm && (
            <div className="app-card rounded-2xl p-5 sm:p-6 border-2 border-violet-200 bg-violet-50/20 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-gray-200">
                <div>
                  <h2 className="font-display text-base font-bold text-gray-900">
                    {editingTeacherId ? 'Edit Teacher & Assigned Batches' : 'Add Institute Teacher'}
                  </h2>
                  <p className="text-xs text-gray-500">
                    Assigned teachers can sign in with Google or Email to manage banners for their assigned batches only.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTeacherForm(false)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveTeacher} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Teacher Full Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={tName}
                      onChange={(e) => setTName(e.target.value)}
                      placeholder="e.g., SONU SIR #BABA"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Teacher Login Email *
                    </label>
                    <input
                      type="email"
                      required
                      value={tEmail}
                      onChange={(e) => setTEmail(e.target.value)}
                      placeholder="teacher@gmail.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Firebase Auth UID (Optional, recommended)
                    </label>
                    <input
                      type="text"
                      value={tUid}
                      onChange={(e) => setTUid(e.target.value)}
                      placeholder="Paste UID if known"
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Mobile Number
                    </label>
                    <input
                      type="tel"
                      value={tPhone}
                      onChange={(e) => setTPhone(e.target.value.replace(/[^0-9]/g, '').slice(0, 10))}
                      placeholder="10-digit mobile"
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Subject / Specialization
                    </label>
                    <input
                      type="text"
                      value={tSpec}
                      onChange={(e) => setTSpec(e.target.value)}
                      placeholder="Organic & Physical Chemistry"
                      className={inputCls}
                    />
                  </div>
                  <div className="flex items-center gap-4 pt-5">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-gray-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tActive}
                        onChange={(e) => setTActive(e.target.checked)}
                        className="rounded border-gray-300 text-violet-600 focus:ring-violet-500"
                      />
                      Active Account
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-gray-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tCanCollectFees}
                        onChange={(e) => setTCanCollectFees(e.target.checked)}
                        className="rounded border-gray-300 text-violet-600 focus:ring-violet-500"
                      />
                      Allow Fee View
                    </label>
                  </div>
                </div>

                {/* Assign Batches */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-2">
                    Assign Batches ({tAssignedBatchIds.length} selected)
                  </label>
                  {batches.filter((b) => !b.archived).length === 0 ? (
                    <p className="text-xs text-gray-500">Create batches first to assign them here.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {batches
                        .filter((b) => !b.archived)
                        .map((b) => {
                          const checked = tAssignedBatchIds.includes(b.id);
                          return (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => toggleTeacherBatch(b.id)}
                              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left text-xs transition-colors cursor-pointer ${
                                checked
                                  ? 'bg-violet-50 border-violet-300 text-violet-900 font-semibold'
                                  : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                              }`}
                            >
                              <span className="truncate">
                                {b.className ? `[${b.className}] ` : ''}
                                {b.name} ({b.timing})
                              </span>
                              {checked && <CheckCircle2 className="w-4 h-4 text-violet-600 shrink-0" />}
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>

                {tError && (
                  <p className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                    {tError}
                  </p>
                )}

                <div className="flex items-center justify-end gap-3 pt-2 border-t border-gray-200">
                  <button
                    type="button"
                    onClick={() => setShowTeacherForm(false)}
                    className="px-4 py-2 rounded-xl bg-white border border-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={tBusy}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    {tBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    {editingTeacherId ? 'Update Teacher' : 'Save Teacher'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {teachers.length === 0 ? (
            <div className="app-card rounded-2xl p-10 text-center">
              <UserCheck className="w-8 h-8 text-violet-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-gray-900">No Teachers Added Yet</p>
              <p className="text-xs text-gray-500 mt-1 max-w-md mx-auto">
                Add teachers and assign them specific batches so they can log into their My Batches panel and submit batch banners for your approval.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {teachers.map((t) => {
                const assignedNames = batches
                  .filter((b) => t.assignedBatchIds.includes(b.id))
                  .map((b) => `${b.name} (${b.timing})`);
                return (
                  <div key={t.id} className="app-card rounded-2xl p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-display text-sm font-bold text-gray-900">{t.name}</h3>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              t.active
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-gray-100 text-gray-600'
                            }`}
                          >
                            {t.active ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <p className="text-xs font-mono text-gray-600 mt-0.5">{t.email}</p>
                        {t.specialization && (
                          <p className="text-xs text-violet-700 mt-0.5">{t.specialization}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditTeacher(t)}
                          className="px-2.5 py-1.5 rounded-lg bg-white border border-gray-200 hover:bg-violet-50 text-xs font-semibold text-gray-700 cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTeacher(t)}
                          className="p-1.5 rounded-lg hover:bg-red-50 text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-gray-100">
                      <p className="text-[11px] font-semibold text-gray-500 mb-1.5">
                        Assigned Batches ({assignedNames.length})
                      </p>
                      {assignedNames.length === 0 ? (
                        <p className="text-xs text-gray-400">No batches assigned yet.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {assignedNames.map((label) => (
                            <span
                              key={label}
                              className="px-2 py-0.5 rounded-md bg-violet-50 border border-violet-100 text-[11px] font-medium text-violet-800"
                            >
                              {label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
