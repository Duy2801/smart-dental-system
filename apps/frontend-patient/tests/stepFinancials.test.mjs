import assert from "node:assert/strict";
import test from "node:test";
import { resolveStepFinancials } from "../src/features/dashboard/records/components/recordMappers.ts";

test("bước chưa xuất hóa đơn vẫn hiển thị ngay chi phí dự kiến và trạng thái Chưa thanh toán", () => {
  const result = resolveStepFinancials({
    estimatedCost: 200000,
    paymentAmount: 0,
    paymentStatus: "UNBILLED",
    invoices: [],
  });

  assert.equal(result.serviceCost, 200000);
  assert.equal(result.paidAmount, 0);
  assert.equal(result.paymentState, "UNPAID");
  assert.equal(result.paymentStatusLabel, "Chưa thanh toán");
});

test("bước đã xuất hóa đơn nhưng chưa trả hiển thị số tiền hóa đơn và Chưa thanh toán", () => {
  const result = resolveStepFinancials({
    estimatedCost: 200000,
    paymentAmount: 200000,
    paymentStatus: "INVOICED",
    invoices: [
      {
        id: "inv-1",
        invoiceCode: "INV-001",
        invoiceType: "TREATMENT_STEP",
        finalAmount: 180000,
        status: "ISSUED",
        paidAmount: 0,
        paidAt: null,
      },
    ],
  });

  assert.equal(result.serviceCost, 180000);
  assert.equal(result.paidAmount, 0);
  assert.equal(result.paymentState, "UNPAID");
  assert.equal(result.paymentStatusLabel, "Chưa thanh toán");
  assert.equal(result.invoiceCode, "INV-001");
});

test("khi thanh toán thành công giữ nguyên số tiền bước và đổi trạng thái sang Đã thanh toán", () => {
  const result = resolveStepFinancials({
    estimatedCost: 200000,
    paymentAmount: 200000,
    paymentStatus: "PAID",
    invoices: [
      {
        id: "inv-1",
        invoiceCode: "INV-001",
        invoiceType: "TREATMENT_STEP",
        finalAmount: 200000,
        status: "PAID",
        paidAmount: 200000,
        paidAt: "2026-12-04T16:30:00.000Z",
      },
    ],
  });

  assert.equal(result.serviceCost, 200000);
  assert.equal(result.paidAmount, 200000);
  assert.equal(result.paymentState, "PAID");
  assert.equal(result.paymentStatusLabel, "Đã thanh toán");
});

test("bước thanh toán một phần hiển thị đúng trạng thái Thanh toán một phần", () => {
  const result = resolveStepFinancials({
    estimatedCost: 500000,
    paymentAmount: 500000,
    paymentStatus: "PARTIALLY_PAID",
    invoices: [
      {
        id: "inv-2",
        invoiceCode: "INV-002",
        invoiceType: "TREATMENT_STEP",
        finalAmount: 500000,
        status: "PARTIALLY_PAID",
        paidAmount: 200000,
        paidAt: "2026-12-04T16:30:00.000Z",
      },
    ],
  });

  assert.equal(result.serviceCost, 500000);
  assert.equal(result.paidAmount, 200000);
  assert.equal(result.paymentState, "PARTIALLY_PAID");
  assert.equal(result.paymentStatusLabel, "Thanh toán một phần");
});
