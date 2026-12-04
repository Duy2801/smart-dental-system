"use client";

import { useRef, useState } from "react";
import {
  Image as ImageIcon,
  Trash,
  SpinnerGap,
  UploadSimple,
} from "@phosphor-icons/react";
import axios from "axios";
import apiClient from "@/src/lib/api/client";
import { useAppDialog } from "@/src/providers/app-dialog-provider";

export type RecordImage = {
  id?: string;
  url: string;
  caption?: string | null;
  type?: "xray" | "intraoral" | "other";
  modality?: "PANORAMIC" | "PERIAPICAL" | "BITEWING" | "OTHER";
};

const TYPE_LABEL = {
  xray: "Phim X-quang",
  intraoral: "Trong miệng (Lâm sàng)",
  other: "Ngoài mặt / Khác",
} as const;

type Props = {
  recordId: string;
  value: RecordImage[];
  onChange: (next: RecordImage[]) => void;
  onUploaded?: (detailImages: RecordImage[], updatedAt?: string) => void;
  readOnly?: boolean;
};

const MAX_IMAGES_PER_RECORD = 20;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function MedicalRecordImages({
  recordId,
  value,
  onChange,
  onUploaded,
  readOnly = false,
}: Props) {
  const { showConfirm } = useAppDialog();
  const fileRef = useRef<HTMLInputElement>(null);
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const onFiles = async (fileList: FileList | File[] | null | undefined) => {
    const selectedFiles = fileList ? Array.from(fileList) : [];
    if (selectedFiles.length === 0) return;

    const remainingSlots = MAX_IMAGES_PER_RECORD - value.length;
    if (remainingSlots <= 0) {
      setErr(`Mỗi hồ sơ lưu tối đa ${MAX_IMAGES_PER_RECORD} ảnh.`);
      if (fileRef.current) fileRef.current.value = "";
      return;
    }

    const errors: string[] = [];
    const validFiles: File[] = [];

    for (const file of selectedFiles) {
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        errors.push(`${file.name}: chỉ hỗ trợ ảnh JPG, PNG hoặc WEBP.`);
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        errors.push(`${file.name}: dung lượng vượt quá 3MB.`);
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) {
      setErr(
        selectedFiles.length === 1
          ? !ALLOWED_IMAGE_TYPES.has(selectedFiles[0].type)
            ? "Chỉ chọn file ảnh JPG, PNG hoặc WEBP."
            : "Dung lượng ảnh tối đa 3MB."
          : errors.join(" "),
      );
      if (fileRef.current) fileRef.current.value = "";
      return;
    }

    const filesToUpload = validFiles.slice(0, remainingSlots);
    if (validFiles.length > remainingSlots) {
      errors.push(
        `Chỉ tải thêm tối đa ${remainingSlots} ảnh (giới hạn ${MAX_IMAGES_PER_RECORD} ảnh/hồ sơ).`,
      );
    }

    const trimmedCaption = caption.trim();
    let uploadedCount = 0;

    setBusy(true);
    setErr(null);
    setUploadProgress(
      filesToUpload.length > 1
        ? { current: 1, total: filesToUpload.length }
        : null,
    );

    try {
      // Tải tuần tự từng ảnh để khớp cơ chế kiểm tra đồng thời (updatedAt) của backend
      for (let idx = 0; idx < filesToUpload.length; idx++) {
        const file = filesToUpload[idx];
        if (filesToUpload.length > 1) {
          setUploadProgress({ current: idx + 1, total: filesToUpload.length });
        }

        try {
          const form = new FormData();
          form.append("file", file);
          if (trimmedCaption) form.append("caption", trimmedCaption);
          form.append("type", "xray");
          form.append("modality", "PANORAMIC");

          const res = await apiClient.post<{
            images: RecordImage[];
            updatedAt?: string;
          }>(`/medical-records/${recordId}/images`, form, {
            headers: { "Content-Type": "multipart/form-data" },
            timeout: 60_000,
            transformRequest: [
              (data, headers) => {
                // Axios tự gắn boundary khi data là FormData
                if (typeof FormData !== "undefined" && data instanceof FormData) {
                  if (headers && typeof headers === "object") {
                    delete (headers as Record<string, unknown>)["Content-Type"];
                  }
                }
                return data;
              },
            ],
          });

          const images = res.data.images ?? [];
          onChange(images);
          onUploaded?.(images, res.data.updatedAt);
          uploadedCount += 1;
        } catch (e) {
          const status = axios.isAxiosError(e) ? e.response?.status : null;
          const msg = axios.isAxiosError(e)
            ? Array.isArray(e.response?.data?.message)
              ? e.response?.data?.message[0]
              : e.response?.data?.message
            : null;
          if (status === 404) {
            errors.push("Không tìm thấy hồ sơ. F5 tải lại danh sách rồi thử lại.");
            break;
          }
          const detail = typeof msg === "string" ? msg : "Tải ảnh lên thất bại.";
          errors.push(
            filesToUpload.length > 1 ? `${file.name}: ${detail}` : detail,
          );
        }
      }

      if (uploadedCount > 0) {
        setCaption("");
      }
      if (errors.length > 0) {
        setErr(errors.join(" "));
      }
    } finally {
      setBusy(false);
      setUploadProgress(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. UPLOAD CONTROLS BAR (CHỈ CHỌN FILE) */}
      {!readOnly && (
        <div className="rounded-2xl border border-border bg-slate-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* Caption Input */}
            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Nhập chú thích ảnh (VD: Răng 46 trước khi trám, Panorama ngày 24/08)..."
              className="flex-1 min-w-[200px] rounded-xl border border-border bg-white px-3.5 py-2.5 text-xs outline-none focus:border-brand focus:ring-1 focus:ring-brand shadow-2xs"
            />

            {/* Upload Button */}
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-brand-dark active:scale-[0.98] disabled:opacity-60 cursor-pointer shrink-0"
            >
              {busy ? (
                <SpinnerGap size={15} className="animate-spin" />
              ) : (
                <UploadSimple size={15} weight="bold" />
              )}
              {busy
                ? uploadProgress
                  ? `Đang tải ảnh lên (${uploadProgress.current}/${uploadProgress.total})...`
                  : "Đang tải ảnh lên..."
                : "Chọn file ảnh từ máy tính"}
            </button>

            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => void onFiles(e.target.files)}
            />
          </div>

          {err && <p className="text-xs font-medium text-red-600">{err}</p>}
          <p className="text-[11px] text-muted-foreground">
            Chỉ hỗ trợ phim X-quang Panorama (JPG, PNG, WEBP; tối đa 3MB/ảnh, có thể chọn nhiều ảnh cùng lúc).
            Ảnh sẽ được lưu tự động vào bệnh án.
          </p>
        </div>
      )}

      {/* 2. GALLERY LIST */}
      {value.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-white py-14 text-center">
          <ImageIcon
            size={40}
            className="mb-2 text-slate-300"
            weight="duotone"
          />
          <p className="text-sm font-semibold text-slate-800">
            Chưa có ảnh nào được lưu cho bệnh án này
          </p>
          <p className="text-xs text-muted-foreground mt-1 max-w-sm">
            Chọn file ảnh từ máy tính để đính kèm phim X-quang Panorama.
          </p>
        </div>
      ) : (
        <ul className="grid gap-3.5 sm:grid-cols-2">
          {value.map((img, i) => (
            <li
              key={`${img.url.slice(0, 48)}-${i}`}
              className="overflow-hidden rounded-2xl border border-border bg-white shadow-xs transition hover:shadow-sm"
            >
              <div className="relative aspect-16/10 w-full overflow-hidden bg-slate-950">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={img.url}
                  alt={img.caption || `Ảnh ${i + 1}`}
                  className="h-full w-full object-contain"
                />
                <span className="absolute top-2.5 left-2.5 rounded-md bg-slate-900/80 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur-xs border border-white/10">
                  {TYPE_LABEL[img.type ?? "other"]}
                  {img.type === "xray" && img.modality
                    ? ` · ${img.modality}`
                    : ""}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-bold text-slate-900">
                    {img.caption || "Không có chú thích"}
                  </p>
                </div>
                {!readOnly && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        const name = img.caption
                          ? `"${img.caption}"`
                          : `ảnh #${i + 1}`;
                        const confirmed = await showConfirm({
                          title: "Xóa hình ảnh?",
                          description: `Bạn có chắc muốn xóa ${name} khỏi hồ sơ không?`,
                          confirmLabel: "Xóa ảnh",
                          tone: "danger",
                        });
                        if (confirmed) {
                          onChange(value.filter((_, j) => j !== i));
                        }
                      }}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 transition cursor-pointer"
                      aria-label="Xóa ảnh"
                    >
                      <Trash size={15} />
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
