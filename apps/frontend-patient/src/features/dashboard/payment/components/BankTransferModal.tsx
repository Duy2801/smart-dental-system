"use client";

import { useEffect, useRef, useState } from "react";
import { formatCurrency } from "@/utils/helpers";
import { getInvoicePaymentStatus } from "../api";
import type { BankTransferPayment } from "../types";

type BankTransferModalProps = {
  payment: BankTransferPayment;
  onClose: () => void;
  onPaid: () => void;
};

const POLL_INTERVAL_MS = 4000;

export function BankTransferModal({ payment, onClose, onPaid }: BankTransferModalProps) {
  const [paid, setPaid] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const onPaidRef = useRef(onPaid);

  useEffect(() => {
    onPaidRef.current = onPaid;
  }, [onPaid]);

  // Hỏi trạng thái định kỳ: webhook SePay ghi nhận tiền về thì hoá đơn chuyển sang SUCCESS
  useEffect(() => {
    if (paid) return;
    let stopped = false;
    const check = async () => {
      try {
        const res = await getInvoicePaymentStatus(payment.invoiceId);
        if (!stopped && (res.status === "SUCCESS" || res.invoiceStatus === "PAID")) {
          stopped = true;
          setPaid(true);
          onPaidRef.current();
        }
      } catch {
        // Lỗi mạng tạm thời: lần hỏi sau sẽ thử lại
      }
    };
    const timer = setInterval(() => void check(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [payment.invoiceId, paid]);

  useEffect(() => {
    const original = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = original;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const copy = (value: string, field: string) => {
    void navigator.clipboard?.writeText(value).catch(() => undefined);
    setCopied(field);
    setTimeout(() => setCopied((current) => (current === field ? null : current)), 2000);
  };

  const rows: { label: string; value: string; copyValue?: string; field: string }[] = [
    { label: "Ngân hàng", value: payment.bankName, field: "bank" },
    { label: "Số tài khoản", value: payment.bankAccountNo, copyValue: payment.bankAccountNo, field: "account" },
    { label: "Chủ tài khoản", value: payment.bankAccountName, field: "owner" },
    { label: "Số tiền", value: formatCurrency(payment.amount), copyValue: String(Math.round(payment.amount)), field: "amount" },
    { label: "Nội dung", value: payment.transferContent, copyValue: payment.transferContent, field: "content" },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bank-transfer-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs sm:p-4"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="max-h-[95vh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-slate-100 bg-white p-5 shadow-2xl sm:p-6"
      >
        <div className="mb-4 flex items-start justify-between gap-4 border-b border-slate-100 pb-3.5">
          <div>
            <h3 id="bank-transfer-title" className="text-base font-bold text-slate-800 sm:text-lg">
              Thanh toán chuyển khoản
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">Hoá đơn {payment.invoiceCode}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
          >
            ✕
          </button>
        </div>

        {paid ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-full bg-emerald-50 text-2xl text-emerald-600">✓</span>
            <p className="text-base font-bold text-slate-800">Thanh toán thành công</p>
            <p className="text-sm text-slate-500">Phòng khám đã nhận được {formatCurrency(payment.amount)}.</p>
            <button
              type="button"
              onClick={onClose}
              className="mt-2 h-10 rounded-xl bg-[#0863c5] px-6 text-sm font-bold text-white transition hover:bg-[#0756aa]"
            >
              Đóng
            </button>
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-[220px_minmax(0,1fr)]">
            <div className="flex flex-col items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- ảnh QR động từ VietQR */}
              <img
                src={payment.qrImageUrl}
                alt={`Mã QR chuyển khoản ${formatCurrency(payment.amount)}`}
                className="h-55 w-55 rounded-xl border border-slate-200 object-contain"
              />
              <p className="text-center text-[11px] text-slate-500">Quét mã bằng ứng dụng ngân hàng</p>
            </div>
            <div className="min-w-0 space-y-2">
              {rows.map((row) => (
                <div
                  key={row.field}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{row.label}</p>
                    <p className="break-all text-sm font-semibold text-slate-800">{row.value || "—"}</p>
                  </div>
                  {row.copyValue && (
                    <button
                      type="button"
                      onClick={() => copy(row.copyValue as string, row.field)}
                      className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0863c5] transition hover:border-blue-200"
                    >
                      {copied === row.field ? "Đã chép" : "Sao chép"}
                    </button>
                  )}
                </div>
              ))}
              <p className="flex items-center gap-2 rounded-xl bg-blue-50 px-3 py-2.5 text-[11px] font-medium text-[#0863c5]">
                <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-blue-200 border-t-[#0863c5]" />
                Đang chờ ngân hàng xác nhận. Giữ nguyên nội dung chuyển khoản để hệ thống tự đối soát.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
