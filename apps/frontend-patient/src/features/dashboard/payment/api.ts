import apiClient from "@/lib/axios";
import type {
  BankTransferPayment,
  InvoicePaymentStatus,
  PatientInvoice,
} from "./types";

export const patientInvoicesQueryKey = ["patient", "invoices"] as const;

export async function getMyInvoices(): Promise<PatientInvoice[]> {
  const response = await apiClient.get<PatientInvoice[]>("/invoices/me");
  return Array.isArray(response.data) ? response.data : [];
}

/** Tạo (hoặc dùng lại) yêu cầu chuyển khoản kèm mã QR cho phần còn lại của hoá đơn */
export async function createBankTransferPayment(
  invoiceId: string,
  promotionCode?: string,
): Promise<BankTransferPayment> {
  const response = await apiClient.post<BankTransferPayment>("/payments", {
    invoiceId,
    method: "BANK_TRANSFER",
    ...(promotionCode?.trim() ? { promotionCode: promotionCode.trim() } : {}),
  });
  return response.data;
}

export async function getInvoicePaymentStatus(
  invoiceId: string,
): Promise<InvoicePaymentStatus> {
  const response = await apiClient.get<InvoicePaymentStatus>(
    `/payments/invoice/${invoiceId}`,
  );
  return response.data;
}

export function isPayable(invoice: PatientInvoice) {
  return (
    (invoice.status === "UNPAID" || invoice.status === "PARTIAL") &&
    invoice.remaining_amount > 0
  );
}

/** Tên hiển thị của hoá đơn: dịch vụ của lịch hẹn, nếu không có thì ghép tên các dòng */
export function invoiceTitle(invoice: PatientInvoice) {
  if (invoice.service_name) {
    return invoice.treatment_method_name
      ? `${invoice.service_name} – ${invoice.treatment_method_name}`
      : invoice.service_name;
  }
  const names = invoice.items.map((item) => item.description).filter(Boolean);
  if (names.length === 0) return "Dịch vụ nha khoa";
  return names.length > 2
    ? `${names.slice(0, 2).join(", ")} và ${names.length - 2} mục khác`
    : names.join(", ");
}
