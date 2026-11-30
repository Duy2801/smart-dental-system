import { Module } from '@nestjs/common';
import { ClinicConfigModule } from '../clinic-config/clinic-config.module';
import { MailModule } from '../mail/mail.module';
import { PaymentModule } from '../payment/payment.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SocketModule } from '../socket/socket.module';
import { ConsultationAdminController } from './consultation-admin.controller';
import { ConsultationAdminService } from './consultation-admin.service';
import { VideoConsultationController } from './video-consultation.controller';
import { VideoConsultationService } from './video-consultation.service';

@Module({
  imports: [
    PrismaModule,
    PaymentModule,
    ClinicConfigModule,
    MailModule,
    SocketModule,
  ],
  controllers: [VideoConsultationController, ConsultationAdminController],
  providers: [VideoConsultationService, ConsultationAdminService],
  exports: [VideoConsultationService],
})
export class VideoConsultationModule {}
