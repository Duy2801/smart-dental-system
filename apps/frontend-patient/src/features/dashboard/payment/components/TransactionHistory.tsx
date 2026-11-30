import { formatCurrency } from "@/utils/helpers";
import { T } from "../../common/typography";
import { invoiceTitle, isPayable } from "../api";
import type { InvoiceStatus, InvoiceStatusFilter, PatientInvoice } from "../types";

const statusMeta: Record<InvoiceStatus, { label: string; className: string }> = {
  PAID: { label: "Đã thanh toán", className: "bg-emerald-50 text-emerald-700" },
  UNPAID: { label: "Chưa thanh toán", className: "bg-amber-50 text-amber-700" },
  PARTIAL: { label: "Đã trả một phần", className: "bg-blue-50 text-[#0863c5]" },
  CANCELLED: { label: "Đã huỷ / hoàn tiền", className: "bg-slate-100 text-slate-500" },
};

const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

type TransactionHistoryProps = {
  invoices: PatientInvoice[];
  filter: InvoiceStatusFilter;
  onFilterChange: (value: InvoiceStatusFilter) => void;
  selectedId: string | null;
  onSelect: (invoice: PatientInvoice) => void;
};

export function TransactionHistory({
  invoices,
  filter,
  onFilterChange,
  selectedId,
  onSelect,
}: TransactionHistoryProps) {
  return (
    <section aria-labelledby="transaction-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="transaction-title" className={T.sectionTitle}>
          Lịch sử hoá đơn
        </h2>
        <select
          value={filter}
          onChange={(event) => onFilterChange(event.target.value as InvoiceStatusFilter)}
          aria-label="Lọc trạng thái hoá đơn"
          className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 outline-none focus:border-[#0863c5]"
        >
          <option value="all">Tất cả trạng thái</option>
          <option value="unpaid">Chưa thanh toán</option>
          <option value="paid">Đã thanh toán</option>
          <option value="cancelled">Đã huỷ / hoàn tiền</option>
        </select>
      </div>

      <ul className="mt-4 divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {invoices.map((invoice) => {
          const status = statusMeta[invoice.status] ?? statusMeta.UNPAID;
          const payable = isPayable(invoice);
          const selected = invoice.id === selectedId;
          return (
            <li
              key={invoice.id}
              className={`flex flex-col gap-3 px-5 py-4 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between ${
                selected ? "bg-blue-50/60" : ""
              }`}
            >
              <div className="min-w-0">
                <strong className="block text-sm text-slate-800">{invoiceTitle(invoice)}</strong>
                <span className="mt-0.5 block text-[10px] font-semibold uppercase text-slate-400">
                  {invoice.invoice_code} · {dateFormatter.format(new Date(invoice.issued_at))} · {invoice.patient_name}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                <strong className="text-sm text-slate-800">{formatCurrency(invoice.final_amount)}</strong>
                <span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold ${status.className}`}>
                  {status.label}
                </span>
                {payable && (
                  <button
                    type="button"
                    onClick={() => onSelect(invoice)}
                    disabled={selected}
                    className="h-8 rounded-lg border border-[#0863c5] px-3 text-[11px] font-bold text-[#0863c5] transition hover:bg-blue-50 disabled:border-transparent disabled:bg-[#0863c5] disabled:text-white"
                  >
                    {selected ? "Đang chọn" : "Thanh toán"}
                  </button>
                )}
              </div>
            </li>
          );
        })}
        {invoices.length === 0 && (
          <li className="px-5 py-10 text-center text-sm text-slate-500">Không có hoá đơn phù hợp.</li>
        )}
      </ul>
    </section>
  );
}
