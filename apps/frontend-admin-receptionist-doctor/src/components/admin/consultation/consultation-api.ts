import apiClient from "@/src/lib/api/client";
import type {
  ConsultationDoctor,
  ConsultationPackage,
  ConsultationPackageForm,
} from "./types";

export const consultationQueryKeys = {
  packages: ["admin", "consultation", "packages"] as const,
  doctors: ["admin", "consultation", "doctors"] as const,
};

export async function getConsultationPackages(): Promise<ConsultationPackage[]> {
  const response = await apiClient.get<ConsultationPackage[]>(
    "/consultation/packages",
  );
  return Array.isArray(response.data) ? response.data : [];
}

function toPayload(form: ConsultationPackageForm) {
  return {
    minutes: Number(form.minutes),
    label: form.label.trim(),
    price: Number(form.price),
    description: form.description.trim(),
    tag: form.tag.trim(),
    displayOrder: form.displayOrder === "" ? undefined : Number(form.displayOrder),
    isActive: form.isActive,
  };
}

export async function createConsultationPackage(form: ConsultationPackageForm) {
  await apiClient.post("/consultation/packages", toPayload(form));
}

export async function updateConsultationPackage(
  original: ConsultationPackage,
  form: ConsultationPackageForm,
) {
  const { minutes, ...rest } = toPayload(form);
  // Chỉ gửi số phút khi thật sự đổi: gói đã có lịch đặt bị khoá thời lượng
  await apiClient.patch(`/consultation/packages/${original.id}`, {
    ...rest,
    ...(minutes !== original.minutes ? { minutes } : {}),
  });
}

export async function setPackageActive(id: string, isActive: boolean) {
  await apiClient.patch(`/consultation/packages/${id}`, { isActive });
}

export async function getConsultationDoctors(): Promise<ConsultationDoctor[]> {
  const response = await apiClient.get<ConsultationDoctor[]>(
    "/consultation/doctors",
  );
  return Array.isArray(response.data) ? response.data : [];
}

export async function setDoctorAcceptsConsultation(id: string, accepts: boolean) {
  await apiClient.patch(`/consultation/doctors/${id}`, {
    acceptsVideoConsultation: accepts,
  });
}
