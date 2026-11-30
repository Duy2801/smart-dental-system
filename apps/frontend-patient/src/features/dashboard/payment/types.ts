/** Trạng thái hoá đơn backend trả về (GET /invoices/me) */
export type InvoiceStatus = "PAID" | "UNPAID" | "PARTIAL" | "CANCELLED";

export type InvoiceItem = {
  service_id: string;
  description: string;
  qty: number;
  unit_price: number;
  amount: number;
};

export type PatientInvoice = {
  id: string;
  invoice_code: string;
  invoice_type: string;
  patient_id: string;
  patient_name: string;
  doctor_name: string | null;
  service_name: string | null;
  treatment_method_name: string | null;
  scheduled_at: string | null;
  issued_at: string;
  subtotal: number;
  discount_amount: number;
  final_amount: number;
  paid_amount: number;
  remaining_amount: number;
  status: InvoiceStatus;
  payment_method?: string | null;
  payment_option: string;
  items: InvoiceItem[];
};

/** Kết quả POST /payments với method BANK_TRANSFER (mã QR SePay/VietQR) */
export type BankTransferPayment = {
  id: string;
  invoiceId: string;
  invoiceCode: string;
  amount: number;
  remainingAfter: number;
  invoiceRemaining: number;
  method: string;
  status: string;
  transferContent: string;
  bankAccountNo: string;
  bankAccountName: string;
  bankBin: string;
  bankName: string;
  qrImageUrl: string;
  provider: string;
};

/** Kết quả GET /payments/invoice/:invoiceId */
export type InvoicePaymentStatus = {
  invoiceId: string;
  invoiceCode: string;
  invoiceStatus: string;
  finalAmount: number;
  paymentId: string | null;
  status: "PENDING" | "SUCCESS" | "FAILED" | "REFUNDED";
  paidAt: string | null;
};

export type InvoiceStatusFilter = "all" | "unpaid" | "paid" | "cancelled";
