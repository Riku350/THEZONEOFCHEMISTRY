import React, { useEffect, useMemo, useRef, useState } from 'react';
import { signOut, User } from 'firebase/auth';
import {
  Activity,
  AlertCircle,
  Atom,
  Ban,
  Bell,
  CalendarCheck,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  Database,
  Download,
  Edit3,
  Eye,
  GraduationCap,
  HardDrive,
  Home,
  IdCard,
  Image as ImageIcon,
  IndianRupee,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  Link2,
  Loader2,
  LogOut,
  MoreHorizontal,
  QrCode,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserSearch,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { CLASS_OPTIONS, DEFAULT_SETTINGS, STREAM_OPTIONS } from '../config/defaults';
import { getClientIstNow } from '../lib/attendanceUtils';
import { auth } from '../lib/firebase';
import {
  approveApplicationAndCreateStudent,
  cleanPhone,
  deleteApplicationRecord,
  initializeDefaultCatalogInFirestore,
  markApplicationUnderReview,
  regenerateStudentSecurityCode,
  rejectApplication,
  saveInstituteSettings,
  subscribeAdminCollections,
  subscribeTeacherCollections,
  syncApprovedStudentsPublicAttendance,
  syncMissingTrackingRecords,
  toggleStudentStatus,
  updateApplicationDetails,
  updateStudentProfile,
} from '../lib/firestoreService';
import { exportStudentsCsv } from '../lib/idCardRenderer';
import {
  AdminTab,
  AdminUserRecord,
  AdmissionApplication,
  AttendanceAuditLog,
  AttendanceHoliday,
  AttendanceRecord,
  BannerItem,
  BatchItem,
  CourseItem,
  FeeAuditLog,
  FeeRule,
  GalleryItem,
  InstituteSettings,
  NoticeItem,
  PaymentRecord,
  PublicView,
  ScanHistoryEntry,
  StudentClass,
  StudentRecord,
  StudentStream,
  TeacherBannerItem,
  TeacherRecord,
  UserAccessRole,
} from '../types';
import { AdminAttendancePanel } from './AdminAttendancePanel';
import { AdminBatchManager } from './AdminBatchManager';
import {
  AdminBannersPanel,
  AdminGalleryPanel,
  AdminNoticesAndCatalogPanel,
  AdminSettingsPanel,
} from './AdminCmsManager';
import { AdminFeeManager } from './AdminFeeManager';
import { AdminPaymentCollection } from './AdminPaymentCollection';
import { AdminPendingFeesPanel } from './AdminPendingFeesPanel';
import { AdminQrScanner } from './AdminQrScanner';
import { AdminSocialLinksPanel } from './AdminSocialLinksPanel';
import { AdminStorageMonitor } from './AdminStorageMonitor';
import { AdminSystemHealthPanel } from './AdminSystemHealthPanel';
import {
  AdminStudentSearchPanel,
  CompleteStudentRecordModal,
} from './AdminStudentSearchPanel';
import { BrandLogo } from './BrandLogo';
import { DigitalIdCardModal } from './DigitalIdCardModal';
import { ResolvedImage } from './ResolvedImage';
import { TeacherBannersPanel } from './TeacherBannersPanel';

interface AdminDashboardProps {
  user: User;
  userRole?: UserAccessRole;
  teacherProfile?: TeacherRecord;
  onNavigatePublic: (view: PublicView) => void;
  onPublicDataChanged: () => void;
}

const inputCls =
  'w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 px-3 py-2 text-xs sm:text-sm text-gray-900 placeholder-gray-400 focus:outline-none transition-colors';

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  user,
  userRole = 'admin',
  teacherProfile,
  onNavigatePublic,
  onPublicDataChanged,
}) => {
  const isTeacherOnly = userRole === 'teacher';
  const [activeTab, setActiveTab] = useState<AdminTab>(isTeacherOnly ? 'teacherBanners' : 'overview');
  const [settingsSubTab, setSettingsSubTab] = useState<'general' | 'branding' | 'idcard'>('general');
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);

  // Live Firestore collections
  const [applications, setApplications] = useState<AdmissionApplication[]>([]);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [scanHistory, setScanHistory] = useState<ScanHistoryEntry[]>([]);
  const [banners, setBanners] = useState<BannerItem[]>([]);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [batches, setBatches] = useState<BatchItem[]>([]);
  const [feeRules, setFeeRules] = useState<FeeRule[]>([]);
  const [admins, setAdmins] = useState<AdminUserRecord[]>([]);
  const [settings, setSettings] = useState<InstituteSettings>(DEFAULT_SETTINGS);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [attendanceAuditLogs, setAttendanceAuditLogs] = useState<AttendanceAuditLog[]>([]);
  const [attendanceHolidays, setAttendanceHolidays] = useState<AttendanceHoliday[]>([]);
  const [teacherBanners, setTeacherBanners] = useState<TeacherBannerItem[]>([]);
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);
  const [feeAuditLogs, setFeeAuditLogs] = useState<FeeAuditLog[]>([]);
  const [syncError, setSyncError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState('');

  // Overview filters (Class, Batch, Date)
  const [overviewFilterClass, setOverviewFilterClass] = useState('');
  const [overviewFilterBatch, setOverviewFilterBatch] = useState('');
  const [overviewFilterDate, setOverviewFilterDate] = useState(getClientIstNow().date);

  // Header Global Search state
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);

  // Complete Student Record Modal & Payment Collection Quick-Jump
  const [inspectedStudent, setInspectedStudent] = useState<StudentRecord | null>(null);
  const [paymentTargetStudentId, setPaymentTargetStudentId] = useState<string | null>(null);

  // Applications search & filters
  const [appSearch, setAppSearch] = useState('');
  const [appFilterClass, setAppFilterClass] = useState('');
  const [appFilterCourse, setAppFilterCourse] = useState('');
  const [appFilterBatch, setAppFilterBatch] = useState('');
  const [appFilterStatus, setAppFilterStatus] = useState('');

  // Selected Application profile modal & edit/reject/delete state
  const [selectedApp, setSelectedApp] = useState<AdmissionApplication | null>(null);
  const [editingApp, setEditingApp] = useState(false);
  const [editAppForm, setEditAppForm] = useState<Partial<AdmissionApplication>>({});
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [confirmDeleteAppId, setConfirmDeleteAppId] = useState<string | null>(null);

  // Students search & modals
  const [studentSearch, setStudentSearch] = useState('');
  const [studentFilterClass, setStudentFilterClass] = useState('');
  const [studentFilterBatch, setStudentFilterBatch] = useState('');
  const [idCardStudent, setIdCardStudent] = useState<StudentRecord | null>(null);
  const [editingStudent, setEditingStudent] = useState<StudentRecord | null>(null);
  const [editStudentForm, setEditStudentForm] = useState<Partial<StudentRecord>>({});

  const showToast = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 4500);
  };

  const [collectionsLoaded, setCollectionsLoaded] = useState({
    applications: false,
    students: false,
    attendance: false,
    batches: false,
  });

  useEffect(() => {
    if (isTeacherOnly) {
      const unsub = subscribeTeacherCollections(user.email || '', {
        onBatches: (list) => {
          setBatches(list);
          setCollectionsLoaded((prev) => (prev.batches ? prev : { ...prev, batches: true }));
        },
        onStudents: (list) => {
          setStudents(list);
          setCollectionsLoaded((prev) => (prev.students ? prev : { ...prev, students: true }));
          setIdCardStudent((prev) =>
            prev ? list.find((s) => s.studentId === prev.studentId) || prev : null
          );
        },
        onAttendance: (list) => {
          setAttendance(list);
          setCollectionsLoaded((prev) => (prev.attendance ? prev : { ...prev, attendance: true }));
        },
        onAttendanceHolidays: setAttendanceHolidays,
        onTeacherBanners: setTeacherBanners,
        onSettings: setSettings,
        onError: (err) => setSyncError(err.message),
      });
      return () => {
        unsub();
        onPublicDataChanged();
      };
    }

    const unsub = subscribeAdminCollections({
      onApplications: (list) => {
        setApplications(list);
        setCollectionsLoaded((prev) => (prev.applications ? prev : { ...prev, applications: true }));
      },
      onStudents: (list) => {
        setStudents(list);
        setCollectionsLoaded((prev) => (prev.students ? prev : { ...prev, students: true }));
        setIdCardStudent((prev) =>
          prev ? list.find((s) => s.studentId === prev.studentId) || prev : null
        );
        setInspectedStudent((prev) =>
          prev ? list.find((s) => s.studentId === prev.studentId) || prev : null
        );
      },
      onPayments: setPayments,
      onScanHistory: setScanHistory,
      onBanners: setBanners,
      onGallery: setGallery,
      onNotices: setNotices,
      onCourses: setCourses,
      onBatches: (list) => {
        setBatches(list);
        setCollectionsLoaded((prev) => (prev.batches ? prev : { ...prev, batches: true }));
      },
      onFees: setFeeRules,
      onAdmins: setAdmins,
      onSettings: setSettings,
      onAttendance: (list) => {
        setAttendance(list);
        setCollectionsLoaded((prev) => (prev.attendance ? prev : { ...prev, attendance: true }));
      },
      onAttendanceAuditLogs: setAttendanceAuditLogs,
      onAttendanceHolidays: setAttendanceHolidays,
      onTeacherBanners: setTeacherBanners,
      onTeachers: setTeachers,
      onFeeAuditLogs: setFeeAuditLogs,
      onError: (err) => setSyncError(err.message),
    });

    return () => {
      unsub();
      onPublicDataChanged();
    };
  }, [isTeacherOnly, user.email, onPublicDataChanged]);

  const trackingBackfilledRef = useRef(false);

  // Wait until BOTH applications AND students initial snapshots have arrived before backfilling tracking indexes
  useEffect(() => {
    if (isTeacherOnly || trackingBackfilledRef.current) return;
    if (!collectionsLoaded.applications || !collectionsLoaded.students) return;
    if (applications.length === 0) return;
    trackingBackfilledRef.current = true;
    void syncMissingTrackingRecords(applications, students, settings.academicSession);
  }, [
    isTeacherOnly,
    applications,
    students,
    settings.academicSession,
    collectionsLoaded.applications,
    collectionsLoaded.students,
  ]);

  // Wait until students, attendance, AND batches have ALL loaded so public attendance ledgers are never overwritten with empty records
  useEffect(() => {
    if (isTeacherOnly) return;
    if (!collectionsLoaded.students || !collectionsLoaded.attendance || !collectionsLoaded.batches) {
      return;
    }
    if (students.length === 0) return;
    const timer = window.setTimeout(() => {
      const currentIstYear = getClientIstNow().year;
      void syncApprovedStudentsPublicAttendance(students, attendance, batches, currentIstYear);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [
    students,
    attendance,
    batches,
    collectionsLoaded.students,
    collectionsLoaded.attendance,
    collectionsLoaded.batches,
  ]);

  useEffect(() => {
    if (!selectedApp) return;
    const latest = applications.find((a) => a.id === selectedApp.id);
    if (latest) setSelectedApp(latest);
  }, [applications, selectedApp]);

  const handleOpenApplicationProfile = (app: AdmissionApplication) => {
    setSelectedApp(app);
    setEditingApp(false);
    setShowRejectBox(false);
    if (app.status === 'pending') {
      void markApplicationUnderReview(app, settings.academicSession);
    }
  };

  // Filterable Real Live KPIs (Part 7: Class, Batch, and Date filters)
  const kpis = useMemo(() => {
    const todayStr = new Date().toDateString();
    const filteredStudents = students.filter((s) => {
      if (overviewFilterClass && s.studentClass !== overviewFilterClass) return false;
      if (overviewFilterBatch && s.batch !== overviewFilterBatch) return false;
      return true;
    });
    const filteredStudentIds = new Set(filteredStudents.map((s) => s.studentId));
    const filteredApps = applications.filter((a) => {
      if (overviewFilterClass && a.studentClass !== overviewFilterClass) return false;
      if (overviewFilterBatch && a.batch !== overviewFilterBatch) return false;
      return true;
    });

    const pendingApps = filteredApps.filter((a) => a.status === 'pending');
    const approvedApps = filteredApps.filter((a) => a.status === 'approved');
    const rejectedApps = filteredApps.filter((a) => a.status === 'rejected');
    const todaysAdmissions = filteredApps.filter((a) => {
      const dt = a.submittedAt?.toDate ? a.submittedAt.toDate() : null;
      return dt ? dt.toDateString() === todayStr : false;
    });

    const activeBatchesCount = batches.filter((b) => {
      if (b.archived) return false;
      if (overviewFilterClass && b.className && b.className !== overviewFilterClass) return false;
      if (overviewFilterBatch && b.timing !== overviewFilterBatch) return false;
      return true;
    }).length;

    const totalFeesExpected = filteredStudents.reduce((sum, s) => sum + (s.feeAmount || 0), 0);
    const totalFeesCollectedFromStudents = filteredStudents.reduce(
      (sum, s) => sum + (s.paidAmount || 0),
      0
    );
    const totalFeesCollectedPayments =
      overviewFilterClass || overviewFilterBatch
        ? totalFeesCollectedFromStudents
        : payments.reduce((sum, p) => sum + (p.amount || 0), 0);

    const pendingStudentFees = filteredStudents.reduce(
      (sum, s) => sum + Math.max(0, (s.feeAmount || 0) - (s.paidAmount || 0)),
      0
    );

    const selectedDateAttendance = attendance.filter((a) => {
      if (a.attendanceDate !== overviewFilterDate) return false;
      if (a.attendanceStatus !== 'Present') return false;
      if (overviewFilterClass || overviewFilterBatch) {
        return filteredStudentIds.has(a.studentId);
      }
      return true;
    }).length;

    return {
      totalStudents: filteredStudents.length,
      newApplications: filteredApps.length,
      approvedStudents: filteredStudents.filter((s) => s.status === 'active').length,
      approvedApplicationsCount: approvedApps.length,
      rejectedApplications: rejectedApps.length,
      pendingApplications: pendingApps.length,
      totalBatches: activeBatchesCount,
      totalTeachers: teachers.filter((t) => t.active).length || 1,
      totalFeesExpected,
      totalFeesCollected: totalFeesCollectedPayments,
      pendingFees: pendingStudentFees,
      todaysAttendance: selectedDateAttendance,
      todaysAdmissions: todaysAdmissions.length,
    };
  }, [
    applications,
    students,
    payments,
    batches,
    teachers,
    attendance,
    overviewFilterClass,
    overviewFilterBatch,
    overviewFilterDate,
  ]);

  // Part 6: Admin Header Global Search results (capped & fast)
  const globalSearchResults = useMemo(() => {
    const q = globalSearchQuery.trim();
    if (isTeacherOnly || q.length < 2) {
      return { students: [] as StudentRecord[], batches: [] as BatchItem[], teachers: [] as TeacherRecord[] };
    }
    const qLower = q.toLowerCase();
    const qMobile = cleanPhone(q);
    const qDigits = q.replace(/[^0-9]/g, '');
    const qCode = q.replace(/^ZOC:/i, '').trim().toUpperCase();

    const matchedStudents = students
      .filter((s) => {
        const sMob = cleanPhone(s.studentMobile);
        const sWa = cleanPhone(s.studentWhatsapp);
        const mobileMatch =
          (qMobile.length >= 4 && (sMob.includes(qMobile) || sWa.includes(qMobile))) ||
          (qDigits.length >= 4 && (sMob.includes(qDigits) || sWa.includes(qDigits)));
        const nameMatch = s.studentName.toLowerCase().includes(qLower);
        const idMatch =
          s.studentId.toUpperCase().includes(qCode) ||
          s.applicationNumber.toUpperCase().includes(qCode);
        return mobileMatch || nameMatch || idMatch;
      })
      .slice(0, 6);

    const matchedBatches = batches
      .filter((b) =>
        `${b.name} ${b.timing} ${b.className || ''} ${b.courseName || ''} ${b.teacherName || ''}`
          .toLowerCase()
          .includes(qLower)
      )
      .slice(0, 3);

    const matchedTeachers = teachers
      .filter((t) => `${t.name} ${t.email} ${t.specialization || ''}`.toLowerCase().includes(qLower))
      .slice(0, 3);

    return { students: matchedStudents, batches: matchedBatches, teachers: matchedTeachers };
  }, [globalSearchQuery, isTeacherOnly, students, batches, teachers]);

  const pendingPaymentStudents = useMemo(() => {
    const list: {
      id: string;
      name: string;
      identifier: string;
      mobile: string;
      classOrCourse: string;
      batch: string;
      feeAmount: number;
      paidAmount: number;
      balance: number;
      status: string;
    }[] = [];

    students.forEach((s) => {
      const balance = Math.max(0, (s.feeAmount || 0) - (s.paidAmount || 0));
      const status = (s.paymentStatus || '').trim().toUpperCase();
      if (status === 'PENDING' || status === 'PARTIAL' || balance > 0) {
        list.push({
          id: s.studentId,
          name: s.studentName,
          identifier: s.studentId,
          mobile: s.studentMobile || '',
          classOrCourse: `${s.studentClass} • ${s.course}`,
          batch: s.batch,
          feeAmount: s.feeAmount || 0,
          paidAmount: s.paidAmount || 0,
          balance,
          status: status || (balance > 0 ? 'PENDING' : 'PAID'),
        });
      }
    });

    applications
      .filter((a) => a.status === 'approved' || a.status === 'pending')
      .forEach((a) => {
        const balance = Math.max(0, (a.feeAmount || 0) - (a.paidAmount || 0));
        const status = (a.paymentStatus || '').trim().toUpperCase();
        if (status === 'PENDING' || status === 'PARTIAL' || balance > 0) {
          if (!list.some((l) => l.identifier === a.applicationNumber || l.identifier === a.studentId)) {
            list.push({
              id: a.id,
              name: a.studentName,
              identifier: a.applicationNumber,
              mobile: a.studentMobile || a.studentWhatsapp || '',
              classOrCourse: `${a.studentClass} • ${a.course}`,
              batch: a.batch,
              feeAmount: a.feeAmount || 0,
              paidAmount: a.paidAmount || 0,
              balance,
              status: status || 'PENDING',
            });
          }
        }
      });

    return list.sort((a, b) => b.balance - a.balance);
  }, [students, applications]);

  const filteredApplications = useMemo(() => {
    const q = appSearch.trim().toLowerCase();
    return applications.filter((a) => {
      if (q) {
        const hit =
          a.studentName.toLowerCase().includes(q) ||
          a.studentMobile.includes(q) ||
          a.applicationNumber.toLowerCase().includes(q) ||
          a.fatherName.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (appFilterClass && a.studentClass !== appFilterClass) return false;
      if (appFilterCourse && a.course !== appFilterCourse) return false;
      if (appFilterBatch && a.batch !== appFilterBatch) return false;
      if (appFilterStatus && a.status !== appFilterStatus) return false;
      return true;
    });
  }, [applications, appSearch, appFilterClass, appFilterCourse, appFilterBatch, appFilterStatus]);

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return students.filter((s) => {
      if (q) {
        const hit =
          s.studentName.toLowerCase().includes(q) ||
          s.studentId.toLowerCase().includes(q) ||
          s.studentMobile.includes(q) ||
          s.securityCode.includes(q);
        if (!hit) return false;
      }
      if (studentFilterClass && s.studentClass !== studentFilterClass) return false;
      if (studentFilterBatch && s.batch !== studentFilterBatch) return false;
      return true;
    });
  }, [students, studentSearch, studentFilterClass, studentFilterBatch]);

  const handleInitCatalog = async () => {
    setActionBusy(true);
    try {
      await initializeDefaultCatalogInFirestore();
      onPublicDataChanged();
      showToast('Default Courses, Batches, Banners, Gallery, Notices & Settings synced.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleApproveApp = async (app: AdmissionApplication) => {
    setActionBusy(true);
    try {
      const createdStudent = await approveApplicationAndCreateStudent(
        app,
        user.email || 'admin',
        settings.academicSession
      );
      setSelectedApp(null);
      setIdCardStudent(createdStudent);
      showToast(
        `Approved ${createdStudent.studentName}. Student ID ${createdStudent.studentId} & Code ${createdStudent.securityCode} generated.`
      );
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRejectApp = async (app: AdmissionApplication) => {
    setActionBusy(true);
    try {
      await rejectApplication(app, rejectReason || 'Application rejected after review.');
      setShowRejectBox(false);
      setRejectReason('');
      showToast(`Application ${app.applicationNumber} rejected.`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveAppEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedApp) return;
    setActionBusy(true);
    try {
      await updateApplicationDetails(selectedApp, editAppForm);
      setEditingApp(false);
      showToast('Application updated.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteApp = async (app: AdmissionApplication) => {
    setActionBusy(true);
    try {
      await deleteApplicationRecord(app);
      setConfirmDeleteAppId(null);
      if (selectedApp?.id === app.id) setSelectedApp(null);
      showToast(`Deleted application ${app.applicationNumber}.`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveStudentEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;
    setActionBusy(true);
    try {
      await updateStudentProfile(editingStudent, editStudentForm);
      setEditingStudent(null);
      showToast(`Updated profile for ${editingStudent.studentName}.`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleRegenerateCode = async (student: StudentRecord) => {
    const newCode = await regenerateStudentSecurityCode(student);
    showToast(`New 4-digit security code for ${student.studentName}: ${newCode}`);
  };

  const pendingTeacherBannersCount = useMemo(
    () => teacherBanners.filter((tb) => tb.status === 'pending').length,
    [teacherBanners]
  );

  const navItems: { id: AdminTab; label: string; icon: React.ReactNode; badge?: number }[] = isTeacherOnly
    ? [
        {
          id: 'teacherBanners',
          label: 'My Batches & Banners',
          icon: <Sparkles className="w-4 h-4" />,
        },
        {
          id: 'students',
          label: 'Students & ID Cards',
          icon: <IdCard className="w-4 h-4" />,
        },
        {
          id: 'attendance',
          label: 'Attendance History',
          icon: <CalendarCheck className="w-4 h-4" />,
        },
        {
          id: 'scanner',
          label: 'QR Scanner',
          icon: <QrCode className="w-4 h-4" />,
        },
      ]
    : [
        { id: 'overview', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
        {
          id: 'batches',
          label: 'Batch Management',
          icon: <Layers className="w-4 h-4" />,
          badge: batches.filter((b) => b.active && !b.archived).length || undefined,
        },
        { id: 'students', label: 'All Students', icon: <GraduationCap className="w-4 h-4" /> },
        {
          id: 'searchStudent',
          label: 'Global Student Search',
          icon: <UserSearch className="w-4 h-4" />,
        },
        {
          id: 'applications',
          label: 'Admission Management',
          icon: <ClipboardList className="w-4 h-4" />,
          badge: kpis.pendingApplications > 0 ? kpis.pendingApplications : undefined,
        },
        {
          id: 'paymentCollection',
          label: 'Fee Collection',
          icon: <IndianRupee className="w-4 h-4" />,
        },
        { id: 'fees', label: 'Payment History', icon: <CreditCard className="w-4 h-4" /> },
        {
          id: 'pendingFees',
          label: 'Pending Fees',
          icon: <CreditCard className="w-4 h-4 text-amber-500" />,
          badge: pendingPaymentStudents.length > 0 ? pendingPaymentStudents.length : undefined,
        },
        { id: 'attendance', label: 'Attendance Management', icon: <CalendarCheck className="w-4 h-4" /> },
        { id: 'scanner', label: 'QR Scanner', icon: <QrCode className="w-4 h-4" /> },
        {
          id: 'teachers',
          label: 'Teacher Management',
          icon: <Users className="w-4 h-4" />,
          badge: teachers.filter((t) => t.active).length || undefined,
        },
        { id: 'banners', label: 'Banner Management', icon: <LayoutTemplate className="w-4 h-4" /> },
        {
          id: 'teacherBanners',
          label: 'Teacher Banners',
          icon: <Sparkles className="w-4 h-4" />,
          badge: pendingTeacherBannersCount > 0 ? pendingTeacherBannersCount : undefined,
        },
        { id: 'gallery', label: 'Gallery Management', icon: <ImageIcon className="w-4 h-4" /> },
        { id: 'social', label: 'Social & Batch Links', icon: <Link2 className="w-4 h-4" /> },
        { id: 'notices', label: 'Notices & Courses', icon: <Bell className="w-4 h-4" /> },
        { id: 'storage', label: 'Storage Management', icon: <HardDrive className="w-4 h-4" /> },
        { id: 'systemHealth', label: 'System Health', icon: <Activity className="w-4 h-4" /> },
        { id: 'settings', label: 'Website Settings', icon: <Settings className="w-4 h-4" /> },
      ];

  const moreMenuTabs: AdminTab[] = [
    'batches',
    'teachers',
    'teacherBanners',
    'applications',
    'students',
    'attendance',
    'scanner',
    'fees',
    'pendingFees',
    'banners',
    'social',
    'gallery',
    'notices',
    'storage',
    'systemHealth',
    'settings',
  ];
  const isMoreTabActive = moreMenuTabs.includes(activeTab);

  const uniqueCourseNames = Array.from(
    new Set([...courses.map((c) => c.title), ...applications.map((a) => a.course)])
  );
  const uniqueBatchNames = Array.from(
    new Set([...batches.map((b) => b.timing), ...applications.map((a) => a.batch), ...students.map((s) => s.batch)])
  );

  // Real-data ratios for minimal charts
  const totalAppCount = applications.length;
  const approvedPct = totalAppCount > 0 ? Math.round((kpis.approvedApplicationsCount / totalAppCount) * 100) : 0;
  const pendingPct = totalAppCount > 0 ? Math.round((kpis.pendingApplications / totalAppCount) * 100) : 0;
  const rejectedPct = totalAppCount > 0 ? Math.max(0, 100 - approvedPct - pendingPct) : 0;

  const totalFeeVolume = kpis.totalFeesCollected + kpis.pendingFees;
  const collectedPct =
    totalFeeVolume > 0 ? Math.round((kpis.totalFeesCollected / totalFeeVolume) * 100) : 0;

  const currentTabLabel = navItems.find((n) => n.id === activeTab)?.label || 'Overview';

  return (
    <div className="min-h-screen bg-white text-gray-900 flex">
      {/* Desktop White Sidebar */}
      <aside className="no-print hidden lg:flex lg:flex-col w-60 shrink-0 border-r border-gray-200 bg-white sticky top-0 h-screen">
        <div className="px-4 h-14 border-b border-gray-200 flex items-center gap-2.5">
          <BrandLogo settings={settings} sizeClass="w-8 h-8" iconSizeClass="w-4 h-4" />
          <div className="min-w-0">
            <p className="font-display text-xs font-bold text-gray-900 truncate">
              {settings.instituteName}
            </p>
            <p className="text-[11px] text-violet-700 font-medium">
              {isTeacherOnly ? 'Teacher Portal' : 'Admin Panel'}
            </p>
          </div>
        </div>

        <nav className="flex-1 px-2.5 py-3 space-y-0.5 overflow-y-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === item.id
                  ? 'bg-violet-50 text-violet-700'
                  : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
              }`}
            >
              <span className="flex items-center gap-2.5 whitespace-nowrap">
                {item.icon}
                {item.label}
              </span>
              {item.badge !== undefined && (
                <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded-md bg-violet-600 text-white tabular-nums">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="p-3 border-t border-gray-200 space-y-1.5">
          <div className="px-2 pb-1.5">
            <p className="text-xs font-semibold text-gray-900 truncate">
              {teacherProfile?.name || user.displayName || 'Institute Admin'}
            </p>
            <p className="text-[11px] text-gray-500 truncate">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              onPublicDataChanged();
              onNavigatePublic('home');
            }}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 text-xs font-semibold text-gray-700 transition-colors cursor-pointer"
          >
            <Home className="w-4 h-4 text-gray-500" />
            Public Website
          </button>
          <button
            type="button"
            onClick={() => void signOut(auth)}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-red-50 text-xs font-semibold text-red-600 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Logout
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {/* Compact Top Workspace Bar with Persistent Admin Global Search (Part 6) */}
        <header className="no-print sticky top-0 z-30 h-14 border-b border-gray-200 bg-white/95 backdrop-blur-sm px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 shrink-0">
            <BrandLogo
              settings={settings}
              variant="app"
              sizeClass="w-7 h-7"
              iconSizeClass="w-3.5 h-3.5"
              roundedClass="rounded-lg"
              className="lg:hidden"
            />
            <span className="text-xs sm:text-sm font-semibold text-gray-900 truncate hidden sm:inline">
              {currentTabLabel}
            </span>
          </div>

          {/* Part 6: Admin Search Everywhere */}
          {!isTeacherOnly && (
            <div className="relative flex-1 max-w-md">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={globalSearchQuery}
                onFocus={() => setGlobalSearchOpen(true)}
                onBlur={() => window.setTimeout(() => setGlobalSearchOpen(false), 200)}
                onChange={(e) => {
                  setGlobalSearchQuery(e.target.value);
                  setGlobalSearchOpen(true);
                }}
                placeholder="Search student mobile, name, ID, batch, teacher..."
                className="w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 pl-8 pr-7 py-1.5 text-xs text-gray-900 placeholder-gray-400 focus:outline-none transition-colors"
              />
              {globalSearchQuery && (
                <button
                  type="button"
                  onClick={() => setGlobalSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}

              {globalSearchOpen && globalSearchQuery.trim().length >= 2 && (
                <div className="absolute left-0 right-0 top-full mt-1.5 rounded-2xl bg-white border border-gray-200 shadow-xl overflow-hidden z-50 max-h-96 overflow-y-auto">
                  {globalSearchResults.students.length === 0 &&
                  globalSearchResults.batches.length === 0 &&
                  globalSearchResults.teachers.length === 0 ? (
                    <p className="p-4 text-xs text-gray-500 text-center">
                      No students, batches, or teachers matched &ldquo;{globalSearchQuery}&rdquo;.
                    </p>
                  ) : (
                    <div className="divide-y divide-gray-100">
                      {globalSearchResults.students.length > 0 && (
                        <div className="p-2">
                          <p className="px-2 py-1 text-[10px] font-bold text-violet-700 uppercase tracking-wider">
                            Students
                          </p>
                          {globalSearchResults.students.map((stu) => (
                            <button
                              key={stu.id}
                              type="button"
                              onMouseDown={() => {
                                setInspectedStudent(stu);
                                setGlobalSearchOpen(false);
                                setGlobalSearchQuery('');
                              }}
                              className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-violet-50 flex items-center justify-between gap-2 text-xs cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-gray-900 truncate">{stu.studentName}</p>
                                <p className="font-mono text-[11px] text-gray-500 truncate">
                                  {stu.studentId} · {stu.studentMobile} · {stu.batch}
                                </p>
                              </div>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                                  stu.paymentStatus === 'PAID'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : stu.paymentStatus === 'PARTIAL'
                                    ? 'bg-amber-50 text-amber-700'
                                    : 'bg-red-50 text-red-700'
                                }`}
                              >
                                {stu.paymentStatus}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {globalSearchResults.batches.length > 0 && (
                        <div className="p-2">
                          <p className="px-2 py-1 text-[10px] font-bold text-gray-500 uppercase tracking-wider">
                            Batches
                          </p>
                          {globalSearchResults.batches.map((b) => (
                            <button
                              key={b.id}
                              type="button"
                              onMouseDown={() => {
                                setActiveTab('batches');
                                setGlobalSearchOpen(false);
                                setGlobalSearchQuery('');
                              }}
                              className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-gray-50 flex items-center justify-between text-xs cursor-pointer"
                            >
                              <span className="font-semibold text-gray-900 truncate">
                                {b.name} ({b.timing})
                              </span>
                              <span className="text-[10px] text-violet-700 font-semibold">
                                {b.className || 'Batch'}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {globalSearchResults.teachers.length > 0 && (
                        <div className="p-2">
                          <p className="px-2 py-1 text-[10px] font-bold text-gray-500 uppercase tracking-wider">
                            Teachers
                          </p>
                          {globalSearchResults.teachers.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              onMouseDown={() => {
                                setActiveTab('batches');
                                setGlobalSearchOpen(false);
                                setGlobalSearchQuery('');
                              }}
                              className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-gray-50 flex items-center justify-between text-xs cursor-pointer"
                            >
                              <span className="font-semibold text-gray-900 truncate">{t.name}</span>
                              <span className="text-[10px] font-mono text-gray-500 truncate">
                                {t.email}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {!isTeacherOnly && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('paymentCollection')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-700 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <IndianRupee className="w-3.5 h-3.5" />
                Collect Fee
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('scanner')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5" />
                Scan ID
              </button>
            </div>
          )}
        </header>

        <main className="flex-1 p-4 sm:p-6 pb-20 lg:pb-8 max-w-6xl w-full mx-auto space-y-5">
          {toast && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex items-center justify-between gap-3 text-xs sm:text-sm text-emerald-800">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{toast}</span>
              </div>
              <button
                type="button"
                onClick={() => setToast('')}
                className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {syncError && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 flex items-start justify-between gap-3 text-xs text-red-700">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span className="break-words">{syncError}</span>
              </div>
              <button
                type="button"
                onClick={() => setSyncError('')}
                className="text-red-600 hover:text-red-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 1: OVERVIEW (8 LIVE KPIs + CLASS/BATCH/DATE FILTERS)        */}
          {/* =============================================================== */}
          {activeTab === 'overview' && !isTeacherOnly && (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="font-display text-lg sm:text-xl font-bold text-gray-900">
                    Institute Overview
                  </h1>
                  <p className="text-xs sm:text-sm text-gray-500">
                    Live real-time summary from Firebase Firestore with Class, Batch, and Date filters.
                  </p>
                </div>

                {courses.length === 0 && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleInitCatalog()}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-700 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {actionBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Database className="w-3.5 h-3.5" />
                    )}
                    Sync Default Courses & Batches
                  </button>
                )}
              </div>

              {/* Part 7: Live Class, Batch, and Date Filter Bar */}
              <div className="app-card rounded-2xl p-3.5 flex flex-wrap items-center gap-2.5">
                <select
                  value={overviewFilterClass}
                  onChange={(e) => setOverviewFilterClass(e.target.value)}
                  className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
                >
                  <option value="">All Classes</option>
                  {CLASS_OPTIONS.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>

                <select
                  value={overviewFilterBatch}
                  onChange={(e) => setOverviewFilterBatch(e.target.value)}
                  className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
                >
                  <option value="">All Batches</option>
                  {uniqueBatchNames.map((bt) => (
                    <option key={bt} value={bt}>
                      {bt}
                    </option>
                  ))}
                </select>

                <input
                  type="date"
                  value={overviewFilterDate}
                  onChange={(e) => setOverviewFilterDate(e.target.value)}
                  className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-xs font-mono font-semibold text-gray-700 focus:outline-none focus:border-violet-500"
                />

                {(overviewFilterClass || overviewFilterBatch || overviewFilterDate !== getClientIstNow().date) && (
                  <button
                    type="button"
                    onClick={() => {
                      setOverviewFilterClass('');
                      setOverviewFilterBatch('');
                      setOverviewFilterDate(getClientIstNow().date);
                    }}
                    className="px-3 py-2 rounded-xl bg-violet-50 hover:bg-violet-100 text-violet-700 text-xs font-semibold cursor-pointer"
                  >
                    Reset Filters
                  </button>
                )}
              </div>

              {/* 8 Required Live Stat Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { label: 'Total Students', value: kpis.totalStudents, tone: 'text-gray-900' },
                  { label: 'Active Students', value: kpis.approvedStudents, tone: 'text-emerald-600' },
                  { label: 'Total Batches', value: kpis.totalBatches, tone: 'text-violet-700' },
                  { label: 'Total Teachers', value: kpis.totalTeachers, tone: 'text-violet-700' },
                  {
                    label: 'Total Fees Expected',
                    value: `₹${kpis.totalFeesExpected.toLocaleString('en-IN')}`,
                    tone: 'text-gray-900',
                  },
                  {
                    label: 'Total Fees Collected',
                    value: `₹${kpis.totalFeesCollected.toLocaleString('en-IN')}`,
                    tone: 'text-emerald-600',
                  },
                  {
                    label: 'Total Pending Fees',
                    value: `₹${kpis.pendingFees.toLocaleString('en-IN')}`,
                    tone: 'text-amber-600',
                  },
                  {
                    label:
                      overviewFilterDate === getClientIstNow().date
                        ? "Today's Attendance"
                        : `Attendance (${overviewFilterDate})`,
                    value: kpis.todaysAttendance,
                    tone: 'text-violet-700',
                  },
                ].map((stat) => (
                  <div key={stat.label} className="app-card rounded-2xl p-4">
                    <p className="text-[11px] sm:text-xs text-gray-500 font-medium">{stat.label}</p>
                    <p className={`mt-1.5 font-mono text-xl sm:text-2xl font-bold tabular-nums ${stat.tone}`}>
                      {stat.value}
                    </p>
                  </div>
                ))}
              </div>

              {/* Quick Control Center Shortcuts */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <button
                  type="button"
                  onClick={() => setActiveTab('batches')}
                  className="app-card rounded-2xl p-4 text-left hover:border-violet-300 transition-colors cursor-pointer"
                >
                  <Layers className="w-5 h-5 text-violet-600 mb-2" />
                  <p className="text-xs font-bold text-gray-900">Batch Management</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">Add, edit, price &amp; assign teachers</p>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('searchStudent')}
                  className="app-card rounded-2xl p-4 text-left hover:border-violet-300 transition-colors cursor-pointer"
                >
                  <UserSearch className="w-5 h-5 text-violet-600 mb-2" />
                  <p className="text-xs font-bold text-gray-900">Search Any Student</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">Lookup by mobile, name or ID</p>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('paymentCollection')}
                  className="app-card rounded-2xl p-4 text-left hover:border-violet-300 transition-colors cursor-pointer"
                >
                  <IndianRupee className="w-5 h-5 text-emerald-600 mb-2" />
                  <p className="text-xs font-bold text-gray-900">Payment Collection</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">Record fees &amp; print PDF receipts</p>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('teacherBanners')}
                  className="app-card rounded-2xl p-4 text-left hover:border-violet-300 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-5 h-5 text-violet-600 mb-2" />
                  <p className="text-xs font-bold text-gray-900">Teacher Banners</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    {pendingTeacherBannersCount > 0
                      ? `${pendingTeacherBannersCount} awaiting approval`
                      : 'Manage batch banners'}
                  </p>
                </button>
              </div>

              {/* Minimal Real-Data Charts */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Chart 1: Application Status Distribution */}
                <div className="app-card rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm font-bold text-gray-900">
                      Application Breakdown
                    </h2>
                    <span className="text-xs font-mono text-gray-500 tabular-nums">
                      {totalAppCount} total
                    </span>
                  </div>

                  {totalAppCount === 0 ? (
                    <p className="text-xs text-gray-400 py-3">No applications submitted yet.</p>
                  ) : (
                    <>
                      <div className="h-2.5 w-full rounded-full bg-gray-100 overflow-hidden flex">
                        {approvedPct > 0 && (
                          <div
                            className="h-full bg-emerald-500 transition-all"
                            style={{ width: `${approvedPct}%` }}
                          />
                        )}
                        {pendingPct > 0 && (
                          <div
                            className="h-full bg-amber-400 transition-all"
                            style={{ width: `${pendingPct}%` }}
                          />
                        )}
                        {rejectedPct > 0 && (
                          <div
                            className="h-full bg-red-400 transition-all"
                            style={{ width: `${rejectedPct}%` }}
                          />
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                        <div>
                          <p className="text-gray-500">Approved</p>
                          <p className="font-mono font-semibold text-emerald-600 tabular-nums">
                            {kpis.approvedApplicationsCount} ({approvedPct}%)
                          </p>
                        </div>
                        <div>
                          <p className="text-gray-500">Pending</p>
                          <p className="font-mono font-semibold text-amber-600 tabular-nums">
                            {kpis.pendingApplications} ({pendingPct}%)
                          </p>
                        </div>
                        <div>
                          <p className="text-gray-500">Rejected</p>
                          <p className="font-mono font-semibold text-red-600 tabular-nums">
                            {kpis.rejectedApplications} ({rejectedPct}%)
                          </p>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Chart 2: Fee Collection Progress */}
                <div className="app-card rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm font-bold text-gray-900">
                      Fee Collection Progress
                    </h2>
                    <span className="text-xs font-mono font-semibold text-violet-700 tabular-nums">
                      {collectedPct}%
                    </span>
                  </div>

                  {totalFeeVolume === 0 ? (
                    <p className="text-xs text-gray-400 py-3">No fee records yet.</p>
                  ) : (
                    <>
                      <div className="h-2.5 w-full rounded-full bg-gray-100 overflow-hidden">
                        <div
                          className="h-full bg-violet-600 rounded-full transition-all"
                          style={{ width: `${collectedPct}%` }}
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                        <div>
                          <p className="text-gray-500">Collected</p>
                          <p className="font-mono font-semibold text-emerald-600 tabular-nums">
                            ₹{kpis.totalFeesCollected.toLocaleString('en-IN')}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-gray-500">Pending</p>
                          <p className="font-mono font-semibold text-amber-600 tabular-nums">
                            ₹{kpis.pendingFees.toLocaleString('en-IN')}
                          </p>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Dedicated Section: Students with PENDING or PARTIAL Payment Status */}
              <div className="app-card rounded-2xl p-4 sm:p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-gray-100">
                  <div>
                    <h2 className="font-display text-base font-bold text-gray-900">
                      Pending &amp; Partial Payment Accounts
                    </h2>
                    <p className="text-xs text-gray-500">
                      Students and applicants with PENDING or PARTIAL payment status and their remaining fee balances.
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold">
                    {pendingPaymentStudents.length} Outstanding Accounts
                  </span>
                </div>

                {pendingPaymentStudents.length === 0 ? (
                  <div className="text-center py-8 text-gray-400 text-xs">
                    <CheckCircle2 className="w-7 h-7 text-emerald-500 mx-auto mb-2" />
                    All student fee accounts are fully paid! No pending or partial balances.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-gray-200 text-gray-500 uppercase tracking-wider text-[11px]">
                          <th className="py-2.5 px-3">Student Name &amp; ID</th>
                          <th className="py-2.5 px-3">Class &amp; Course</th>
                          <th className="py-2.5 px-3 text-right">Fee / Paid</th>
                          <th className="py-2.5 px-3 text-right">Remaining Balance</th>
                          <th className="py-2.5 px-3 text-center">Payment Status</th>
                          <th className="py-2.5 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {pendingPaymentStudents.map((item) => (
                          <tr key={item.id} className="hover:bg-gray-50 transition-colors">
                            <td className="py-3 px-3">
                              <p className="font-bold text-gray-900">{item.name}</p>
                              <p className="font-mono text-xs text-violet-700 tabular-nums">{item.identifier}</p>
                            </td>
                            <td className="py-3 px-3 text-gray-700">{item.classOrCourse}</td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums">
                              <span className="text-gray-900">₹{item.feeAmount.toLocaleString('en-IN')}</span>
                              <span className="text-gray-400 mx-1">/</span>
                              <span className="text-emerald-600">₹{item.paidAmount.toLocaleString('en-IN')}</span>
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold text-amber-600 tabular-nums">
                              ₹{item.balance.toLocaleString('en-IN')}
                            </td>
                            <td className="py-3 px-3 text-center">
                              <span
                                className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                                  item.status === 'PENDING'
                                    ? 'bg-red-50 text-red-700 border border-red-200'
                                    : 'bg-amber-50 text-amber-700 border border-amber-200'
                                }`}
                              >
                                {item.status}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  const cleanMob = item.mobile.replace(/[^0-9]/g, '');
                                  const phone = cleanMob.length === 10 ? `91${cleanMob}` : cleanMob;
                                  const msg = `Hello ${item.name}, this is a payment reminder from ${settings.instituteName || 'The Zone of Chemistry'}. Your remaining fee balance is ₹${item.balance.toLocaleString('en-IN')}. Please clear your dues at your earliest convenience. Thank you! — Sonu Sir (#BABA)`;
                                  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank');
                                }}
                                disabled={!item.mobile}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold transition-colors cursor-pointer"
                              >
                                Notify WhatsApp
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Pending Applications Quick List */}
              <div className="app-card rounded-2xl p-4 sm:p-5">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-display text-sm sm:text-base font-bold text-gray-900">
                    Pending Applications
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('applications')}
                    className="text-xs font-semibold text-violet-700 hover:text-violet-900 cursor-pointer"
                  >
                    View All →
                  </button>
                </div>

                {applications.filter((a) => a.status === 'pending').length === 0 ? (
                  <p className="text-xs sm:text-sm text-gray-500 py-6 text-center">
                    No pending applications right now.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-gray-200 text-xs text-gray-500">
                          <th className="pb-2.5 font-medium">App No.</th>
                          <th className="pb-2.5 font-medium">Student</th>
                          <th className="pb-2.5 font-medium">Course</th>
                          <th className="pb-2.5 font-medium">Batch</th>
                          <th className="pb-2.5 font-medium text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 text-gray-700">
                        {applications
                          .filter((a) => a.status === 'pending')
                          .slice(0, 8)
                          .map((app) => (
                            <tr key={app.id} className="hover:bg-gray-50/70">
                              <td className="py-2.5 font-mono text-xs text-violet-700">
                                {app.applicationNumber}
                              </td>
                              <td className="py-2.5">
                                <p className="font-semibold text-gray-900">{app.studentName}</p>
                                <p className="text-[11px] font-mono text-gray-500">
                                  {app.studentMobile}
                                </p>
                              </td>
                              <td className="py-2.5 text-xs text-gray-600">
                                {app.studentClass} · {app.course}
                              </td>
                              <td className="py-2.5 text-xs text-gray-600">{app.batch}</td>
                              <td className="py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleOpenApplicationProfile(app)}
                                  className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
                                >
                                  Review
                                </button>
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

          {/* =============================================================== */}
          {/* TAB 2: APPLICATION MANAGEMENT                                   */}
          {/* =============================================================== */}
          {activeTab === 'applications' && (
            <div className="space-y-4">
              <div>
                <h1 className="font-display text-lg sm:text-xl font-bold text-gray-900">
                  Applications ({filteredApplications.length})
                </h1>
                <p className="text-xs sm:text-sm text-gray-500">
                  Review documents, approve to issue ID cards, or reject applications.
                </p>
              </div>

              {/* Search & Filter Bar */}
              <div className="app-card rounded-2xl p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                <div className="relative">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={appSearch}
                    onChange={(e) => setAppSearch(e.target.value)}
                    placeholder="Name, phone, app no..."
                    className="w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 pl-9 pr-3 py-2 text-xs text-gray-900 placeholder-gray-400 focus:outline-none"
                  />
                </div>
                <select
                  value={appFilterClass}
                  onChange={(e) => setAppFilterClass(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Classes</option>
                  {CLASS_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  value={appFilterCourse}
                  onChange={(e) => setAppFilterCourse(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Courses</option>
                  {uniqueCourseNames.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  value={appFilterBatch}
                  onChange={(e) => setAppFilterBatch(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Batches</option>
                  {uniqueBatchNames.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <select
                  value={appFilterStatus}
                  onChange={(e) => setAppFilterStatus(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>

              <div className="app-card rounded-2xl p-4 sm:p-5">
                {filteredApplications.length === 0 ? (
                  <p className="text-xs sm:text-sm text-gray-500 py-8 text-center">
                    No applications match your filters.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-gray-200 text-xs text-gray-500">
                          <th className="pb-2.5 font-medium">App No.</th>
                          <th className="pb-2.5 font-medium">Student</th>
                          <th className="pb-2.5 font-medium">Course & Batch</th>
                          <th className="pb-2.5 font-medium">Fee</th>
                          <th className="pb-2.5 font-medium">Status</th>
                          <th className="pb-2.5 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 text-gray-700">
                        {filteredApplications.map((app) => (
                          <tr key={app.id} className="hover:bg-gray-50/70">
                            <td className="py-3 font-mono text-xs text-violet-700 whitespace-nowrap">
                              {app.applicationNumber}
                              <div className="text-[11px] text-gray-400 mt-0.5 tabular-nums">
                                {app.submittedAt?.toDate
                                  ? app.submittedAt.toDate().toLocaleDateString('en-IN')
                                  : 'Today'}
                              </div>
                            </td>
                            <td className="py-3">
                              <p className="font-semibold text-gray-900">{app.studentName}</p>
                              <p className="text-[11px] text-gray-500">
                                {app.fatherName} ·{' '}
                                <span className="font-mono">{app.studentMobile}</span>
                              </p>
                            </td>
                            <td className="py-3 text-xs">
                              <p className="font-medium text-gray-900">{app.course}</p>
                              <p className="text-gray-500">
                                {app.studentClass} · {app.batch}
                              </p>
                            </td>
                            <td className="py-3 font-mono text-xs tabular-nums">
                              <p className="text-gray-900">₹{app.feeAmount.toLocaleString('en-IN')}</p>
                              <p className="text-gray-500">{app.paymentStatus}</p>
                            </td>
                            <td className="py-3">
                              <span
                                className={`text-xs font-semibold uppercase ${
                                  app.status === 'approved'
                                    ? 'text-emerald-600'
                                    : app.status === 'rejected'
                                    ? 'text-red-600'
                                    : 'text-amber-600'
                                }`}
                              >
                                {app.status}
                              </span>
                            </td>
                            <td className="py-3 text-right whitespace-nowrap space-x-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenApplicationProfile(app)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-700 text-xs font-semibold cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                Profile
                              </button>
                              {confirmDeleteAppId === app.id ? (
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleDeleteApp(app)}
                                  className="px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer"
                                >
                                  Confirm
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  aria-label="Delete application"
                                  onClick={() => setConfirmDeleteAppId(app.id)}
                                  className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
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

          {/* =============================================================== */}
          {/* TAB 3: APPROVED STUDENTS & DIGITAL ID CARDS                     */}
          {/* =============================================================== */}
          {activeTab === 'students' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="font-display text-lg sm:text-xl font-bold text-gray-900">
                    {isTeacherOnly
                      ? `Students & ID Cards (${filteredStudents.length})`
                      : `Approved Students (${filteredStudents.length})`}
                  </h1>
                  <p className="text-xs sm:text-sm text-gray-500">
                    {isTeacherOnly
                      ? 'View and download Front & Back Student ID Cards for approved students.'
                      : 'View ID cards, edit student details, suspend/reactivate, or export CSV.'}
                  </p>
                </div>
                {!isTeacherOnly && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsSubTab('idcard');
                        setActiveTab('settings');
                      }}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-700 text-xs font-semibold whitespace-nowrap cursor-pointer"
                    >
                      <IdCard className="w-4 h-4" />
                      ID Card &amp; Teacher Profile
                    </button>
                    <button
                      type="button"
                      disabled={students.length === 0}
                      onClick={() => exportStudentsCsv(students)}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white hover:bg-gray-50 border border-gray-200 disabled:opacity-40 text-gray-700 text-xs font-semibold whitespace-nowrap cursor-pointer"
                    >
                      <Download className="w-4 h-4 text-violet-600" />
                      Export CSV
                    </button>
                  </div>
                )}
              </div>

              <div className="app-card rounded-2xl p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="relative">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Name, ID, phone, or 4-digit code..."
                    className="w-full rounded-xl bg-gray-50 focus:bg-white border border-gray-200 focus:border-violet-500 pl-9 pr-3 py-2 text-xs text-gray-900 placeholder-gray-400 focus:outline-none"
                  />
                </div>
                <select
                  value={studentFilterClass}
                  onChange={(e) => setStudentFilterClass(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Classes</option>
                  {CLASS_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  value={studentFilterBatch}
                  onChange={(e) => setStudentFilterBatch(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Batches</option>
                  {uniqueBatchNames.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div className="app-card rounded-2xl p-4 sm:p-5">
                {filteredStudents.length === 0 ? (
                  <p className="text-xs sm:text-sm text-gray-500 py-8 text-center">
                    No approved students yet. Approve a pending application to generate an ID card.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-gray-200 text-xs text-gray-500">
                          <th className="pb-2.5 font-medium">ID & Code</th>
                          <th className="pb-2.5 font-medium">Student</th>
                          <th className="pb-2.5 font-medium">Course & Batch</th>
                          {!isTeacherOnly && <th className="pb-2.5 font-medium">Fees</th>}
                          <th className="pb-2.5 font-medium">Status</th>
                          <th className="pb-2.5 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 text-gray-700">
                        {filteredStudents.map((st) => (
                          <tr key={st.studentId} className="hover:bg-gray-50/70">
                            <td className="py-3 font-mono text-xs whitespace-nowrap">
                              <p className="font-bold text-violet-700">{st.studentId}</p>
                              <p className="text-gray-500 mt-0.5 tabular-nums">
                                PIN: {st.securityCode}
                              </p>
                            </td>
                            <td className="py-3">
                              <p className="font-semibold text-gray-900">{st.studentName}</p>
                              <p className="text-[11px] text-gray-500">
                                {st.fatherName} · <span className="font-mono">{st.studentMobile}</span>
                              </p>
                            </td>
                            <td className="py-3 text-xs">
                              <p className="text-gray-900 font-medium">{st.course}</p>
                              <p className="text-gray-500">
                                {st.studentClass} · {st.batch}
                              </p>
                            </td>
                            {!isTeacherOnly && (
                              <td className="py-3 font-mono text-xs tabular-nums">
                                <p className="text-gray-900">
                                  ₹{st.paidAmount.toLocaleString('en-IN')} / ₹
                                  {st.feeAmount.toLocaleString('en-IN')}
                                </p>
                                <p
                                  className={
                                    st.paymentStatus === 'PAID'
                                      ? 'text-emerald-600 font-semibold'
                                      : st.paymentStatus === 'PARTIAL'
                                      ? 'text-amber-600 font-semibold'
                                      : 'text-red-600 font-semibold'
                                  }
                                >
                                  {st.paymentStatus}
                                </p>
                              </td>
                            )}
                            <td className="py-3">
                              <span
                                className={`text-xs font-semibold uppercase ${
                                  st.status === 'active' ? 'text-emerald-600' : 'text-red-600'
                                }`}
                              >
                                {st.status}
                              </span>
                            </td>
                            <td className="py-3 text-right whitespace-nowrap space-x-1.5">
                              <button
                                type="button"
                                onClick={() => setIdCardStudent(st)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
                              >
                                <IdCard className="w-3.5 h-3.5" />
                                ID Card
                              </button>
                              {!isTeacherOnly && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingStudent(st);
                                      setEditStudentForm(st);
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold cursor-pointer"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void toggleStudentStatus(st)}
                                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                      st.status === 'active'
                                        ? 'bg-red-50 hover:bg-red-100 text-red-600'
                                        : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                                    }`}
                                  >
                                    {st.status === 'active' ? (
                                      <>
                                        <Ban className="w-3.5 h-3.5" />
                                        Suspend
                                      </>
                                    ) : (
                                      <>
                                        <ShieldCheck className="w-3.5 h-3.5" />
                                        Activate
                                      </>
                                    )}
                                  </button>
                                </>
                              )}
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

          {/* TAB 4: ATTENDANCE MANAGEMENT (Admin full access; Authorized Teachers read-only history) */}
          {activeTab === 'attendance' && (
            <AdminAttendancePanel
              adminEmail={user.email || 'admin'}
              students={students}
              batches={batches}
              courses={courses}
              attendance={attendance}
              auditLogs={attendanceAuditLogs}
              holidays={attendanceHolidays}
              settings={settings}
              readOnly={isTeacherOnly}
              onOpenScanner={() => setActiveTab('scanner')}
              onToast={showToast}
            />
          )}

          {/* TAB 5: MANUAL ENTRY / EXIT QR ATTENDANCE SCANNER (Admin & Authorized Teachers) */}
          {activeTab === 'scanner' && (
            <AdminQrScanner
              adminEmail={user.email || (isTeacherOnly ? 'teacher' : 'admin')}
              students={students}
              batches={batches}
              attendance={attendance}
              scanHistory={scanHistory}
              settings={settings}
              onToggleExitTracking={
                isTeacherOnly
                  ? undefined
                  : async (enabled) => {
                      const { id: _id, updatedAt: _u, ...rest } = settings;
                      await saveInstituteSettings({ ...rest, attendanceExitTracking: enabled });
                      showToast(
                        enabled
                          ? 'Separate Entry & Exit QR tracking enabled.'
                          : 'Single daily attendance scan mode enabled.'
                      );
                    }
              }
            />
          )}

          {/* TAB 5: FEE MANAGEMENT */}
          {activeTab === 'fees' && (
            <AdminFeeManager
              adminEmail={user.email || 'admin'}
              settings={settings}
              students={students}
              applications={applications}
              courses={courses}
              batches={batches}
              feeRules={feeRules}
              payments={payments}
            />
          )}

          {/* TAB 5B: PENDING FEES PANEL */}
          {activeTab === 'pendingFees' && (
            <AdminPendingFeesPanel
              students={students}
              applications={applications}
              settings={settings}
            />
          )}

          {/* TAB: COMPLETE BATCH MANAGEMENT & TEACHER MANAGEMENT */}
          {(activeTab === 'batches' || activeTab === 'teachers') && !isTeacherOnly && (
            <AdminBatchManager
              batches={batches}
              courses={courses}
              teachers={teachers}
              students={students}
              applications={applications}
              settings={settings}
              initialSection={activeTab === 'teachers' ? 'teachers' : 'batches'}
              onToast={showToast}
            />
          )}

          {/* TAB: SEARCH ANY STUDENT (PART 3) */}
          {activeTab === 'searchStudent' && !isTeacherOnly && (
            <AdminStudentSearchPanel
              students={students}
              applications={applications}
              batches={batches}
              onSelectStudent={(stu) => setInspectedStudent(stu)}
              onSelectApplication={(app) => handleOpenApplicationProfile(app)}
              onJumpCollectPayment={(stu) => {
                setPaymentTargetStudentId(stu.studentId);
                setActiveTab('paymentCollection');
              }}
            />
          )}

          {/* TAB: DEDICATED PAYMENT COLLECTION (PART 4) */}
          {activeTab === 'paymentCollection' && !isTeacherOnly && (
            <AdminPaymentCollection
              students={students}
              payments={payments}
              batches={batches}
              settings={settings}
              adminEmail={user.email || 'admin'}
              initialStudentId={paymentTargetStudentId}
              onClearInitialStudent={() => setPaymentTargetStudentId(null)}
              onToast={showToast}
            />
          )}

          {/* TAB: TEACHER BATCH BANNERS / MY BATCHES (PART 2) */}
          {activeTab === 'teacherBanners' && (
            <TeacherBannersPanel
              mode={isTeacherOnly ? 'teacher' : 'admin'}
              teacherEmail={user.email || ''}
              teacherName={teacherProfile?.name || user.displayName || settings.teacherName}
              assignedBatchIds={teacherProfile?.assignedBatchIds}
              batches={batches}
              teachers={teachers}
              teacherBanners={teacherBanners}
              onToast={showToast}
            />
          )}

          {/* TAB 6: BANNER MANAGEMENT */}
          {activeTab === 'banners' && !isTeacherOnly && (
            <AdminBannersPanel banners={banners} settings={settings} />
          )}

          {/* TAB 6B: SOCIAL MEDIA & BATCH LINKS */}
          {activeTab === 'social' && !isTeacherOnly && (
            <AdminSocialLinksPanel settings={settings} batches={batches} courses={courses} />
          )}

          {/* TAB 7: GALLERY MANAGEMENT */}
          {activeTab === 'gallery' && !isTeacherOnly && <AdminGalleryPanel gallery={gallery} />}

          {/* TAB 8: NOTICES, COURSES & BATCHES */}
          {activeTab === 'notices' && !isTeacherOnly && (
            <AdminNoticesAndCatalogPanel
              notices={notices}
              courses={courses}
              batches={batches}
            />
          )}

          {/* TAB: FIREBASE STORAGE & FIRESTORE MONITORING */}
          {activeTab === 'storage' && !isTeacherOnly && (
            <AdminStorageMonitor
              students={students}
              applications={applications}
              payments={payments}
              batches={batches}
              courses={courses}
              banners={banners}
              teacherBanners={teacherBanners}
              gallery={gallery}
              notices={notices}
              teachers={teachers}
              attendance={attendance}
              settings={settings}
              onToast={showToast}
            />
          )}

          {/* TAB: ADMIN-ONLY SYSTEM HEALTH & ERROR MONITORING */}
          {activeTab === 'systemHealth' && !isTeacherOnly && (
            <AdminSystemHealthPanel
              attendance={attendance}
              onOpenScanner={() => setActiveTab('scanner')}
              onOpenAttendance={() => setActiveTab('attendance')}
            />
          )}

          {/* TAB 9: SETTINGS, ID CARD TEACHER PROFILE & ADMINS */}
          {activeTab === 'settings' && !isTeacherOnly && (
            <AdminSettingsPanel
              settings={settings}
              admins={admins}
              students={students}
              initialSubTab={settingsSubTab}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      {isTeacherOnly ? (
        <nav className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-30 h-14 pb-safe bg-white/95 backdrop-blur-sm border-t border-gray-200 grid grid-cols-3">
          <button
            type="button"
            onClick={() => setActiveTab('teacherBanners')}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
              activeTab === 'teacherBanners' ? 'text-violet-700' : 'text-gray-500'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span>Batches</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('students')}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
              activeTab === 'students' ? 'text-violet-700' : 'text-gray-500'
            }`}
          >
            <IdCard className="w-4 h-4" />
            <span>Students</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('attendance')}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
              activeTab === 'attendance' ? 'text-violet-700' : 'text-gray-500'
            }`}
          >
            <CalendarCheck className="w-4 h-4" />
            <span>Attendance</span>
          </button>
        </nav>
      ) : (
        <nav className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-30 h-14 pb-safe bg-white/95 backdrop-blur-sm border-t border-gray-200 grid grid-cols-5">
          {(
            [
              { id: 'overview', label: 'Overview', icon: LayoutDashboard },
              { id: 'searchStudent', label: 'Search', icon: UserSearch },
              { id: 'paymentCollection', label: 'Collect', icon: IndianRupee },
              { id: 'batches', label: 'Batches', icon: Layers },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  setMoreSheetOpen(false);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
                  active ? 'text-violet-700' : 'text-gray-500'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setMoreSheetOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
              isMoreTabActive || moreSheetOpen ? 'text-violet-700' : 'text-gray-500'
            }`}
          >
            <MoreHorizontal className="w-4 h-4" />
            <span>More</span>
          </button>
        </nav>
      )}

      {/* Mobile "More" Bottom Sheet */}
      {moreSheetOpen && (
        <div
          className="no-print lg:hidden fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-end"
          onClick={() => setMoreSheetOpen(false)}
        >
          <div
            className="w-full bg-white rounded-t-3xl border-t border-gray-200 p-5 pb-safe space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="font-display text-sm font-bold text-gray-900">Admin Tools</p>
                <p className="text-[11px] text-gray-500 truncate">{user.email}</p>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setMoreSheetOpen(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {navItems
                .filter((i) => moreMenuTabs.includes(i.id))
                .map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMoreSheetOpen(false);
                    }}
                    className={`flex items-center gap-2.5 px-3.5 py-3 rounded-2xl border text-xs font-semibold cursor-pointer ${
                      activeTab === item.id
                        ? 'bg-violet-50 border-violet-200 text-violet-700'
                        : 'bg-gray-50 border-gray-200 text-gray-800'
                    }`}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </button>
                ))}
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-gray-100">
              <button
                type="button"
                onClick={() => {
                  setMoreSheetOpen(false);
                  onPublicDataChanged();
                  onNavigatePublic('home');
                }}
                className="flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gray-100 text-xs font-semibold text-gray-700 cursor-pointer"
              >
                <Home className="w-4 h-4" />
                Public Site
              </button>
              <button
                type="button"
                onClick={() => void signOut(auth)}
                className="flex items-center justify-center gap-2 py-2.5 rounded-xl bg-red-50 text-xs font-semibold text-red-600 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                Logout
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* APPLICATION PROFILE & APPROVAL MODAL                              */}
      {/* ================================================================= */}
      {selectedApp && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setSelectedApp(null)}
        >
          <div
            className="max-w-4xl w-full bg-white border border-gray-200 rounded-2xl shadow-xl overflow-hidden my-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-mono text-violet-700">
                  {selectedApp.applicationNumber} · {selectedApp.status.toUpperCase()}
                </p>
                <h3 className="font-display text-lg font-bold text-gray-900">
                  {selectedApp.studentName}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                {!editingApp && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditAppForm(selectedApp);
                      setEditingApp(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Edit
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Close modal"
                  onClick={() => setSelectedApp(null)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-5 max-h-[75vh] overflow-y-auto space-y-5">
              {editingApp ? (
                <form onSubmit={handleSaveAppEdit} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">
                        Student Name
                      </label>
                      <input
                        type="text"
                        required
                        value={editAppForm.studentName || ''}
                        onChange={(e) =>
                          setEditAppForm({ ...editAppForm, studentName: e.target.value })
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">
                        Student Mobile
                      </label>
                      <input
                        type="text"
                        required
                        value={editAppForm.studentMobile || ''}
                        onChange={(e) =>
                          setEditAppForm({ ...editAppForm, studentMobile: e.target.value })
                        }
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">Class</label>
                      <select
                        value={editAppForm.studentClass || 'Class 12'}
                        onChange={(e) =>
                          setEditAppForm({
                            ...editAppForm,
                            studentClass: e.target.value as StudentClass,
                          })
                        }
                        className={inputCls}
                      >
                        {CLASS_OPTIONS.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">Stream</label>
                      <select
                        value={editAppForm.stream || 'Science'}
                        onChange={(e) =>
                          setEditAppForm({
                            ...editAppForm,
                            stream: e.target.value as StudentStream,
                          })
                        }
                        className={inputCls}
                      >
                        {STREAM_OPTIONS.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">Course</label>
                      <input
                        type="text"
                        value={editAppForm.course || ''}
                        onChange={(e) => setEditAppForm({ ...editAppForm, course: e.target.value })}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">
                        Batch Timing
                      </label>
                      <input
                        type="text"
                        value={editAppForm.batch || ''}
                        onChange={(e) => setEditAppForm({ ...editAppForm, batch: e.target.value })}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">
                        Course Fee (INR)
                      </label>
                      <input
                        type="number"
                        value={editAppForm.feeAmount ?? 5500}
                        onChange={(e) =>
                          setEditAppForm({ ...editAppForm, feeAmount: Number(e.target.value) })
                        }
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">Address</label>
                      <input
                        type="text"
                        value={editAppForm.address || ''}
                        onChange={(e) =>
                          setEditAppForm({ ...editAppForm, address: e.target.value })
                        }
                        className={inputCls}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 pt-2">
                    <button
                      type="submit"
                      disabled={actionBusy}
                      className="px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      Save Changes
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingApp(false)}
                      className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {/* Uploaded Documents Preview */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div className="rounded-xl bg-gray-50 border border-gray-200 p-3">
                      <p className="text-xs font-semibold text-violet-700 mb-2">Passport Photo</p>
                      <div className="aspect-[4/5] rounded-lg overflow-hidden bg-white border border-gray-200">
                        <ResolvedImage
                          url={selectedApp.photoUrl}
                          mediaId={selectedApp.photoMediaId}
                          isPrivate
                          alt={`${selectedApp.studentName} photo`}
                          className="w-full h-full object-cover"
                          fallbackLabel="No Photo"
                        />
                      </div>
                    </div>

                    <div className="rounded-xl bg-gray-50 border border-gray-200 p-3">
                      <p className="text-xs font-semibold text-violet-700 mb-2">Identity Proof</p>
                      <div className="aspect-[4/5] rounded-lg overflow-hidden bg-white border border-gray-200">
                        <ResolvedImage
                          url={selectedApp.idProofUrl}
                          mediaId={selectedApp.idProofMediaId}
                          isPrivate
                          alt={`${selectedApp.studentName} identity proof`}
                          className="w-full h-full object-contain"
                          fallbackLabel="No ID Proof"
                        />
                      </div>
                    </div>

                    <div className="rounded-xl bg-gray-50 border border-gray-200 p-3">
                      <p className="text-xs font-semibold text-gray-600 mb-2">Marksheet</p>
                      <div className="aspect-[4/5] rounded-lg overflow-hidden bg-white border border-gray-200">
                        <ResolvedImage
                          url={selectedApp.marksheetUrl}
                          mediaId={selectedApp.marksheetMediaId}
                          isPrivate
                          alt={`${selectedApp.studentName} marksheet`}
                          className="w-full h-full object-contain"
                          fallbackLabel="Not Uploaded"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Personal & Academic Details */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-xl p-4">
                    <div>
                      <p className="text-xs text-gray-500">Student Mobile</p>
                      <p className="font-mono text-gray-900">{selectedApp.studentMobile}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">WhatsApp</p>
                      <p className="font-mono text-gray-900">{selectedApp.studentWhatsapp}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">Gender</p>
                      <p className="text-gray-900">{selectedApp.gender}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">Father</p>
                      <p className="text-gray-900">
                        {selectedApp.fatherName} ({selectedApp.fatherMobile})
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">Mother</p>
                      <p className="text-gray-900">
                        {selectedApp.motherName} ({selectedApp.motherMobile})
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">Class & Stream</p>
                      <p className="text-gray-900">
                        {selectedApp.studentClass} · {selectedApp.stream}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">Course & Batch</p>
                      <p className="text-violet-700 font-semibold">
                        {selectedApp.course} · {selectedApp.batch}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">Fee Status</p>
                      <p className="font-mono text-gray-900 tabular-nums">
                        ₹{selectedApp.paidAmount.toLocaleString('en-IN')} / ₹
                        {selectedApp.feeAmount.toLocaleString('en-IN')} ({selectedApp.paymentStatus})
                      </p>
                    </div>
                    <div className="sm:col-span-2 lg:col-span-3">
                      <p className="text-xs text-gray-500">Address</p>
                      <p className="text-gray-800">
                        {selectedApp.address}, Village: {selectedApp.village}, PO:{' '}
                        {selectedApp.postOffice}, Dist: {selectedApp.district}, {selectedApp.state}{' '}
                        - {selectedApp.pinCode}
                      </p>
                    </div>
                  </div>

                  {/* Reject Remarks Box */}
                  {showRejectBox && (
                    <div className="rounded-xl bg-red-50 border border-red-200 p-4 space-y-3">
                      <p className="text-xs font-semibold text-red-700">
                        Rejection Reason (shown on Track Application page)
                      </p>
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="e.g., Unclear identity proof — please resubmit."
                        className="w-full rounded-xl bg-white border border-red-200 px-3 py-2 text-sm text-gray-900 focus:outline-none focus:border-red-400"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleRejectApp(selectedApp)}
                          className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
                        >
                          Confirm Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowRejectBox(false)}
                          className="px-3 py-2 rounded-xl bg-white border border-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Footer Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-gray-200">
                    {selectedApp.status !== 'approved' ? (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleApproveApp(selectedApp)}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold cursor-pointer"
                        >
                          {actionBusy ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-4 h-4" />
                          )}
                          Approve & Generate ID Card
                        </button>
                        {selectedApp.status !== 'rejected' && !showRejectBox && (
                          <button
                            type="button"
                            onClick={() => setShowRejectBox(true)}
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs sm:text-sm font-semibold cursor-pointer"
                          >
                            <XCircle className="w-4 h-4" />
                            Reject
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs font-semibold text-emerald-700">
                        Approved · Student ID: {selectedApp.studentId}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedApp(null)}
                      className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* EDIT APPROVED STUDENT MODAL                                       */}
      {/* ================================================================= */}
      {editingStudent && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setEditingStudent(null)}
        >
          <form
            onSubmit={handleSaveStudentEdit}
            onClick={(e) => e.stopPropagation()}
            className="max-w-xl w-full bg-white border border-gray-200 rounded-2xl shadow-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-gray-200">
              <div>
                <h3 className="font-display text-base font-bold text-gray-900">Edit Student</h3>
                <p className="text-xs font-mono text-violet-700">{editingStudent.studentId}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="p-1.5 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Student Name</label>
                <input
                  type="text"
                  required
                  value={editStudentForm.studentName || ''}
                  onChange={(e) =>
                    setEditStudentForm({ ...editStudentForm, studentName: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Father&apos;s Name
                </label>
                <input
                  type="text"
                  required
                  value={editStudentForm.fatherName || ''}
                  onChange={(e) =>
                    setEditStudentForm({ ...editStudentForm, fatherName: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Mobile</label>
                <input
                  type="text"
                  required
                  value={editStudentForm.studentMobile || ''}
                  onChange={(e) =>
                    setEditStudentForm({ ...editStudentForm, studentMobile: e.target.value })
                  }
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Class</label>
                <select
                  value={editStudentForm.studentClass || 'Class 12'}
                  onChange={(e) =>
                    setEditStudentForm({ ...editStudentForm, studentClass: e.target.value })
                  }
                  className={inputCls}
                >
                  {CLASS_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Course</label>
                <input
                  type="text"
                  value={editStudentForm.course || ''}
                  onChange={(e) =>
                    setEditStudentForm({ ...editStudentForm, course: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Batch</label>
                <select
                  value={editStudentForm.batch || ''}
                  onChange={(e) =>
                    setEditStudentForm({ ...editStudentForm, batch: e.target.value })
                  }
                  className={inputCls}
                >
                  {uniqueBatchNames.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-gray-700 mb-1">Address</label>
                <input
                  type="text"
                  value={editStudentForm.address || ''}
                  onChange={(e) =>
                    setEditStudentForm({ ...editStudentForm, address: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-gray-200">
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actionBusy}
                className="px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
              >
                Save Profile
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* COMPLETE STUDENT RECORD MODAL (GLOBAL SEARCH / STUDENT DETAILS)   */}
      {/* ================================================================= */}
      {inspectedStudent && (
        <CompleteStudentRecordModal
          student={inspectedStudent}
          applications={applications}
          payments={payments}
          attendance={attendance}
          attendanceHolidays={attendanceHolidays}
          batches={batches}
          feeAuditLogs={feeAuditLogs}
          settings={settings}
          adminEmail={user.email || 'admin'}
          onClose={() => setInspectedStudent(null)}
          onOpenIdCard={(stu) => setIdCardStudent(stu)}
          onJumpCollectPayment={(stu) => {
            setPaymentTargetStudentId(stu.studentId);
            setActiveTab('paymentCollection');
          }}
          onToast={showToast}
        />
      )}

      {/* ================================================================= */}
      {/* DIGITAL STUDENT ID CARD MODAL                                     */}
      {/* ================================================================= */}
      {idCardStudent && (
        <DigitalIdCardModal
          student={idCardStudent}
          settings={settings}
          onClose={() => setIdCardStudent(null)}
          onRegenerateCode={isTeacherOnly ? undefined : handleRegenerateCode}
        />
      )}
    </div>
  );
};
