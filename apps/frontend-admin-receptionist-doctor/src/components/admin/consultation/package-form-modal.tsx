"use client";

import { useState } from "react";
import { VideoCamera } from "@phosphor-icons/react";
import {
  AdminButton,
  AdminInput,
  AdminModal,
  AdminSwitch,
  AdminTextarea,
} from "@/src/components/admin/common";
import { formatVND } from "@/src/components/admin/service_pricing/service-pricing-utils";
import type { ConsultationPackage, ConsultationPackageForm } from "./types";

type PackageFormModalProps = {
  initial: ConsultationPackage | null;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (form: ConsultationPackageForm) => void;
};

type FormErrors = Partial<Record<keyof ConsultationPackageForm, string>>;

const MINUTE_OPTIONS = [15, 30, 45, 60, 75, 90, 105, 120];

export function toPackageForm(pkg: ConsultationPackage | null): ConsultationPackageForm {
  if (!pkg) {
    return {
      minutes: "",
      label: "",
      price: "",
      description: "",
      tag: "",
      displayOrder: "",
      isActive: true,
    };
  }
  return {
    minutes: String(pkg.minutes),
    label: pkg.label,
    price: String(pkg.price),
    description: pkg.description,
    tag: pkg.tag ?? "",
    displayOrder: String(pkg.displayOrder),
    isActive: pkg.isActive,
  };
}

export function validatePackageForm(form: ConsultationPackageForm): FormErrors {
  const errors: FormErrors = {};
  const minutes = Number(form.minutes);
  if (!form.minutes) errors.minutes = "Chọn thời lượng";
  else if (!Number.isInteger(minutes) || minutes < 15 || minutes > 120 || minutes % 15 !== 0)
    errors.minutes = "Thời lượng phải là 15, 30, 45... tối đa 120 phút";
  if (!form.label.trim()) errors.label = "Nhập tên gói";
  const price = Number(form.price);
  if (form.price === "") errors.price = "Nhập giá";
  else if (!Number.isFinite(price) || price < 0) errors.price = "Giá không hợp lệ";
  else if (price > 100_000_000) errors.price = "Giá tối đa 100.000.000đ";
  if (!form.description.trim()) errors.description = "Nhập mô tả ngắn cho bệnh nhân";
  if (form.displayOrder !== "" && !/^\d{1,3}$/.test(form.displayOrder))
    errors.displayOrder = "Thứ tự là số từ 0 đến 999";
  return errors;
}

export function PackageFormModal({ initial, submitting, onClose, onSubmit }: PackageFormModalProps) {
  const [form, setForm] = useState<ConsultationPackageForm>(() => toPackageForm(initial));
  const [errors, setErrors] = useState<FormErrors>({});
  // Buổi tư vấn chỉ lưu số phút, nên gói đã có lịch đặt không được đổi thời lượng
  const minutesLocked = Boolean(initial && initial.bookingCount > 0);

  const update = <K extends keyof ConsultationPackageForm>(key: K, value: ConsultationPackageForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const submit = () => {
    const nextErrors = validatePackageForm(form);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length === 0) onSubmit(form);
  };

  const roundedPrice = form.price === "" ? null : Math.round(Number(form.price) / 1000) * 1000;

  return (
    <AdminModal
      title={initial ? "Sửa gói tư vấn" : "Thêm gói tư vấn"}
      description="Giá và thời lượng áp dụng cho các lượt đặt mới. Lịch đã đặt giữ nguyên giá cũ."
      icon={<VideoCamera size={20} weight="duotone" />}
      size="md"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <AdminButton variant="secondary" onClick={onClose} disabled={submitting}>
            Huỷ
          </AdminButton>
          <AdminButton onClick={submit} loading={submitting}>
            {initial ? "Lưu thay đổi" : "Tạo gói"}
          </AdminButton>
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold text-slate-700">
            Thời lượng <span className="text-red-500">*</span>
          </span>
          <select
            value={form.minutes}
            disabled={minutesLocked}
            onChange={(event) => update("minutes", event.target.value)}
            className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50 disabled:text-slate-500"
            aria-invalid={errors.minutes ? true : undefined}
          >
            <option value="">-- Chọn số phút --</option>
            {MINUTE_OPTIONS.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes} phút
              </option>
            ))}
          </select>
          {errors.minutes ? (
            <span className="mt-1 block text-xs text-red-600">{errors.minutes}</span>
          ) : minutesLocked ? (
            <span className="mt-1 block text-xs text-slate-500">
              Đã có {initial?.bookingCount} lượt đặt nên không đổi được thời lượng.
            </span>
          ) : null}
        </label>

        <AdminInput
          label="Giá (VNĐ)"
          type="number"
          inputMode="numeric"
          min={0}
          step={1000}
          required
          value={form.price}
          onChange={(event) => update("price", event.target.value)}
          error={errors.price}
          hint={roundedPrice !== null && !errors.price ? `Hiển thị: ${formatVND(roundedPrice)}` : undefined}
        />

        <div className="sm:col-span-2">
          <AdminInput
            label="Tên gói"
            required
            maxLength={80}
            placeholder="Ví dụ: 30 Phút - Tiêu Chuẩn"
            value={form.label}
            onChange={(event) => update("label", event.target.value)}
            error={errors.label}
          />
        </div>

        <div className="sm:col-span-2">
          <AdminTextarea
            label="Mô tả cho bệnh nhân"
            required
            rows={3}
            maxLength={500}
            placeholder="Gói này phù hợp với nhu cầu nào?"
            value={form.description}
            onChange={(value) => update("description", value)}
            error={errors.description}
          />
        </div>

        <AdminInput
          label="Nhãn nổi bật"
          maxLength={40}
          placeholder="Ví dụ: Phổ biến nhất"
          value={form.tag}
          onChange={(event) => update("tag", event.target.value)}
          hint="Để trống nếu không cần"
        />

        <AdminInput
          label="Thứ tự hiển thị"
          type="number"
          min={0}
          max={999}
          placeholder="Tự động xếp cuối"
          value={form.displayOrder}
          onChange={(event) => update("displayOrder", event.target.value)}
          error={errors.displayOrder}
        />

        <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3 sm:col-span-2">
          <div>
            <p className="text-sm font-semibold text-slate-800">Mở cho bệnh nhân đặt</p>
            <p className="text-xs text-slate-500">Tắt để ẩn gói khỏi trang đặt lịch tư vấn và chatbot.</p>
          </div>
          <AdminSwitch
            checked={form.isActive}
            onChange={(checked) => update("isActive", checked)}
            label="Mở cho bệnh nhân đặt"
          />
        </div>
      </div>
    </AdminModal>
  );
}
