"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import {
  BankTransferModal,
  BillingSupport,
  PaymentSummary,
  TransactionHistory,
  createBankTransferPayment,
  getMyInvoices,
  isPayable,
  patientInvoicesQueryKey,
} from "@/features/dashboard/payment";
import type {
  BankTransferPayment,
  InvoiceStatusFilter,
  PatientInvoice,
} from "@/features/dashboard/payment";
import { getApiErrorMessage } from "@/features/dashboard/consultation/reschedulePolicy";
import { DashboardIcon } from "@/features/dashboard/common/DashboardIcon";
import { LoginRequiredPanel } from "@/features/dashboard/common/LoginRequiredPanel";
import { useAppSelector } from "@/providers";
import { formatCurrency } from "@/utils/helpers";

function matchesFilter(invoice: PatientInvoice, filter: InvoiceStatusFilter) {
  if (filter === "all") return true;
  if (filter === "paid") return invoice.status === "PAID";
  if (filter === "cancelled") return invoice.status === "CANCELLED";
  return invoice.status === "UNPAID" || invoice.status === "PARTIAL";
}

export default function PaymentPage() {
  const { isAuthenticated, accessToken, isHydrated } = useAppSelector((state) => state.login);
  const isLoggedIn = isAuthenticated && Boolean(accessToken);
  const queryClient = useQueryClient();

  const invoicesQuery = useQuery({
    queryKey: patientInvoicesQueryKey,
    queryFn: getMyInvoices,
    enabled: isLoggedIn,
    staleTime: 30_000,
  });
  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);

  const [chosenId, setChosenId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<InvoiceStatusFilter>("all");
  const [promoCode, setPromoCode] = useState("");
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<BankTransferPayment | null>(null);

  const payableInvoices = useMemo(() => invoices.filter(isPayable), [invoices]);
  // Hoá đơn đang chọn để thanh toán: người dùng chọn, nếu không thì hoá đơn chưa trả gần nhất
  const selected =
    payableInvoices.find((invoice) => invoice.id === chosenId) ?? payableInvoices[0] ?? null;
  const totalDue = payableInvoices.reduce((sum, invoice) => sum + invoice.remaining_amount, 0);
  const visibleInvoices = useMemo(
    () => invoices.filter((invoice) => matchesFilter(invoice, statusFilter)),
    [invoices, statusFilter],
  );

  const selectInvoice = (invoice: PatientInvoice) => {
    setChosenId(invoice.id);
    setPromoCode("");
    setPayError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const startPayment = async () => {
    if (!selected) return;
    setPaying(true);
    setPayError(null);
    try {
      const payment = await createBankTransferPayment(selected.id, promoCode);
      setTransfer(payment);
      // Mã giảm giá có thể đã đổi số tiền: tải lại danh sách hoá đơn
      void queryClient.invalidateQueries({ queryKey: patientInvoicesQueryKey });
    } catch (error) {
      setPayError(getApiErrorMessage(error, "Không tạo được mã QR thanh toán. Vui lòng thử lại."));
    } finally {
      setPaying(false);
    }
  };

  const closeTransfer = useCallback(() => setTransfer(null), []);
  const handlePaid = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: patientInvoicesQueryKey });
  }, [queryClient]);

  if (isHydrated && !isLoggedIn) {
    return (
      <LoginRequiredPanel
        title="Xem thanh toán và hóa đơn"
        description="Đăng nhập để xem hóa đơn, lịch sử giao dịch và các khoản cần thanh toán."
        loginLabel="Đăng nhập để xem thanh toán"
        redirectTo="/payment"
        secondaryHref="/service"
        secondaryLabel="Xem dịch vụ"
        icon="shield"
      />
    );
  }

  return (
    <main className="mx-auto w-full max-w-[1360px] space-y-8 px-4 py-7 sm:px-6 sm:py-9 lg:px-8">
      <section className="flex flex-col gap-4 py-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-black text-[#07366f] sm:text-3xl">Thanh Toán &amp; Hóa Đơn</h1>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">
            Xem các hoá đơn của bạn và người thân, thanh toán chuyển khoản bằng mã QR.
          </p>
        </div>
        {payableInvoices.length > 0 && (
          <div className="inline-flex items-center gap-2 self-start rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 sm:self-auto">
            <DashboardIcon name="document" className="h-4 w-4" />
            {payableInvoices.length} hoá đơn chưa thanh toán · {formatCurrency(totalDue)}
          </div>
        )}
      </section>

      {invoicesQuery.isLoading || (!isHydrated && !invoicesQuery.data) ? (
        <div className="space-y-4" aria-busy="true">
          <div className="h-56 animate-pulse rounded-2xl bg-slate-100" />
          <div className="h-40 animate-pulse rounded-2xl bg-slate-100" />
        </div>
      ) : invoicesQuery.isError ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-rose-100 bg-rose-50/60 px-5 py-10 text-center">
          <p className="text-sm font-semibold text-rose-600">Không tải được danh sách hoá đơn.</p>
          <button
            type="button"
            onClick={() => void invoicesQuery.refetch()}
            className="h-9 rounded-lg border border-rose-200 bg-white px-4 text-xs font-bold text-rose-600 transition hover:bg-rose-50"
          >
            Thử lại
          </button>
        </div>
      ) : (
        <div className="space-y-7">
          {selected ? (
            <PaymentSummary
              key={selected.id}
              invoice={selected}
              promoCode={promoCode}
              onPromoCodeChange={(value) => {
                setPromoCode(value);
                setPayError(null);
              }}
              onPay={() => void startPayment()}
              paying={paying}
              error={payError}
            />
          ) : (
            <section className="flex flex-col items-center gap-2 rounded-2xl border border-emerald-100 bg-emerald-50/50 px-5 py-8 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-full bg-emerald-100 text-lg text-emerald-600">✓</span>
              <p className="text-sm font-bold text-slate-800">Bạn không có hoá đơn nào cần thanh toán</p>
              <p className="text-xs text-slate-500">
                Hoá đơn sẽ xuất hiện ở đây sau khi phòng khám lập hoá đơn cho lần khám của bạn.
              </p>
            </section>
          )}

          <TransactionHistory
            invoices={visibleInvoices}
            filter={statusFilter}
            onFilterChange={setStatusFilter}
            selectedId={selected?.id ?? null}
            onSelect={selectInvoice}
          />

          <BillingSupport />
        </div>
      )}

      {transfer && (
        <BankTransferModal payment={transfer} onClose={closeTransfer} onPaid={handlePaid} />
      )}
    </main>
  );
}
