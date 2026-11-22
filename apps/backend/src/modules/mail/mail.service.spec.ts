import { MailService } from './mail.service';

type SentMail = { subject: string; html: string; text: string };

/** Dùng jsonTransport của nodemailer: chạy toàn bộ bước compile (kể cả plugin) mà không gửi thật */
function createService(clinic: Record<string, string> | null) {
  const config = {
    systemTransport: { jsonTransport: true },
    staffTransport: { jsonTransport: true },
    systemFrom: 'System <system@example.com>',
    clinicFrom: 'Clinic <clinic@example.com>',
    receptionistFrom: 'Reception <reception@example.com>',
    frontendUrl: 'https://patient.example.com',
  };
  const clinicConfigService = clinic
    ? { getClinicConfig: jest.fn().mockResolvedValue(clinic) }
    : { getClinicConfig: jest.fn().mockRejectedValue(new Error('db down')) };
  return new MailService(config as never, clinicConfigService as never);
}

async function send(service: MailService, pending: boolean): Promise<SentMail> {
  const info = (await service.sendAppointmentConfirmation({
    name: 'Nguyễn Văn An',
    email: 'an@example.com',
    appointmentCode: 'APT-20261122-0001',
    serviceName: 'Cạo vôi răng',
    doctorName: 'BS. Nam',
    scheduledAt: '2026-11-30T01:00:00.000Z',
    pending,
  })) as { message: string };
  return JSON.parse(info.message) as SentMail;
}

describe('MailService', () => {
  const clinic = {
    name: 'Nha khoa Smart Dental',
    phone: '0236 123 456',
    email: 'lienhe@smartdental.vn',
    address: '123 Nguyễn Văn Linh, Đà Nẵng',
  };

  it('điền hotline/địa chỉ thật của phòng khám, không còn thông tin giả ghi cứng', async () => {
    const mail = await send(createService(clinic), false);

    expect(mail.html).toContain('0236 123 456');
    expect(mail.html).toContain('123 Nguyễn Văn Linh, Đà Nẵng');
    expect(mail.html).not.toContain('1900 8888');
    expect(mail.html).not.toContain('Sức Khỏe');
    expect(mail.html).not.toContain('<!--CLINIC_');
  });

  it('lịch còn chờ xác nhận thì không được ghi là "đã xác nhận"', async () => {
    const mail = await send(createService(clinic), true);

    expect(mail.subject).toContain('Đã tiếp nhận');
    expect(mail.html).toContain('ĐANG CHỜ XÁC NHẬN');
    expect(mail.html).not.toContain('ĐÃ ĐƯỢC XÁC NHẬN');
    expect(mail.text).not.toContain('đã được xác nhận');
  });

  it('lịch đã xác nhận giữ nội dung xác nhận', async () => {
    const mail = await send(createService(clinic), false);

    expect(mail.subject).toContain('Xác nhận Lịch hẹn');
    expect(mail.html).toContain('ĐÃ ĐƯỢC XÁC NHẬN');
  });

  it('không tải được cấu hình phòng khám thì vẫn gửi, không lộ placeholder', async () => {
    const mail = await send(createService(null), false);

    expect(mail.html).not.toContain('<!--CLINIC_');
    expect(mail.html).toContain('Smart Dental');
  });

  it('escape HTML trong thông tin phòng khám', async () => {
    const mail = await send(
      createService({
        ...clinic,
        address: '<a href="https://evil.test">x</a>',
      }),
      false,
    );

    expect(mail.html).not.toContain('<a href="https://evil.test">');
    expect(mail.html).toContain('&lt;a href=');
  });
});
