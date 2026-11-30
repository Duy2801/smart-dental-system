import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ConsultationAdminService } from './consultation-admin.service';
import {
  CreateConsultationPackageDto,
  UpdateConsultationPackageDto,
  UpdateDoctorConsultationDto,
} from './dto/consultation-package.dto';

/** Admin quản lý gói tư vấn online (thời lượng, giá) và bác sĩ nhận tư vấn */
@ApiTags('Consultation Admin')
@ApiBearerAuth()
@Controller('admin/consultation')
@Roles('ADMIN')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConsultationAdminController {
  constructor(private readonly service: ConsultationAdminService) {}

  @Get('packages')
  listPackages() {
    return this.service.listPackages();
  }

  @Post('packages')
  createPackage(@Body() dto: CreateConsultationPackageDto) {
    return this.service.createPackage(dto);
  }

  @Patch('packages/:id')
  updatePackage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateConsultationPackageDto,
  ) {
    return this.service.updatePackage(id, dto);
  }

  @Get('doctors')
  listDoctors() {
    return this.service.listDoctors();
  }

  @Patch('doctors/:id')
  updateDoctor(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDoctorConsultationDto,
  ) {
    return this.service.setDoctorAcceptsConsultation(
      id,
      dto.acceptsVideoConsultation,
    );
  }
}
