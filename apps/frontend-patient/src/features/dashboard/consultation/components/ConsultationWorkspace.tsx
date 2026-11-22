"use client";

import { useCallback, useEffect, useState } from "react";
import { createConsultationBooking } from "../api";
import type {
  ConsultationBookingResult,
  ConsultationDurationMinutes,
  ConsultationDurationOption,
} from "../types";

import { DoctorSelector } from "./DoctorSelector";
import { DurationSelector } from "./DurationSelector";
import { MyConsultationsList } from "./MyConsultationsList";
import { PaymentCheckoutView } from "./PaymentCheckoutView";
import { SlotPicker } from "./SlotPicker";

import { useQueryClient } from "@tanstack/react-query";
import { consultationQueryKeys } from "../hooks/useConsultationQueries";
import { LoginRequiredPanel } from "../../common/LoginRequiredPanel";
import { DashboardIcon } from "../../common/DashboardIcon";
import { useAppSelector } from "@/providers";

export function ConsultationWorkspace() {
  const queryClient = useQueryClient();
  const { isAuthenticated, accessToken, isHydrated } = useAppSelector((state) => state.login);
  const isLoggedIn = isAuthenticated && Boolean(accessToken);
  const [activeTab, setActiveTab] = useState<"book" | "my-consultations">("book");

  // Booking Form state
  const [selectedDuration, setSelectedDuration] =
    useState<ConsultationDurationMinutes>(30);
  const [selectedDurationOption, setSelectedDurationOption] =
    useState<ConsultationDurationOption | null>(null);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>("");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [selectedSlot, setSelectedSlot] = useState<string>("");
  const [notes, setNotes] = useState<string>("");

  // Status & Results
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [bookingResult, setBookingResult] =
    useState<ConsultationBookingResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>("");

  const [paymentNotice, setPaymentNotice] = useState<string>("");

  const showMyConsultations = useCallback(() => {
    setBookingResult(null);
    setActiveTab("my-consultations");
    void queryClient.invalidateQueries({
      queryKey: consultationQueryKeys.myConsultations(),
    });
  }, [queryClient]);

  // Thanh toán xác nhận thành công: báo cho bệnh nhân rồi chuyển sang lịch tư vấn
  const handlePaymentConfirmed = useCallback(() => {
    setPaymentNotice(
      "Thanh toán thành công! Lịch tư vấn của bạn đã được xác nhận, hệ thống sẽ nhắc trước giờ hẹn.",
    );
    showMyConsultations();
  }, [showMyConsultations]);

  useEffect(() => {
    if (!paymentNotice) return;
    const timer = setTimeout(() => setPaymentNotice(""), 8000);
    return () => clearTimeout(timer);
  }, [paymentNotice]);

  useEffect(() => {
    const now = new Date();
    // Nếu quá 17h00 (kết thúc giờ làm việc tư vấn hôm nay), mặc định chọn ngày mai
    if (now.getHours() >= 17) {
      now.setDate(now.getDate() + 1);
    }
    const defaultDate = now.toLocaleDateString("sv-SE");
    setSelectedDate(defaultDate);
  }, []);

  // Show LoginRequiredPanel ONLY after auth hydration completes and user is confirmed unauthenticated
  if (isHydrated && !isLoggedIn) {
    return (
      <LoginRequiredPanel
        title="Đặt tư vấn nha khoa trực tuyến"
        description="Đăng nhập để chọn bác sĩ, khung giờ và theo dõi lịch tư vấn online."
        loginLabel="Đăng nhập để đặt tư vấn"
        redirectTo="/consultation"
        secondaryHref="/service"
        secondaryLabel="Xem dịch vụ"
        icon="calendar"
      />
    );
  }

  const handleBookingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDoctorId || !selectedDate || !selectedSlot) {
      setErrorMessage("Vui lòng chọn đầy đủ Bác sĩ, Ngày và Khung giờ tư vấn.");
      return;
    }

    setErrorMessage("");
    setIsSubmitting(true);

    try {
      const scheduledAt = new Date(
        `${selectedDate}T${selectedSlot}:00.000+07:00`,
      ).toISOString();
      const result = await createConsultationBooking({
        doctorId: selectedDoctorId,
        scheduledAt,
        durationMinutes: selectedDuration,
        notes,
      });

      await queryClient.invalidateQueries({
        queryKey: consultationQueryKeys.all,
      });
      setBookingResult(result);
    } catch (caught: unknown) {
      const err = caught as {
        response?: { data?: { message?: string | string[] } };
        message?: string;
      };
      const serverMsg =
        err?.response?.data?.message ||
        err?.message ||
        "Có lỗi xảy ra khi tạo đơn đặt tư vấn. Vui lòng thử lại.";
      const message = Array.isArray(serverMsg) ? serverMsg.join(", ") : serverMsg;
      setErrorMessage(
        message === "invoice.not_payable"
          ? "Hóa đơn tư vấn chưa sẵn sàng để thanh toán. Vui lòng thử lại."
          : message,
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="mx-auto w-full max-w-[1360px] px-4 py-7 sm:px-6 sm:py-9 lg:px-8 space-y-8">
      {/* Header & Tab Switcher (Matching standard workspace layout) */}
      <section className="py-2 space-y-3">
        <div>
        </div>

        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 space-y-1">
            <h1 className="text-2xl sm:text-3xl font-black text-[#07366f]">
              Tư Vấn Nha Khoa Trực Tuyến
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed max-w-3xl">
              Kết nối trực tiếp Video Call 1-1 với Bác sĩ chuyên khoa nha khoa hàng đầu.
            </p>
          </div>

          <div className="inline-flex w-full md:w-auto shrink-0 rounded-2xl border border-slate-200 bg-white p-1 shadow-[0_10px_28px_rgba(15,23,42,.05)]">
            <button
              type="button"
              onClick={() => setActiveTab("book")}
              className={`inline-flex h-11 flex-1 md:flex-none items-center justify-center gap-2 rounded-xl px-4 text-xs sm:text-sm font-bold transition cursor-pointer ${
                activeTab === "book"
                  ? "bg-[#0058bc] text-white shadow-sm"
                  : "text-slate-600 hover:bg-blue-50 hover:text-[#0058bc]"
              }`}
            >
              <DashboardIcon name="calendar" className="h-4 w-4" />
              Đặt lịch tư vấn mới
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("my-consultations")}
              className={`inline-flex h-11 flex-1 md:flex-none items-center justify-center gap-2 rounded-xl px-4 text-xs sm:text-sm font-bold transition cursor-pointer ${
                activeTab === "my-consultations"
                  ? "bg-[#0058bc] text-white shadow-sm"
                  : "text-slate-600 hover:bg-blue-50 hover:text-[#0058bc]"
              }`}
            >
              <DashboardIcon name="appointment" className="h-4 w-4" />
              Lịch tư vấn của tôi
            </button>
          </div>
        </div>
      </section>

      {paymentNotice ? (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800"
        >
          <span>{paymentNotice}</span>
          <button
            type="button"
            onClick={() => setPaymentNotice("")}
            aria-label="Đóng thông báo"
            className="shrink-0 text-emerald-700 hover:text-emerald-900"
          >
            ✕
          </button>
        </div>
      ) : null}

      {/* Main Workspace Body */}
      {activeTab === "book" && (
        <>
          {bookingResult ? (
            <PaymentCheckoutView
              bookingResult={bookingResult}
              onViewMyConsultations={showMyConsultations}
              onPaymentConfirmed={handlePaymentConfirmed}
              onBookAnother={() => setBookingResult(null)}
            />
          ) : (
            <form
              onSubmit={handleBookingSubmit}
              className="bg-white rounded-2xl p-6 sm:p-8 shadow-md border border-slate-100 space-y-8"
            >
              {errorMessage && (
                <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-xl text-sm font-medium">
                  {errorMessage}
                </div>
              )}

              {/* BƯỚC 1: Chọn gói thời lượng */}
              <DurationSelector
                selectedDuration={selectedDuration}
                onSelectDuration={(dur, option) => {
                  setSelectedDuration(dur);
                  if (option) setSelectedDurationOption(option);
                }}
              />

              {/* BƯỚC 2: Chọn bác sĩ */}
              <DoctorSelector
                selectedDoctorId={selectedDoctorId}
                onSelectDoctor={(docId) => setSelectedDoctorId(docId)}
              />

              {/* BƯỚC 3: Chọn ngày & slot */}
              <SlotPicker
                doctorId={selectedDoctorId}
                selectedDate={selectedDate}
                selectedDuration={selectedDuration}
                selectedSlot={selectedSlot}
                onChangeDate={(d) => setSelectedDate(d)}
                onSelectSlot={(s) => setSelectedSlot(s)}
              />

              {/* BƯỚC 4: Triệu chứng & ghi chú */}
              <div className="space-y-4 pt-4 border-t">
                <div className="flex items-center gap-2">
                  <span className="flex items-center justify-center w-7 h-7 rounded-full bg-blue-100 text-blue-700 font-bold text-sm">
                    4
                  </span>
                  <h2 className="text-lg font-bold text-slate-800">
                    Mô Tả Lý Do / Triệu Chứng Khám
                  </h2>
                </div>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Nhập mô tả chi tiết về tình trạng răng miệng hoặc thắc mắc bạn cần Bác sĩ giải đáp..."
                  className="w-full border border-slate-300 rounded-xl p-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* Thông tin chính sách hủy */}
              <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 text-xs text-slate-600 space-y-1">
                <p className="font-bold text-slate-700">
                  ℹ️ Chính sách Hủy lịch & Thông báo:
                </p>
                <ul className="list-disc list-inside space-y-0.5">
                  <li>System tự động bắn thông báo nhắc trước <strong>10 phút</strong> đến cả Bệnh nhân & Bác sĩ.</li>
                  <li>Hủy trước <strong>&gt;24 tiếng</strong>: Hoàn <strong>100%</strong> phí dịch vụ.</li>
                  <li>Hủy trước từ <strong>4 tiếng - 24 tiếng</strong>: Hoàn <strong>50%</strong> phí dịch vụ.</li>
                  <li>Hủy dưới <strong>4 tiếng</strong> hoặc vắng mặt: Không áp dụng hoàn tiền.</li>
                </ul>
              </div>

              {/* Tóm tắt & Nút Đặt lịch */}
              <div className="pt-6 border-t flex flex-col sm:flex-row items-center justify-between gap-4">
                <div>
                  <span className="text-xs text-slate-400 uppercase font-bold tracking-wider">
                    Tổng chi phí (Thanh toán 100%):
                  </span>
                  <div className="text-2xl font-extrabold text-blue-600">
                    {selectedDurationOption?.formattedPrice}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting || !selectedSlot}
                  className="w-full sm:w-auto px-8 py-3.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold shadow-lg shadow-blue-500/20 transition-all text-center"
                >
                  {isSubmitting
                    ? "Đang khởi tạo đơn..."
                    : "Xác Nhận & Thanh Toán 100%"}
                </button>
              </div>
            </form>
          )}
        </>
      )}

      {activeTab === "my-consultations" && (
        <MyConsultationsList onBookNew={() => setActiveTab("book")} />
      )}
    </main>
  );
}
