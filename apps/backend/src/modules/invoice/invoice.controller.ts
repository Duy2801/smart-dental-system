import {
  Controller,
  Get,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/curent-user.decorator';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { InvoiceQueryDto } from './dto/invoice-query.dto';
import { InvoiceService } from './invoice.service';

@ApiTags('Invoice')
@ApiBearerAuth()
@Controller(['invoices', 'admin/invoices'])
@Roles('RECEPTIONIST', 'ADMIN')
@UseGuards(JwtAuthGuard, RolesGuard)
export class InvoiceController {
  constructor(private readonly invoiceService: InvoiceService) {}

  /** Bệnh nhân xem hoá đơn của mình và người thân (khai báo trước các route khác). */
  @Get('me')
  @Roles('PATIENT')
  findMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query('patientId', new ParseUUIDPipe({ optional: true }))
    patientId?: string,
  ) {
    return this.invoiceService.findForPatientUser(user.userId, patientId);
  }

  @Get()
  findAll(@Query() query: InvoiceQueryDto) {
    return this.invoiceService.findAll(query);
  }
}
