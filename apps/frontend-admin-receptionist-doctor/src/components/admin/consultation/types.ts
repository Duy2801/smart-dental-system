export type ConsultationPackage = {
  id: string;
  minutes: number;
  label: string;
  price: number;
  description: string;
  tag: string | null;
  displayOrder: number;
  isActive: boolean;
  /** Tổng số buổi tư vấn đã đặt theo thời lượng này */
  bookingCount: number;
  /** Số buổi sắp diễn ra */
  upcomingCount: number;
  updatedAt: string;
};

export type ConsultationPackageForm = {
  minutes: string;
  label: string;
  price: string;
  description: string;
  tag: string;
  displayOrder: string;
  isActive: boolean;
};

export type ConsultationDoctor = {
  id: string;
  doctorCode: string;
  fullName: string;
  specialization: string;
  avatarUrl: string | null;
  acceptsVideoConsultation: boolean;
  hasApprovedSchedule: boolean;
  upcomingConsultations: number;
};
