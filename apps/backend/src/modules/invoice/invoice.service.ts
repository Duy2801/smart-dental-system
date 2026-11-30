import { Injectable } from '@nestjs/common';
import {
  InvoiceStatus,
  InvoiceType,
  PaymentStatus,
} from '../../../prisma/generated/enums';
import { Prisma } from '../../../prisma/generated/client';
import { PrismaService } from '../prisma/prisma.service';
import { InvoiceQueryDto } from './dto/invoice-query.dto';

/** Giá trị trong JSON items có thể sai kiểu: chỉ nhận chuỗi/số, tránh ra '[object Object]' */
const asText = (value: unknown, fallback = ''): string =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : fallback;

@Injectable()
export class InvoiceService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(query: InvoiceQueryDto) {
    const search = query.search?.trim();
    const status = query.status ?? 'ALL';

    const statusWhere =
      status === 'ALL'
        ? {}
        : status === 'PAID'
          ? { status: InvoiceStatus.PAID }
          : status === 'CANCELLED'
            ? { status: InvoiceStatus.CANCELLED }
            : {
                status: {
                  in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID],
                },
              };

    return this.listInvoices(
      {
        ...statusWhere,
        ...(search
          ? {
              OR: [
                { invoiceCode: { contains: search, mode: 'insensitive' } },
                {
                  patient: {
                    fullName: { contains: search, mode: 'insensitive' },
                  },
                },
                {
                  patient: {
                    user: {
                      fullName: { contains: search, mode: 'insensitive' },
                    },
                  },
                },
              ],
            }
          : {}),
      },
      query.limit,
    );
  }

  /**
   * Hoá đơn của bệnh nhân đang đăng nhập: hồ sơ chính, hồ sơ người thân được liên kết
   * và hoá đơn của lịch hẹn do chính tài khoản đặt. Không trả hoá đơn nháp (DRAFT).
   */
  async findForPatientUser(userId: string, patientId?: string) {
    return this.listInvoices({
      status: { not: InvoiceStatus.DRAFT },
      ...(patientId ? { patientId } : {}),
      OR: [
        { patient: { userId } },
        { patient: { patientAccounts: { some: { userId } } } },
        { appointment: { createdBy: userId } },
      ],
    });
  }

  private async listInvoices(where: Prisma.InvoiceWhereInput, limit?: number) {
    const invoices = await this.prisma.invoice.findMany({
      where,
      include: {
        patient: { include: { user: true } },
        appointment: {
          include: {
            doctor: { include: { user: true } },
            treatmentMethod: { include: { service: true } },
          },
        },
        treatmentPlan: {
          include: { doctor: { include: { user: true } } },
        },
        treatmentPlanStep: {
          include: { doctor: { include: { user: true } } },
        },
        payments: {
          where: { status: PaymentStatus.SUCCESS },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: [{ issuedAt: 'desc' }, { invoiceCode: 'desc' }],
      ...(limit ? { take: limit } : {}),
    });

    const consultationIds = invoices.flatMap((invoice) =>
      Array.isArray(invoice.items)
        ? invoice.items
            .map((item) =>
              typeof item === 'object' && item
                ? asText((item as Record<string, unknown>).videoConsultationId)
                : '',
            )
            .filter(Boolean)
        : [],
    );
    const consultations = consultationIds.length
      ? await this.prisma.videoConsultation.findMany({
          where: { id: { in: [...new Set(consultationIds)] } },
          select: {
            id: true,
            doctor: { select: { user: { select: { fullName: true } } } },
          },
        })
      : [];
    const consultationDoctors = new Map(
      consultations.map((row) => [row.id, row.doctor.user.fullName]),
    );

    return invoices.map((invoice) => {
      const paidAmount = invoice.payments.reduce(
        (sum, p) => sum + Number(p.amount),
        0,
      );
      const finalAmount = Number(invoice.finalAmount);
      const remainingAmount = Number(
        Math.max(0, finalAmount - paidAmount).toFixed(2),
      );
      const lastMethod = invoice.payments[0]?.paymentMethod;
      const consultationId = Array.isArray(invoice.items)
        ? invoice.items
            .map((item) =>
              typeof item === 'object' && item
                ? asText((item as Record<string, unknown>).videoConsultationId)
                : '',
            )
            .find(Boolean)
        : undefined;
      const doctorName =
        invoice.appointment?.doctor?.user?.fullName ??
        invoice.treatmentPlanStep?.doctor?.user?.fullName ??
        invoice.treatmentPlan?.doctor?.user?.fullName ??
        (consultationId ? consultationDoctors.get(consultationId) : null) ??
        null;

      return {
        id: invoice.id,
        invoice_code: invoice.invoiceCode,
        invoice_type: invoice.invoiceType,
        patient_id: invoice.patientId,
        patient_name:
          invoice.patient.fullName ??
          invoice.patient.user?.fullName ??
          'Bệnh nhân',
        doctor_name: doctorName,
        service_name:
          invoice.appointment?.treatmentMethod?.service?.name ?? null,
        treatment_method_name:
          invoice.appointment?.treatmentMethod?.name ?? null,
        scheduled_at: invoice.appointment?.scheduledAt?.toISOString() ?? null,
        issued_at: (invoice.issuedAt ?? new Date()).toISOString(),
        subtotal: Number(invoice.subtotal),
        discount_amount: Number(invoice.discountAmount),
        final_amount: finalAmount,
        paid_amount: Number(paidAmount.toFixed(2)),
        remaining_amount: remainingAmount,
        status: this.mapInvoiceStatus(invoice.status),
        payment_method: lastMethod,
        payment_option:
          invoice.invoiceType === InvoiceType.DEPOSIT
            ? 'DEPOSIT_30_PERCENT'
            : invoice.invoiceType === InvoiceType.FINAL_PAYMENT
              ? 'BALANCE_AFTER_DEPOSIT'
              : invoice.invoiceType === InvoiceType.STEP_PAYMENT
                ? 'STEP_PAYMENT'
                : 'PAY_AT_COUNTER',
        items: this.normalizeItems(invoice.items),
      };
    });
  }

  private mapInvoiceStatus(status: InvoiceStatus) {
    if (status === InvoiceStatus.PAID) {
      return 'PAID';
    }

    if (
      status === InvoiceStatus.CANCELLED ||
      status === InvoiceStatus.REFUNDED
    ) {
      return 'CANCELLED';
    }

    if (status === InvoiceStatus.PARTIALLY_PAID) {
      return 'PARTIAL';
    }

    return 'UNPAID';
  }

  private normalizeItems(items: unknown) {
    if (!Array.isArray(items)) {
      return [];
    }

    return items.map((item) => {
      const data = item as Record<string, unknown>;
      // Hoá đơn tư vấn video lưu title/price/quantity; hoá đơn khác lưu description/unit_price/qty
      const qty = Number(data.qty ?? data.quantity ?? 1);
      const unitPrice = Number(
        data.unit_price ?? data.unitPrice ?? data.price ?? 0,
      );

      return {
        service_id: asText(data.service_id ?? data.serviceId),
        description: asText(
          data.description ?? data.name ?? data.title,
          'Dịch vụ',
        ),
        qty,
        unit_price: unitPrice,
        amount: Number(data.amount ?? qty * unitPrice),
      };
    });
  }
}
