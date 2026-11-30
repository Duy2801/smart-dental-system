"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PencilSimple, Plus, Stethoscope, VideoCamera, Warning } from "@phosphor-icons/react";
import {
  AdminAlert,
  AdminButton,
  AdminCard,
  AdminConfirmModal,
  AdminEmptyState,
  AdminIconButton,
  AdminSwitch,
  AdminTable,
  AdminTd,
  AdminTh,
  SkeletonRows,
  StatusBadge,
  showAdminToast,
} from "@/src/components/admin/common";
import { formatVND } from "@/src/components/admin/service_pricing/service-pricing-utils";
import { getApiErrorMessage } from "@/src/lib/utils/api-error";
import {
  consultationQueryKeys,
  createConsultationPackage,
  getConsultationDoctors,
  getConsultationPackages,
  setDoctorAcceptsConsultation,
  setPackageActive,
  updateConsultationPackage,
} from "./consultation-api";
import { PackageFormModal } from "./package-form-modal";
import type { ConsultationDoctor, ConsultationPackage, ConsultationPackageForm } from "./types";

/** Chữ cái đầu của tên (bỏ học hàm "ThS.BS.", "BS."): "ThS.BS. Lê Hoàng Nam" -> "N" */
function initialOf(fullName: string) {
  const words = fullName.trim().split(/\s+/).filter((word) => !word.includes("."));
  return (words.at(-1) ?? fullName.trim()).charAt(0).toUpperCase() || "?";
}

export function ConsultationSettingsPanel() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<{ pkg: ConsultationPackage | null } | null>(null);
  const [doctorTarget, setDoctorTarget] = useState<ConsultationDoctor | null>(null);

  const packagesQuery = useQuery({
    queryKey: consultationQueryKeys.packages,
    queryFn: getConsultationPackages,
  });
  const doctorsQuery = useQuery({
    queryKey: consultationQueryKeys.doctors,
    queryFn: getConsultationDoctors,
  });
  const packages = packagesQuery.data ?? [];
  const doctors = doctorsQuery.data ?? [];
  const activeCount = packages.filter((pkg) => pkg.isActive).length;
  const acceptingCount = doctors.filter(
    (doctor) => doctor.acceptsVideoConsultation && doctor.hasApprovedSchedule,
  ).length;

  const refreshPackages = () =>
    queryClient.invalidateQueries({ queryKey: consultationQueryKeys.packages });
  const refreshDoctors = () =>
    queryClient.invalidateQueries({ queryKey: consultationQueryKeys.doctors });

  const saveMutation = useMutation({
    mutationFn: async ({ form, original }: { form: ConsultationPackageForm; original: ConsultationPackage | null }) =>
      original ? updateConsultationPackage(original, form) : createConsultationPackage(form),
    onSuccess: async (_data, { original }) => {
      setModal(null);
      setError(null);
      showAdminToast(original ? "Đã cập nhật gói tư vấn" : "Đã thêm gói tư vấn");
      await refreshPackages();
    },
    onError: (err) => setError(getApiErrorMessage(err, "Không lưu được gói tư vấn.")),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ pkg, isActive }: { pkg: ConsultationPackage; isActive: boolean }) =>
      setPackageActive(pkg.id, isActive),
    onSuccess: async (_data, { isActive }) => {
      setError(null);
      showAdminToast(isActive ? "Đã mở gói cho bệnh nhân đặt" : "Đã tạm ẩn gói");
      await refreshPackages();
    },
    onError: (err) => setError(getApiErrorMessage(err, "Không đổi được trạng thái gói.")),
  });

  const doctorMutation = useMutation({
    mutationFn: ({ doctor, accepts }: { doctor: ConsultationDoctor; accepts: boolean }) =>
      setDoctorAcceptsConsultation(doctor.id, accepts),
    onSuccess: async (_data, { doctor, accepts }) => {
      setDoctorTarget(null);
      setError(null);
      showAdminToast(
        accepts
          ? `${doctor.fullName} đã nhận tư vấn online`
          : `${doctor.fullName} đã ngừng nhận tư vấn online`,
      );
      await refreshDoctors();
    },
    onError: (err) => setError(getApiErrorMessage(err, "Không cập nhật được bác sĩ.")),
  });

  const handleDoctorToggle = (doctor: ConsultationDoctor, accepts: boolean) => {
    // Tắt bác sĩ đang có lịch sắp tới: hỏi lại vì bệnh nhân sẽ không đặt mới được
    if (!accepts && doctor.upcomingConsultations > 0) {
      setDoctorTarget(doctor);
      return;
    }
    doctorMutation.mutate({ doctor, accepts });
  };

  return (
    <div className="space-y-6">
      <AdminAlert message={error} />

      <AdminCard
        title="Gói tư vấn online"
        description={`Thời lượng và giá bệnh nhân chọn khi đặt tư vấn video · ${activeCount}/${packages.length} gói đang mở`}
        icon={<VideoCamera size={18} weight="duotone" />}
        action={
          <AdminButton size="sm" onClick={() => setModal({ pkg: null })}>
            <Plus size={14} weight="bold" />
            Thêm gói
          </AdminButton>
        }
        bodyClassName="p-0"
      >
        {packagesQuery.isLoading ? (
          <div className="p-5">
            <SkeletonRows />
          </div>
        ) : packagesQuery.isError ? (
          <div className="p-5">
            <AdminAlert message="Không tải được danh sách gói tư vấn." />
          </div>
        ) : packages.length === 0 ? (
          <AdminEmptyState
            icon={<VideoCamera size={24} weight="duotone" />}
            title="Chưa có gói tư vấn nào"
            description="Thêm ít nhất 1 gói để bệnh nhân đặt được lịch tư vấn video."
          />
        ) : (
          <AdminTable>
            <thead>
              <tr>
                <AdminTh>Gói</AdminTh>
                <AdminTh>Thời lượng</AdminTh>
                <AdminTh className="text-right">Giá</AdminTh>
                <AdminTh className="text-center">Lượt đặt</AdminTh>
                <AdminTh className="text-center">Mở đặt</AdminTh>
                <AdminTh className="text-right">Thao tác</AdminTh>
              </tr>
            </thead>
            <tbody>
              {packages.map((pkg) => (
                <tr key={pkg.id} className={pkg.isActive ? "" : "bg-slate-50/60"}>
                  <AdminTd className="min-w-60">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={pkg.isActive ? "font-semibold text-slate-900" : "font-semibold text-slate-400"}>
                        {pkg.label}
                      </span>
                      {pkg.tag ? <StatusBadge label={pkg.tag} variant="brand" /> : null}
                      {!pkg.isActive ? <StatusBadge label="Đang ẩn" /> : null}
                    </div>
                    <p className="mt-0.5 line-clamp-2 max-w-md text-xs text-slate-500">{pkg.description}</p>
                  </AdminTd>
                  <AdminTd className="whitespace-nowrap">{pkg.minutes} phút</AdminTd>
                  <AdminTd className="whitespace-nowrap text-right font-semibold text-slate-900">
                    {formatVND(pkg.price)}
                  </AdminTd>
                  <AdminTd className="whitespace-nowrap text-center">
                    <span className="font-semibold">{pkg.bookingCount}</span>
                    {pkg.upcomingCount > 0 ? (
                      <span className="block text-[11px] text-slate-500">{pkg.upcomingCount} sắp tới</span>
                    ) : null}
                  </AdminTd>
                  <AdminTd className="text-center">
                    <AdminSwitch
                      checked={pkg.isActive}
                      disabled={toggleMutation.isPending || (pkg.isActive && activeCount <= 1)}
                      onChange={(checked) => toggleMutation.mutate({ pkg, isActive: checked })}
                      label={`Mở đặt gói ${pkg.label}`}
                    />
                  </AdminTd>
                  <AdminTd className="text-right">
                    <AdminIconButton
                      label={`Sửa gói ${pkg.label}`}
                      onClick={() => setModal({ pkg })}
                    >
                      <PencilSimple size={16} />
                    </AdminIconButton>
                  </AdminTd>
                </tr>
              ))}
            </tbody>
          </AdminTable>
        )}
        <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
          Đổi giá chỉ áp dụng cho lượt đặt mới, lịch đã đặt giữ nguyên số tiền. Phải luôn còn ít nhất 1 gói đang mở.
        </p>
      </AdminCard>

      <AdminCard
        title="Bác sĩ nhận tư vấn online"
        description={`${acceptingCount} bác sĩ đang hiện trên trang đặt tư vấn của bệnh nhân`}
        icon={<Stethoscope size={18} weight="duotone" />}
        bodyClassName="p-0"
      >
        {doctorsQuery.isLoading ? (
          <div className="p-5">
            <SkeletonRows />
          </div>
        ) : doctorsQuery.isError ? (
          <div className="p-5">
            <AdminAlert message="Không tải được danh sách bác sĩ." />
          </div>
        ) : doctors.length === 0 ? (
          <AdminEmptyState title="Chưa có bác sĩ đang hoạt động" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {doctors.map((doctor) => (
              <li key={doctor.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  {doctor.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- ảnh đại diện từ Cloudinary
                    <img
                      src={doctor.avatarUrl}
                      alt=""
                      className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-slate-200"
                    />
                  ) : (
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-light text-sm font-bold text-brand">
                      {initialOf(doctor.fullName)}
                    </span>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{doctor.fullName}</p>
                    <p className="truncate text-xs text-slate-500">
                      {doctor.doctorCode} · {doctor.specialization}
                      {doctor.upcomingConsultations > 0
                        ? ` · ${doctor.upcomingConsultations} buổi tư vấn sắp tới`
                        : ""}
                    </p>
                    {!doctor.hasApprovedSchedule ? (
                      <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                        <Warning size={12} weight="fill" />
                        Chưa có lịch làm việc được duyệt nên chưa hiện cho bệnh nhân
                      </p>
                    ) : null}
                  </div>
                </div>
                <AdminSwitch
                  checked={doctor.acceptsVideoConsultation}
                  disabled={doctorMutation.isPending}
                  onChange={(checked) => handleDoctorToggle(doctor, checked)}
                  label={`${doctor.fullName} nhận tư vấn online`}
                />
              </li>
            ))}
          </ul>
        )}
      </AdminCard>

      {modal ? (
        <PackageFormModal
          initial={modal.pkg}
          submitting={saveMutation.isPending}
          onClose={() => setModal(null)}
          onSubmit={(form) => saveMutation.mutate({ form, original: modal.pkg })}
        />
      ) : null}

      <AdminConfirmModal
        isOpen={Boolean(doctorTarget)}
        title="Ngừng nhận tư vấn online?"
        description={
          doctorTarget
            ? `${doctorTarget.fullName} còn ${doctorTarget.upcomingConsultations} buổi tư vấn sắp tới. Các buổi này vẫn giữ nguyên, chỉ là bệnh nhân không đặt mới với bác sĩ này được nữa.`
            : ""
        }
        confirmText="Ngừng nhận"
        variant="warning"
        isLoading={doctorMutation.isPending}
        onClose={() => setDoctorTarget(null)}
        onConfirm={() => {
          if (doctorTarget) doctorMutation.mutate({ doctor: doctorTarget, accepts: false });
        }}
      />
    </div>
  );
}
