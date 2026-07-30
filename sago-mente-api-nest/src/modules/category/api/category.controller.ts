/**
 * Ported from category.controller.ts + category.routes.ts.
 * Base path (frozen): /api/v1/categories
 *
 *   GET    /            @Public (optional-auth) — admins may ?includeInactive=true
 *   GET    /:id         @Public
 *   POST   /provider    @Roles('provider')
 *   POST   /            @Roles('admin')
 *   PUT    /:id         @Roles('admin')   ┐ same handler + validation
 *   PATCH  /:id         @Roles('admin')   ┘
 *   DELETE /:id         @Roles('admin')
 */
import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Public } from '../../../common/decorators/public.decorator';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { CategoryService } from '../application/category.service';
import {
  createCategorySchema,
  providerCreateSubCategorySchema,
  updateCategorySchema,
  type CreateCategoryBody,
  type ProviderCreateSubCategoryBody,
  type UpdateCategoryBody,
} from '../dto/category.validation';

@Controller('categories')
export class CategoryController {
  constructor(private readonly service: CategoryService) {}

  @Public()
  @Get()
  async getCategories(
    @Query('format') format?: string,
    @Query('includeInactive') includeInactive?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    const isAdmin = user?.role === 'admin' || user?.accountType === 'admin';
    const data = await this.service.getCategories(format, {
      includeInactive: isAdmin && includeInactive === 'true',
    });
    return ApiResponse.success(data);
  }

  @Public()
  @Get(':id')
  async getById(@Param('id') id: string) {
    return ApiResponse.success(await this.service.getCategoryById(id));
  }

  @Roles('provider')
  @Post('provider')
  async providerCreateSubCategory(
    @Body(new ZodBodyPipe(providerCreateSubCategorySchema))
    body: ProviderCreateSubCategoryBody,
  ) {
    const data = await this.service.providerCreateSubCategory(body);
    return ApiResponse.created(data, 'Sub-category created successfully');
  }

  @Roles('admin')
  @Post()
  async createCategory(
    @Body(new ZodBodyPipe(createCategorySchema)) body: CreateCategoryBody,
  ) {
    const data = await this.service.createCategory(body);
    return ApiResponse.created(data, 'Category created successfully');
  }

  @Roles('admin')
  @Put(':id')
  async updateViaPut(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateCategorySchema)) body: UpdateCategoryBody,
  ) {
    const data = await this.service.updateCategory(id, body);
    return ApiResponse.success(data, 'Category updated successfully');
  }

  @Roles('admin')
  @Patch(':id')
  async updateViaPatch(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateCategorySchema)) body: UpdateCategoryBody,
  ) {
    const data = await this.service.updateCategory(id, body);
    return ApiResponse.success(data, 'Category updated successfully');
  }

  @Roles('admin')
  @Delete(':id')
  async deleteCategory(@Param('id') id: string) {
    await this.service.deleteCategory(id);
    return ApiResponse.noContent();
  }
}
