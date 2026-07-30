/**
 * Ported from industry.controller.ts + industry.routes.ts.
 * Base path (frozen): /api/v1/industries
 *
 *   GET    /       @Public
 *   POST   /       @Roles('admin')
 *   PUT    /:id     @Roles('admin')   ┐ same handler + validation
 *   PATCH  /:id     @Roles('admin')   ┘
 *   DELETE /:id     @Roles('admin')
 */
import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { Public } from '../../../common/decorators/public.decorator';
import { Roles } from '../../../common/auth/roles.decorator';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { IndustryService } from '../application/industry.service';
import {
  createIndustrySchema,
  updateIndustrySchema,
  type CreateIndustryBody,
  type UpdateIndustryBody,
} from '../dto/industry.validation';

@Controller('industries')
export class IndustryController {
  constructor(private readonly service: IndustryService) {}

  @Public()
  @Get()
  async getIndustries() {
    return ApiResponse.success(await this.service.listIndustries());
  }

  @Roles('admin')
  @Post()
  async createIndustry(
    @Body(new ZodBodyPipe(createIndustrySchema)) body: CreateIndustryBody,
  ) {
    const data = await this.service.createIndustry(body);
    return ApiResponse.created(data, 'Industry created successfully');
  }

  @Roles('admin')
  @Put(':id')
  async updateViaPut(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateIndustrySchema)) body: UpdateIndustryBody,
  ) {
    const data = await this.service.updateIndustry(id, body);
    return ApiResponse.success(data, 'Industry updated successfully');
  }

  @Roles('admin')
  @Patch(':id')
  async updateViaPatch(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateIndustrySchema)) body: UpdateIndustryBody,
  ) {
    const data = await this.service.updateIndustry(id, body);
    return ApiResponse.success(data, 'Industry updated successfully');
  }

  @Roles('admin')
  @Delete(':id')
  async deleteIndustry(@Param('id') id: string) {
    await this.service.deleteIndustry(id);
    return ApiResponse.noContent();
  }
}
