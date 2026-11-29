export type StudentClass = 'Class 10' | 'Class 11' | 'Class 12' | 'Other';
export type StudentStream = 'Science' | 'PCM' | 'PCB' | 'Other';
export type Gender = 'Male' | 'Female' | 'Other';
export type ApplicationStatus = 'pending' | 'approved' | 'rejected';
export type PaymentStatus = 'PENDING' | 'PARTIAL' | 'PAID';
export type StudentStatus = 'active' | 'suspended';
export type PaymentMethod = 'Cash' | 'UPI' | 'Bank Transfer' | 'Card' | 'Cheque' | 'Other';
export type NoticeCategory = 'Admission' | 'Exam' | 'Schedule' | 'General';
export type ScanStatusResult = 'VALID' | 'PENDING' | 'INVALID';
export type AdmissionStage =
  | 'Application Submitted'
  | 'Under Review'
  | 'Approved'
  | 'Rejected'
  | 'Student ID Generated';
export type AttendanceStatus = 'Present' | 'Absent';
export type AttendanceSource = 'qr' | 'manual';
export type HolidayDayType = 'Holiday' | 'NotScheduled';
export type CalendarDayStatus = 'Present' | 'Absent' | 'Holiday' | 'NotScheduled' | 'Upcoming';


export interface TimestampLike {
  toDate?: () => Date;
  seconds?: number;
  nanoseconds?: number;
}

export interface TrackingIndexEntry {
  applicationNumber: string;
  course: string;
  admissionStage: AdmissionStage;
  hasStudentId: boolean;
}

export interface TrackingIndexDoc {
  id: string;
  lookupType: 'id' | 'mobile';
  maskedMobile: string;
  mobileHash: string;
  entries: TrackingIndexEntry[];
  updatedAt: TimestampLike | null;
}

export interface StudentTrackingProfile {
  id: string;
  applicationNumber: string;
  studentId?: string;
  studentName: string;
  fatherName: string;
  studentClass: string;
  course: string;
  batch: string;
  academicSession: string;
  status: ApplicationStatus;
  admissionStage: AdmissionStage;
  studentStatus?: '' | StudentStatus;
  feeAmount: number;
  paidAmount: number;
  paymentStatus: PaymentStatus;
  securityCode?: string;
  qrToken?: string;
  photoUrl?: string;
  photoDataUrl?: string;
  remarks?: string;
  submittedAt: TimestampLike | null;
  updatedAt: TimestampLike | null;
}

export interface AdmissionApplication {
  id: string;
  applicationNumber: string;
  trackingKey: string;
  studentName: string;
  studentMobile: string;
  studentWhatsapp: string;
  fatherName: string;
  fatherMobile: string;
  motherName: string;
  motherMobile: string;
  dob?: string;
  gender: Gender;
  address: string;
  village: string;
  postOffice: string;
  district: string;
  state: string;
  pinCode: string;
  studentClass: StudentClass;
  stream: StudentStream;
  course: string;
  batch: string;
  photoUrl?: string;
  photoMediaId?: string;
  idProofUrl?: string;
  idProofMediaId?: string;
  marksheetUrl?: string;
  marksheetMediaId?: string;
  feeAmount: number;
  paidAmount: number;
  paymentStatus: PaymentStatus;
  status: ApplicationStatus;
  declarationAccepted: boolean;
  studentId?: string;
  remarks?: string;
  submittedAt: TimestampLike | null;
  updatedAt: TimestampLike | null;
}

export interface ApplicationStatusLookup {
  id: string;
  applicationNumber: string;
  studentName: string;
  course: string;
  batch: string;
  studentClass: string;
  status: ApplicationStatus;
  paymentStatus: PaymentStatus;
  feeAmount: number;
  paidAmount: number;
  studentId?: string;
  remarks?: string;
  submittedAt: TimestampLike | null;
  updatedAt: TimestampLike | null;
}

export interface StudentRecord {
  id: string;
  studentId: string;
  applicationId: string;
  applicationNumber: string;
  securityCode: string;
  qrToken: string;
  studentName: string;
  studentMobile: string;
  studentWhatsapp?: string;
  fatherName: string;
  fatherMobile?: string;
  motherName?: string;
  motherMobile?: string;
  dob?: string;
  gender?: Gender;
  address?: string;
  village?: string;
  postOffice?: string;
  district?: string;
  state?: string;
  pinCode?: string;
  studentClass: string;
  stream?: string;
  course: string;
  batch: string;
  photoUrl?: string;
  photoMediaId?: string;
  idProofUrl?: string;
  idProofMediaId?: string;
  marksheetUrl?: string;
  marksheetMediaId?: string;
  feeAmount: number;
  paidAmount: number;
  paymentStatus: PaymentStatus;
  status: StudentStatus;
  academicSession: string;
  approvedAt: TimestampLike | null;
  approvedBy?: string;
  updatedAt: TimestampLike | null;
}

export interface BatchItem {
  id: string;
  name: string;
  timing: string;
  className?: string;
  courseName?: string;
  capacity?: number;
  feeOverride?: number | null;
  teacherName?: string;
  teacherEmail?: string;
  teacherId?: string;
  description?: string;
  bannerUrl?: string;
  bannerMediaId?: string;
  archived?: boolean;
  scheduledDays?: number[]; // 0=Sun..6=Sat
  scheduleStartDate?: string; // YYYY-MM-DD
  instagramUrl?: string;
  telegramUrl?: string;
  whatsappUrl?: string;
  socialLinksActive?: boolean;
  logoUrl?: string;
  logoMediaId?: string;
  active: boolean;
  order: number;
  updatedAt?: TimestampLike | null;
}

export interface CourseItem {
  id: string;
  title: string;
  category?: string;
  targetClass?: string;
  description?: string;
  duration?: string;
  feeAmount: number;
  active: boolean;
  order: number;
  updatedAt?: TimestampLike | null;
}

export interface FeeRule {
  id: string;
  label: string;
  studentClass?: string;
  course?: string;
  batch?: string;
  amount: number;
  active: boolean;
  updatedAt?: TimestampLike | null;
}

export interface PaymentRecord {
  id: string;
  receiptNumber: string;
  studentId?: string;
  applicationId?: string;
  studentName: string;
  studentClass?: string;
  course?: string;
  batch?: string;
  amount: number;
  previousPaid?: number;
  updatedPaid?: number;
  remainingBalance?: number;
  paymentDate?: string; // YYYY-MM-DD
  method: PaymentMethod;
  referenceNo?: string;
  notes?: string;
  recordedBy: string;
  paidAt: TimestampLike | null;
}

export interface TeacherRecord {
  id: string;
  uid?: string;
  name: string;
  email: string;
  phone?: string;
  specialization?: string;
  assignedBatchIds: string[];
  canCollectFees?: boolean;
  active: boolean;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface FeeAuditLog {
  id: string;
  logId: string;
  studentId: string;
  studentName: string;
  previousFee: number;
  newFee: number;
  reason: string;
  modifiedBy: string;
  modifiedAt: TimestampLike | null;
}

export type UserAccessRole = 'admin' | 'teacher' | 'none';

export type BannerApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface TeacherBannerItem {
  id: string;
  teacherEmail: string;
  title: string;
  description?: string;
  className: string;
  batchId?: string;
  batchName: string;
  batchTiming?: string;
  whatsappUrl?: string;
  telegramUrl?: string;
  imageUrl?: string;
  mediaId?: string;
  status: BannerApprovalStatus;
  active: boolean;
  order: number;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface BannerItem {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  announcement?: string;
  ctaLabel?: string;
  ctaTarget?: string;
  imageUrl?: string;
  mediaId?: string;
  order: number;
  active: boolean;
  updatedAt?: TimestampLike | null;
}

export interface GalleryItem {
  id: string;
  title: string;
  category: string;
  imageUrl?: string;
  mediaId?: string;
  active: boolean;
  createdAt?: TimestampLike | null;
}

export interface NoticeItem {
  id: string;
  title: string;
  content: string;
  category: NoticeCategory;
  pinned: boolean;
  active: boolean;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface ScanHistoryEntry {
  id: string;
  scannedCode: string;
  studentId?: string;
  studentName?: string;
  statusResult: ScanStatusResult;
  reason?: string;
  scannedBy: string;
  scannedAt: TimestampLike | null;
}

export interface InstituteSettings {
  id: string;
  instituteName: string;
  teacherName: string;
  tagline: string;
  academicSession: string;
  defaultFee: number;
  admissionsOpen: boolean;
  admissionHeadline: string;
  phone: string;
  whatsappNumber: string;
  email: string;
  address: string;
  signatureText: string;
  attendanceExitTracking?: boolean;
  bannerSliderIntervalSec?: number;
  bannerAutoSlide?: boolean;
  teacherPhotoUrl?: string;
  teacherPhotoMediaId?: string;
  teacherPhotoOriginalUrl?: string;
  teacherPhotoOriginalMediaId?: string;
  teacherPhotoIsCutout?: boolean;
  teacherDesignation?: string;
  teacherBio?: string;
  teacherExperience?: string;
  teacherSpecialization?: string;
  teacherContactNumber?: string;
  teacherWhatsappNumber?: string;
  teacherEmail?: string;
  idCardMotivationalMessage?: string;
  instagramUrl?: string;
  telegramChannelUrl?: string;
  telegramGroupUrl?: string;
  whatsappCommunityUrl?: string;
  socialLinksActive?: boolean;
  mainLogoUrl?: string;
  mainLogoMediaId?: string;
  appLogoUrl?: string;
  appLogoMediaId?: string;
  faviconUrl?: string;
  faviconMediaId?: string;
  updatedAt?: TimestampLike | null;
}

export interface AdminUserRecord {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  role: 'owner' | 'admin';
  createdAt?: TimestampLike | null;
}

export interface AttendanceRecord {
  id: string;
  attendanceId: string;
  studentId: string;
  studentName: string;
  batchId: string;
  batchTiming?: string;
  class: string;
  course: string;
  attendanceDate: string; // YYYY-MM-DD in Asia/Kolkata
  entryTime?: TimestampLike | null;
  exitTime?: TimestampLike | null;
  attendanceStatus: AttendanceStatus;
  source: AttendanceSource;
  recordedBy: string;
  lastModifiedBy?: string;
  correctionReason?: string;
  createdAt: TimestampLike | null;
  updatedAt: TimestampLike | null;
}

export interface AttendanceAuditLog {
  id: string;
  logId: string;
  attendanceId: string;
  studentId: string;
  studentName: string;
  batchId: string;
  attendanceDate: string;
  previousStatus: AttendanceStatus | 'None';
  newStatus: AttendanceStatus;
  reason: string;
  modifiedBy: string;
  modifiedAt: TimestampLike | null;
}

export interface AttendanceHoliday {
  id: string;
  date: string; // YYYY-MM-DD
  title: string;
  batchId: string; // 'ALL' or specific batchId
  dayType: HolidayDayType;
  createdBy: string;
  createdAt: TimestampLike | null;
}

export interface StudentAttendanceDayEntry {
  status: AttendanceStatus;
  entryTimeMs?: number | null;
  exitTimeMs?: number | null;
  batchTiming?: string;
}

export interface StudentAttendancePublicDoc {
  id: string;
  studentId: string;
  year: number;
  batchId: string;
  batchTiming: string;
  enrolledDate?: string;
  scheduledDays: number[];
  records: Record<string, StudentAttendanceDayEntry>;
  updatedAt: TimestampLike | null;
}

export interface AttendanceLookupEntry {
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
  /** Internal client-only fallback for pre-backfill legacy attpub_ ledgers (never persisted to Firestore). */
  _legacyMobile?: string;
}

export interface AttendanceLookupIndexDoc {
  id: string;
  lookupType: 'id' | 'mobile';
  entries: AttendanceLookupEntry[];
  updatedAt: TimestampLike | null;
}

export type PublicView = 'home' | 'apply' | 'track' | 'attendance' | 'admin';

export type AdminTab =
  | 'overview'
  | 'batches'
  | 'teachers'
  | 'searchStudent'
  | 'paymentCollection'
  | 'teacherBanners'
  | 'applications'
  | 'students'
  | 'attendance'
  | 'scanner'
  | 'fees'
  | 'pendingFees'
  | 'banners'
  | 'social'
  | 'gallery'
  | 'notices'
  | 'storage'
  | 'systemHealth'
  | 'settings';

export type HealthComponentStatus = 'healthy' | 'degraded' | 'error' | 'idle' | 'active';

export interface SystemHealthErrorEntry {
  id: string;
  timestampIso: string;
  component: string;
  code: string;
  message: string;
  statusCode?: number;
}

export interface SystemHealthLastAttendance {
  type: 'ENTRY' | 'EXIT';
  studentId: string;
  studentName: string;
  batchTiming: string;
  attendanceDate: string;
  timestampIso: string;
  recordedBy: string;
}

export interface SystemHealthSnapshot {
  ok: boolean;
  checkedAtIso: string;
  serverUptimeSeconds: number;
  projectId: string;
  databaseId: string;
  firebaseConnection: {
    status: HealthComponentStatus;
    configured: boolean;
    message: string;
  };
  firestoreStatus: {
    status: HealthComponentStatus;
    reachable: boolean;
    latencyMs: number | null;
    message: string;
  };
  studentSearchApi: {
    status: HealthComponentStatus;
    totalRequests: number;
    successCount: number;
    errorCount: number;
    rateLimitedCount: number;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
    lastErrorMessage: string;
  };
  qrScanner: {
    status: HealthComponentStatus;
    lastActiveAt: string | null;
    lastCameraFacing: string;
    lastErrorMessage: string;
  };
  entryApi: {
    status: HealthComponentStatus;
    totalCount: number;
    successCount: number;
    errorCount: number;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
    lastErrorMessage: string;
  };
  exitApi: {
    status: HealthComponentStatus;
    totalCount: number;
    successCount: number;
    errorCount: number;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
    lastErrorMessage: string;
  };
  rateLimiter: {
    mode: string;
    windowSeconds: number;
    maxSearchPerWindow: number;
    activeBuckets: number;
  };
  lastSuccessfulAttendance: SystemHealthLastAttendance | null;
  recentErrors: SystemHealthErrorEntry[];
}

export type StorageCategory =
  | 'Student Photos'
  | 'Admission Documents'
  | 'Student ID Cards'
  | 'Payment Receipts'
  | 'Batch Banners'
  | 'Gallery Images'
  | 'Other Files';

export type StorageFileSource = 'cloud_storage' | 'firestore_private_media' | 'firestore_public_media';

export interface StorageFileItem {
  id: string;
  source: StorageFileSource;
  storagePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAtIso: string | null;
  category: StorageCategory;
  associatedStudentId: string;
  associatedApplicationNumber: string;
  associatedLabel: string;
  isUnused: boolean;
  isProtectedRecord: boolean;
  previewDataUrl?: string;
}

export interface StorageCategoryStat {
  category: StorageCategory;
  fileCount: number;
  sizeBytes: number;
  percentage: number;
}

export interface FirestoreCollectionStat {
  collectionName: string;
  label: string;
  documentCount: number | null;
  measuredBytes: number | null;
  error?: string;
}

export interface StorageMetricsSnapshot {
  id: string;
  dateYmd: string;
  cloudStorageBytes: number;
  cloudStorageFiles: number;
  firestoreMediaBytes: number;
  firestoreMediaFiles: number;
  totalMediaBytes: number;
  totalMediaFiles: number;
  totalFirestoreDocs: number;
  recordedAtIso: string;
}

export interface CloudMonitoringResponse {
  ok: boolean;
  projectId: string;
  databaseId: string;
  storageBucket: string;
  syncedAt: string;
  verifiedCapacityBytes: number | null;
  capacitySource: string | null;
  cloudMonitoringAvailable: boolean;
  cloudMonitoringReason: string;
  requiredSetup: string[];
  firestoreOps: {
    reads24h: number | null;
    writes24h: number | null;
    deletes24h: number | null;
    reads30d: number | null;
    writes30d: number | null;
    deletes30d: number | null;
    dailyReads: Array<{ date: string; value: number }>;
    dailyWrites: Array<{ date: string; value: number }>;
    dailyDeletes: Array<{ date: string; value: number }>;
  } | null;
  gcsMetrics: {
    totalBytes: number | null;
    objectCount: number | null;
    dailyBytes: Array<{ date: string; value: number }>;
  } | null;
}

export interface LiveStorageAuditResult {
  syncedAtIso: string;
  projectId: string;
  databaseId: string;
  storageBucket: string;
  cloudStorageStatus: 'connected' | 'unavailable';
  cloudStorageError: string;
  cloudStorageTotalBytes: number;
  cloudStorageFileCount: number;
  firestoreMediaTotalBytes: number;
  firestoreMediaFileCount: number;
  combinedMediaBytes: number;
  combinedMediaFiles: number;
  verifiedCapacityBytes: number | null;
  capacitySource: string | null;
  categoryStats: StorageCategoryStat[];
  files: StorageFileItem[];
  unusedFileCount: number;
  unusedBytes: number;
  firestoreCollections: FirestoreCollectionStat[];
  totalFirestoreDocuments: number;
  measuredFirestoreBytes: number;
  snapshots: StorageMetricsSnapshot[];
  cloudMonitoring: CloudMonitoringResponse | null;
  cloudMonitoringFetchError: string;
}


