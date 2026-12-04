"use client";

import { useCallback, useEffect, useState } from "react";
import {
  useCancelConsultationMutation,
  useMyConsultationsQuery,
} from "../hooks/useConsultationQueries";
import { WarningCircle } from "@phosphor-icons/react";
import { useSocket } from "@/service/ws/useSocket";
import type { PatientConsultationItem } from "../types";
import { ConsultationPaymentModal } from "./ConsultationPaymentModal";
import { VideoConsultationRoomModal } from "./VideoConsultationRoomModal";
import { RefundRequestModal } from "./RefundRequestModal";
import { ConsultationDetailModal } from "./ConsultationDetailModal";
import { RescheduleConsultationModal } from "./RescheduleConsultationModal";
import { canShowConsultationReschedule } from "../reschedulePolicy";

// Giá trị chờ của yêu cầu hoàn tiền do hệ thống tự tạo (khớp REFUND_BANK_PLACEHOLDER ở backend)
const REFUND_PLACEHOLDER_ACCOUNTS = new Set(["Chờ cập nhật", "Tự động hoàn tiền"]);

interface MyConsultationsListProps {
  onBookNew: () => void;
}

export function MyConsultationsList({ onBookNew }: MyConsultationsListProps) {
  const { isConnected } = useSocket();
  const {
    data: myConsultations = [],
    isLoading,
    refetch,
  } = useMyConsultationsQuery({ enableFallbackPolling: !isConnected });
  const cancelMutation = useCancelConsultationMutation();
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);
  const [selectedForPayment, setSelectedForPayment] =
    useState<PatientConsultationItem | null>(null);
  const [selectedForVideoRoom, setSelectedForVideoRoom] =
    useState<PatientConsultationItem | null>(null);
  const [selectedForRefund, setSelectedForRefund] =
    useState<PatientConsultationItem | null>(null);
  const [selectedForDetail, setSelectedForDetail] =
    useState<PatientConsultationItem | null>(null);
  const [unpaidCancelItem, setUnpaidCancelItem] =
    useState<PatientConsultationItem | null>(null);
  const [selectedForReschedule, setSelectedForReschedule] =
    useState<PatientConsultationItem | null>(null);

  const activePaymentItem = selectedForPayment
    ? (myConsultations.find((c) => c.id === selectedForPayment.id) ??
      selectedForPayment)
    : null;
  const activeVideoRoomItem = selectedForVideoRoom
    ? (myConsultations.find((c) => c.id === selectedForVideoRoom.id) ??
      selectedForVideoRoom)
    : null;
  const activeRefundItem = selectedForRefund
    ? (myConsultations.find((c) => c.id === selectedForRefund.id) ??
      selectedForRefund)
    : null;
  const activeDetailItem = selectedForDetail
    ? (myConsultations.find((c) => c.id === selectedForDetail.id) ??
      selectedForDetail)
    : null;
  const activeRescheduleItem = selectedForReschedule
    ? (myConsultations.find((c) => c.id === selectedForReschedule.id) ??
      selectedForReschedule)
    : null;

  const handleClosePaymentModal = useCallback(() => {
    setSelectedForPayment(null);
  }, []);

  const handleCloseVideoRoomModal = useCallback(() => {
    setSelectedForVideoRoom(null);
  }, []);

  const handlePaymentSuccess = useCallback(() => {
    void refetch();
  }, [refetch]);

  // Update clock every 30s to update countdowns / join button status
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const handleCancelClick = (item: PatientConsultationItem) => {
    if (item.isPaid) {
      // Đơn đã thanh toán -> Mở Modal nhập ngân hàng / QR code nhận tiền hoàn
      setSelectedForRefund(item);
    } else {
      // Đơn chưa thanh toán -> Mở Form/Modal xác nhận hủy
      setUnpaidCancelItem(item);
    }
  };

  const handleConfirmCancelUnpaid = async () => {
    if (!unpaidCancelItem) return;

    const id = unpaidCancelItem.id;
    setCancellingId(id);
    setCancelNotice(null);

    try {
      await cancelMutation.mutateAsync(id);
      setCancelNotice("Đã hủy đơn tư vấn chưa thanh toán thành công.");
      setUnpaidCancelItem(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Hủy không thành công.";
      setCancelNotice(`Lỗi: ${msg}`);
    } finally {
      setCancellingId(null);
    }
  };

  const formatCountdownText = (msRemaining: number) => {
    if (msRemaining <= 0) return "Sẵn sàng";
    const minutesTotal = Math.floor(msRemaining / (1000 * 60));
    if (minutesTotal >= 60) {
      const hours = Math.floor(minutesTotal / 60);
      const mins = minutesTotal % 60;
      return `Còn ${hours}h ${mins}m`;
    }
    return `Còn ${minutesTotal}m`;
  };

  return (
    <div className="bg-white rounded-2xl p-4 sm:p-6 lg:p-8 shadow-md border border-slate-100 space-y-6 pb-24 sm:pb-8">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2.5 border-b pb-4">
        <h2 className="text-lg sm:text-xl font-bold text-slate-800">
          Danh Sách Buổi Tư Vấn Trực Tuyến Của Tôi
        </h2>
        <button
          onClick={() => void refetch()}
          className="self-start sm:self-auto text-xs font-semibold text-blue-600 hover:underline px-2.5 py-1 rounded-md bg-blue-50 sm:bg-transparent"
        >
          Làm mới
        </button>
      </div>

      {cancelNotice && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-4 rounded-xl text-sm font-medium">
          {cancelNotice}
        </div>
      )}

      {isLoading ? (
        <div className="space-y-4">
          {Array.from({ length: 2 }).map((_, i) => (
            <div
              key={i}
              className="p-5 rounded-2xl border border-slate-200 bg-white space-y-3 animate-pulse"
            >
              <div className="flex items-center gap-3">
                <div className="h-5 w-44 bg-slate-200 rounded-md" />
                <div className="h-5 w-20 bg-slate-200 rounded-full" />
              </div>
              <div className="h-4 w-64 bg-slate-200 rounded-md" />
            </div>
          ))}
        </div>
      ) : myConsultations.length === 0 ? (
        <div className="py-12 text-center text-slate-400 space-y-4">
          <p className="text-sm">Bạn chưa có buổi tư vấn trực tuyến nào.</p>
          <button
            onClick={onBookNew}
            className="w-full sm:w-auto px-6 py-2.5 bg-blue-600 text-white rounded-xl text-sm font-semibold hover:bg-blue-700 shadow-md shadow-blue-500/20"
          >
            Đặt Lịch Tư Vấn Ngay
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {myConsultations.map((item) => {
            const dateObj = new Date(item.scheduledAt);
            const durationMs = (item.durationMinutes || 30) * 60 * 1000;
            const endDateObj = new Date(dateObj.getTime() + durationMs);

            const startTimeStr = new Intl.DateTimeFormat("vi-VN", {
              hour: "2-digit",
              minute: "2-digit",
            }).format(dateObj);

            const endTimeStr = new Intl.DateTimeFormat("vi-VN", {
              hour: "2-digit",
              minute: "2-digit",
            }).format(endDateObj);

            const dateOnlyStr = new Intl.DateTimeFormat("vi-VN", {
              weekday: "short",
              day: "2-digit",
              month: "2-digit",
              year: "numeric",
            }).format(dateObj);

            const dateStr = `${startTimeStr} - ${endTimeStr} - ${dateOnlyStr}`;

            const isActive = item.status === "IN_PROGRESS";
            const isExpired = item.status === "EXPIRED";
            const isCancelled =
              item.status === "CANCELLED" || isExpired;
            const isCompleted = item.status === "COMPLETED";
            const isDoctorMissed = item.status === "DOCTOR_MISSED";
            // Yêu cầu hoàn tiền hệ thống tự tạo, chưa có tài khoản nhận tiền
            const needsBankInfo =
              item.refundRequest?.status === "PENDING" &&
              REFUND_PLACEHOLDER_ACCOUNTS.has(
                item.refundRequest.accountNumber.trim(),
              );
            const canClaimMissedRefund =
              isDoctorMissed && item.isPaid && !item.refundRequest;

            const schedTime = dateObj.getTime();
            const endTime = schedTime + durationMs;
            const fifteenMinsBefore = schedTime - 15 * 60 * 1000;
            const isPast = now > endTime;
            const canCancelOrRefund =
              !isCancelled && !isCompleted && !isDoctorMissed && !isPast;

            const isWithinTimeWindow =
              now >= fifteenMinsBefore && now <= endTime + 15 * 60 * 1000;

            const canJoinRoom =
              item.isPaid &&
              !isCancelled &&
              !isCompleted &&
              !isDoctorMissed &&
              (isActive || isWithinTimeWindow);

            return (
              <div
                key={item.id}
                className="p-5 rounded-2xl border border-slate-200 hover:border-blue-200 transition-all flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-slate-50/50"
              >
                <div className="space-y-1.5 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-800 text-base">
                      {item.doctorName || "Bác sĩ Chuyên khoa"}
                    </span>
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-700">
                      {item.durationMinutes} phút
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-0.5 rounded-full ${
                        isDoctorMissed
                          ? "bg-amber-100 text-amber-800 border border-amber-200"
                          : isCancelled
                          ? "bg-rose-100 text-rose-700 border border-rose-200"
                          : isCompleted
                          ? "bg-slate-200 text-slate-700"
                          : isActive
                          ? "bg-emerald-100 text-emerald-700 border border-emerald-300"
                          : item.isPaid
                          ? "bg-emerald-100 text-emerald-700 border border-emerald-200"
                          : "bg-amber-100 text-amber-700 border border-amber-200"
                      }`}
                    >
                      {isActive && (
                        <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                      )}
                      {isDoctorMissed
                        ? "Bác sĩ vắng mặt"
                        : isExpired
                        ? "Đã hết hạn"
                        : isCancelled
                        ? "Đã hủy"
                        : isCompleted
                        ? "Đã hoàn thành"
                        : isActive
                        ? "Đang diễn ra"
                        : item.isPaid
                        ? "Đã thanh toán 100%"
                        : "Chờ thanh toán"}
                    </span>
                  </div>

                  <p className="text-xs text-slate-500 font-medium">
                    Thời gian hẹn: <strong className="text-slate-700">{dateStr}</strong>
                  </p>

                  {item.notes && (
                    <p className="text-xs text-slate-600 bg-white p-2.5 rounded-xl border border-slate-200/80 italic max-w-xl">
                      &ldquo;{item.notes}&rdquo;
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto shrink-0 justify-end">
                  {/* Nút Xem Chi Tiết cho TẤT CẢ trạng thái */}
                  <button
                    type="button"
                    onClick={() => setSelectedForDetail(item)}
                    className="px-3.5 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 font-bold rounded-xl text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <svg
                      className="w-3.5 h-3.5 text-slate-500"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                      />
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                      />
                    </svg>
                    <span>Xem Chi Tiết</span>
                  </button>

                  {(needsBankInfo || canClaimMissedRefund) && (
                    <button
                      type="button"
                      onClick={() => setSelectedForRefund(item)}
                      className="px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl text-xs shadow-xs transition-all cursor-pointer"
                    >
                      {needsBankInfo
                        ? "Cập nhật STK nhận hoàn tiền"
                        : "Nhận hoàn tiền 100%"}
                    </button>
                  )}

                  {isDoctorMissed ? null : canJoinRoom ? (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setSelectedForVideoRoom(item)}
                        className={`px-4 py-2 text-white font-bold rounded-xl text-xs shadow-md transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                          isActive
                            ? "bg-emerald-600 hover:bg-emerald-700 animate-pulse"
                            : "bg-blue-600 hover:bg-blue-700"
                        }`}
                      >
                        {isActive ? (
                          <>
                            <svg
                              className="w-4 h-4"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"
                              />
                            </svg>
                            <span>Vào Video Call</span>
                          </>
                        ) : (
                          <>
                            <svg
                              className="w-4 h-4"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                              />
                            </svg>
                            <span>Vào Phòng Chờ</span>
                          </>
                        )}
                      </button>
                      {canCancelOrRefund && (
                        <button
                          onClick={() => handleCancelClick(item)}
                          disabled={cancellingId === item.id}
                          className="px-3 py-2 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 font-semibold rounded-xl text-xs transition-all cursor-pointer"
                        >
                          {cancellingId === item.id ? "Đang xử lý..." : item.isPaid ? "Hủy & Hoàn Tiền" : "Hủy đơn"}
                        </button>
                      )}
                    </div>
                  ) : !isCancelled && !isCompleted ? (
                    <div className="flex items-center gap-2">
                      {isPast ? (
                        <span className="px-3 py-1.5 bg-slate-100 text-slate-500 font-semibold rounded-xl text-xs border border-slate-200">
                          {item.isPaid ? "Đã qua giờ hẹn" : "Đã quá hạn thanh toán"}
                        </span>
                      ) : !item.isPaid ? (
                        <>
                          <button
                            onClick={() => setSelectedForPayment(item)}
                            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <svg
                              className="w-4 h-4"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z"
                              />
                            </svg>
                            Thanh Toán QR
                          </button>
                          <button
                            onClick={() => handleCancelClick(item)}
                            disabled={cancellingId === item.id}
                            className="px-3 py-2 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 font-semibold rounded-xl text-xs transition-all cursor-pointer"
                          >
                            {cancellingId === item.id ? "Đang hủy..." : "Hủy đơn"}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            disabled
                            className="px-3.5 py-2 bg-slate-100 text-slate-500 font-semibold rounded-xl text-xs border border-slate-200 cursor-not-allowed"
                          >
                            Mở phòng trước 15p ({formatCountdownText(fifteenMinsBefore - now)})
                          </button>
                          {canShowConsultationReschedule(item) && (
                            <button
                              type="button"
                              onClick={() => setSelectedForReschedule(item)}
                              className="px-3.5 py-2 bg-white hover:bg-blue-50 border border-blue-200 text-[#0058bc] font-bold rounded-xl text-xs transition-all shadow-2xs cursor-pointer"
                            >
                              Đổi lịch
                            </button>
                          )}
                          <button
                            onClick={() => handleCancelClick(item)}
                            disabled={cancellingId === item.id}
                            className="px-3 py-2 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 font-semibold rounded-xl text-xs transition-all cursor-pointer"
                          >
                            {cancellingId === item.id ? "Đang xử lý..." : "Hủy & Hoàn Tiền"}
                          </button>
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Xem Chi Tiết Đơn */}
      {activeDetailItem && (
        <ConsultationDetailModal
          consultation={activeDetailItem}
          onClose={() => setSelectedForDetail(null)}
          onOpenRefundModal={() => setSelectedForRefund(activeDetailItem)}
          onOpenPaymentModal={() => setSelectedForPayment(activeDetailItem)}
          onOpenVideoRoomModal={() => setSelectedForVideoRoom(activeDetailItem)}
        />
      )}

      <RescheduleConsultationModal
        consultation={activeRescheduleItem}
        onClose={() => setSelectedForReschedule(null)}
      />

      {activePaymentItem && (
        <ConsultationPaymentModal
          consultation={activePaymentItem}
          onClose={handleClosePaymentModal}
          onPaymentSuccess={handlePaymentSuccess}
        />
      )}

      {activeVideoRoomItem && (
        <VideoConsultationRoomModal
          consultation={activeVideoRoomItem}
          onClose={handleCloseVideoRoomModal}
        />
      )}

      {activeRefundItem && (
        <RefundRequestModal
          consultation={activeRefundItem}
          onClose={() => setSelectedForRefund(null)}
          onSuccess={() => void refetch()}
        />
      )}

      {/* Form / Modal xác nhận hủy lịch tư vấn chưa thanh toán */}
      {unpaidCancelItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                <WarningCircle size={26} weight="duotone" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-lg font-bold text-slate-900">
                  Xác nhận hủy đơn tư vấn
                </h3>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Bạn có chắc chắn muốn hủy đơn tư vấn
                  {unpaidCancelItem.scheduledAt
                    ? ` vào lúc ${new Intl.DateTimeFormat("vi-VN", {
                        hour: "2-digit",
                        minute: "2-digit",
                        day: "2-digit",
                        month: "2-digit",
                        year: "numeric",
                      }).format(new Date(unpaidCancelItem.scheduledAt))}`
                    : ""}{" "}
                  không? Khung giờ giữ chỗ này sẽ được giải phóng cho người khác.
                </p>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setUnpaidCancelItem(null)}
                disabled={Boolean(cancellingId)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                Giữ lại
              </button>
              <button
                type="button"
                onClick={handleConfirmCancelUnpaid}
                disabled={Boolean(cancellingId)}
                className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-rose-700 transition-colors disabled:opacity-50"
              >
                {cancellingId ? "Đang hủy..." : "Xác nhận hủy"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
