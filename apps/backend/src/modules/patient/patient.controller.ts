import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/curent-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { CreateManagedPatientDto } from './dto/create-managed-patient.dto';
import { CreatePatientDto } from './dto/create-patient.dto';
import { UpdatePatientDto } from './dto/update-patient.dto';
import { PatientService } from './patient.service';

@ApiTags('Patient')
@ApiBearerAuth()
@Controller(['patients', 'admin/patients'])
export class PatientController {
  constructor(private readonly patientService: PatientService) {}

  // ---------------------------------------------------------------------------
  // 1. Static Routes (Must be declared before any parameterized :id routes)
  // ---------------------------------------------------------------------------

  @Get('me/profiles')
  @Roles('PATIENT')
  @UseGuards(JwtAuthGuard, RolesGuard)
  getMyPatientProfiles(@CurrentUser() user: AuthenticatedUser) {
    return this.patientService.getManagedPatientProfiles(user.userId);
  }

  @Post('me/profiles')
  @Roles('PATIENT')
  @UseGuards(JwtAuthGuard, RolesGuard)
  createMyPatientProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateManagedPatientDto,
  ) {
    return this.patientService.createManagedPatientProfile(user.userId, dto);
  }

  @Get('me/records')
  @Roles('PATIENT')
  @UseGuards(JwtAuthGuard, RolesGuard)
  getMyRecords(
    @CurrentUser() user: AuthenticatedUser,
    @Query('patientId') patientId?: string,
  ) {
    return this.patientService.getMyRecords(user.userId, patientId);
  }

  @Get('me/records/summary')
  @Roles('PATIENT')
  @UseGuards(JwtAuthGuard, RolesGuard)
  getMyRecordsSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Query('patientId') patientId?: string,
  ) {
    return this.patientService.getMyRecordsSummary(user.userId, patientId);
  }

  @Get('me/records/plans')
  @Roles('PATIENT')
  @UseGuards(JwtAuthGuard, RolesGuard)
  getMyRecordsPlans(
    @CurrentUser() user: AuthenticatedUser,
    @Query('patientId') patientId?: string,
  ) {
    return this.patientService.getMyRecordsPlans(user.userId, patientId);
  }

  @Patch('me')
  @Roles('PATIENT')
  @UseGuards(JwtAuthGuard, RolesGuard)
  updateMyProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdatePatientDto,
  ) {
    return this.patientService.updateMyProfile(user.userId, dto);
  }

  @Post('send-bulk-reminders')
  @Roles('RECEPTIONIST', 'ADMIN')
  @UseGuards(JwtAuthGuard, RolesGuard)
  sendBulkPeriodicReminders() {
    return this.patientService.sendBulkPeriodicCheckupReminders();
  }

  @Get()
  @Roles('DOCTOR', 'ADMIN', 'RECEPTIONIST')
  @UseGuards(JwtAuthGuard, RolesGuard)
  async findAll(
    @CurrentUser() user: AuthenticatedUser,
    @Query('doctorId') doctorId?: string,
    @Query('search') search?: string,
    @Query('visited') visited?: string,
  ) {
    const isDoctorOnly =
      user.roles.includes('DOCTOR') && !user.roles.includes('ADMIN');

    if (isDoctorOnly) {
      const ownDoctorId = await this.patientService.resolveDoctorIdByUserId(
        user.userId,
      );
      return this.patientService.findPatientsByDoctor(ownDoctorId, search);
    }

    if (doctorId) {
      return this.patientService.findPatientsByDoctor(doctorId, search);
    }
    return this.patientService.findPatients(search, {
      visitedOnly: visited === 'true',
    });
  }

  @Post()
  @Roles('RECEPTIONIST', 'ADMIN')
  @UseGuards(JwtAuthGuard, RolesGuard)
  create(@Body() dto: CreatePatientDto) {
    return this.patientService.createPatient(dto);
  }

  // ---------------------------------------------------------------------------
  // 2. Parameterized Routes (Declared at the end to prevent route shadowing)
  // ---------------------------------------------------------------------------

  @Post(':id/send-welcome')
  @Roles('RECEPTIONIST', 'ADMIN')
  @UseGuards(JwtAuthGuard, RolesGuard)
  sendWelcomeEmail(@Param('id') id: string) {
    return this.patientService.sendWelcomeEmailToPatient(id);
  }

  @Post(':id/send-reminder')
  @Roles('RECEPTIONIST', 'ADMIN')
  @UseGuards(JwtAuthGuard, RolesGuard)
  sendPeriodicReminder(@Param('id') id: string) {
    return this.patientService.sendPeriodicCheckupReminder(id);
  }

  @Patch(':id')
  @Roles('RECEPTIONIST', 'ADMIN')
  @UseGuards(JwtAuthGuard, RolesGuard)
  update(@Param('id') id: string, @Body() dto: UpdatePatientDto) {
    return this.patientService.updatePatient(id, dto);
  }

  @Get(':id')
  @Roles('DOCTOR', 'ADMIN', 'RECEPTIONIST')
  @UseGuards(JwtAuthGuard, RolesGuard)
  async findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query('doctorId') doctorId?: string,
  ) {
    const isDoctorOnly =
      user.roles.includes('DOCTOR') && !user.roles.includes('ADMIN');

    if (isDoctorOnly) {
      const ownDoctorId = await this.patientService.resolveDoctorIdByUserId(
        user.userId,
      );
      return this.patientService.findPatientDetail(id, ownDoctorId);
    }

    return this.patientService.findPatientDetail(id, doctorId);
  }
}
