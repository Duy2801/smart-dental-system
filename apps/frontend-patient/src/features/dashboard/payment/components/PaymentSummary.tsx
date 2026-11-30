import { formatCurrency } from "@/utils/helpers";
import { DashboardIcon } from "../../common/DashboardIcon";
import { T } from "../../common/typography";
import { invoiceTitle } from "../api";
import type { PatientInvoice } from "../types";

type PaymentSummaryProps = {
  invoice: PatientInvoice;
  promoCode: string;
  onPromoCodeChange: (value: string) => void;
  onPay: () => void;
  paying: boolean;
  error: string | null;
};

function formatDate(iso: string | null) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

export function PaymentSummary({
  invoice,
  promoCode,
  onPromoCodeChange,
  onPay,
  paying,
  error,
}: PaymentSummaryProps) {
  const canEditPromo = invoice.paid_amount === 0;
  const issuedDate = formatDate(invoice.issued_at);

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <div className="p-5 sm:p-6">
        <p className={T.fieldLabel}>Hoá đơn cần thanh toán</p>

        <div className="mt-3 flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-5">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-800">{invoiceTitle(invoice)}</h2>
            <p className="mt-1 text-[11px] font-semibold uppercase text-slate-400">
              Mã HĐ: {invoice.invoice_code}
              {issuedDate ? ` · ${issuedDate}` : ""}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Người khám: <strong className="text-slate-700">{invoice.patient_name}</strong>
              {invoice.doctor_name ? ` · ${invoice.doctor_name}` : ""}
            </p>
          </div>
          {invoice.status === "PARTIAL" && (
            <span className="self-start rounded-full bg-amber-50 px-2.5 py-1 text-[10px] font-bold text-amber-700">
              Đã trả một phần
            </span>
          )}
        </div>

        {invoice.items.length > 0 && (
          <ul className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-100">
            {invoice.items.map((item, index) => (
              <li
                key={`${item.service_id}-${index}`}
                className="flex items-start justify-between gap-4 px-4 py-3 text-xs"
              >
                <span className="min-w-0 text-slate-600">
                  {item.description}
                  {item.qty > 1 && (
                    <span className="text-slate-400"> × {item.qty}</span>
                  )}
                </span>
                <strong className="shrink-0 text-slate-700">{formatCurrency(item.amount)}</strong>
              </li>
            ))}
          </ul>
        )}

        <dl className="mt-4 space-y-2 border-t border-slate-100 pt-4 text-sm">
          <div className="flex items-center justify-between">
            <dt className="text-slate-500">Tạm tính</dt>
            <dd className="font-semibold text-slate-800">{formatCurrency(invoice.subtotal)}</dd>
          </div>
          {invoice.discount_amount > 0 && (
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Giảm giá</dt>
              <dd className="font-semibold text-emerald-600">-{formatCurrency(invoice.discount_amount)}</dd>
            </div>
          )}
          {invoice.paid_amount > 0 && (
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Đã thanh toán</dt>
              <dd className="font-semibold text-slate-800">-{formatCurrency(invoice.paid_amount)}</dd>
            </div>
          )}
        </dl>

        {canEditPromo && (
          <div className="mt-5 border-t border-slate-100 pt-5">
            <label className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400" htmlFor="promo-code">
              Mã giảm giá (nếu có)
            </label>
            <input
              id="promo-code"
              value={promoCode}
              onChange={(event) => onPromoCodeChange(event.target.value.toUpperCase())}
              placeholder="Nhập mã, mã sẽ được áp dụng khi tạo mã QR"
              className="mt-2 h-11 w-full rounded-lg border border-slate-200 px-3 text-xs font-semibold outline-none transition focus:border-[#0863c5] focus:ring-3 focus:ring-blue-100"
            />
          </div>
        )}

        {error && (
          <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-4 border-t border-blue-100 bg-blue-50/70 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">Còn phải thanh toán</p>
          <strong className="mt-1 block text-2xl font-extrabold text-[#0863c5] sm:text-3xl">
            {formatCurrency(invoice.remaining_amount)}
          </strong>
        </div>
        <button
          type="button"
          onClick={onPay}
          disabled={paying}
          className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-[#0863c5] px-6 text-sm font-bold text-white shadow-lg shadow-blue-200 transition hover:bg-[#0756aa] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <DashboardIcon name="shield" className="h-5 w-5" />
          {paying ? "Đang tạo mã QR..." : "Thanh toán chuyển khoản (QR)"}
        </button>
      </div>
      <p className="border-t border-blue-100 bg-blue-50/40 px-5 py-2.5 text-[11px] text-slate-500 sm:px-6">
        Bạn cũng có thể thanh toán tiền mặt hoặc thẻ trực tiếp tại quầy lễ tân.
      </p>
    </section>
  );
}
