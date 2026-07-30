/**
 * Ported from `sago-mente-backend/src/modules/category/category.service.ts`.
 * Logic is copied verbatim; the only seams are `ApiError`→`ApiException`,
 * `Category.<static>`→ the injected model, and `Category.findByName(x)` inlined
 * as `findOne({ name: x.trim() })` (the static's body). Reference data, so the
 * model is injected directly into the service — no repository (plan §4.2 rule 4).
 */
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import { Category, type CategoryDocument } from '../domain/category.schema';
import type { CategoryDTO, CategoryWithChildren } from '../category.types';

/** Build a parent→children tree from a flat list (ported verbatim). */
function buildTree(categories: Record<string, unknown>[]): unknown[] {
  const map = new Map<string, Record<string, unknown>>();
  const tree: Record<string, unknown>[] = [];

  for (const category of categories) {
    map.set(String((category as { _id: unknown })._id), {
      ...category,
      children: [],
    });
  }
  for (const category of categories) {
    const node = map.get(String((category as { _id: unknown })._id))!;
    const parentId = (category as { parentID?: unknown }).parentID
      ? String((category as { parentID: unknown }).parentID)
      : undefined;
    if (parentId && map.has(parentId)) {
      (map.get(parentId)!.children as unknown[]).push(node);
    } else {
      tree.push(node);
    }
  }
  return tree;
}

@Injectable()
export class CategoryService {
  constructor(
    @InjectModel(Category.name) private readonly model: Model<CategoryDocument>,
  ) {}

  /**
   * Resolve mixed category inputs (ObjectId strings or names) → ObjectId strings.
   * Exported for the provider / proposal / custom-request modules when they port.
   */
  async resolveCategoryInputs(inputs: unknown): Promise<string[]> {
    if (!Array.isArray(inputs) || inputs.length === 0) return [];
    const raw = inputs
      .map((v) => (typeof v === 'string' ? v.trim() : ''))
      .filter(Boolean);
    if (raw.length === 0) return [];

    const resolved = new Set<string>();
    const unresolvedNames: string[] = [];
    for (const entry of raw) {
      if (Types.ObjectId.isValid(entry) && entry.length === 24) {
        resolved.add(entry);
      } else {
        unresolvedNames.push(entry);
      }
    }

    if (unresolvedNames.length > 0) {
      const byName = await this.model
        .find({ name: { $in: unresolvedNames } })
        .select('_id name')
        .lean();
      const foundNames = new Set(byName.map((c) => c.name));
      const missing = unresolvedNames.filter((n) => !foundNames.has(n));
      if (missing.length > 0) {
        throw ApiException.badRequest(
          `Unknown service category/categories: ${missing.join(', ')}`,
        );
      }
      for (const c of byName) resolved.add(String(c._id));
    }

    const idList = Array.from(resolved);
    if (idList.length > 0) {
      const existing = await this.model
        .find({ _id: { $in: idList } })
        .select('_id')
        .lean();
      const existingSet = new Set(existing.map((c) => String(c._id)));
      const missing = idList.filter((id) => !existingSet.has(id));
      if (missing.length > 0) {
        throw ApiException.badRequest(
          `Unknown service category id(s): ${missing.join(', ')}`,
        );
      }
    }
    return Array.from(resolved);
  }

  async createCategory(data: { name: string; parentID?: string | null }) {
    const exists = await this.model.findOne({ name: data.name.trim() });
    if (exists) throw ApiException.conflict('Category already exists');

    if (data.parentID) {
      const parentExists = await this.model.findById(data.parentID);
      if (!parentExists) throw ApiException.badRequest('Parent category not found');
    }
    return this.model.create({
      name: data.name.trim(),
      parentID: data.parentID ?? null,
    });
  }

  async providerCreateSubCategory(data: { name: string; parentID: string }) {
    if (!data.parentID) {
      throw ApiException.badRequest(
        'Parent category ID is required — providers can only create sub-categories',
      );
    }
    const parent = await this.model.findById(data.parentID);
    if (!parent) throw ApiException.badRequest('Parent category not found');

    const exists = await this.model.findOne({ name: data.name.trim() });
    if (exists) throw ApiException.conflict('Category already exists');

    return this.model.create({
      name: data.name.trim(),
      parentID: data.parentID,
    });
  }

  async getCategories(
    format?: string,
    options: { includeInactive?: boolean } = {},
  ) {
    const filter = options.includeInactive ? {} : { isActive: { $ne: false } };
    const categories = await this.model.find(filter).sort({ name: 1 }).lean();
    if (format === 'flat') return categories;
    if (format === 'tree') return buildTree(categories as Record<string, unknown>[]);
    return categories;
  }

  async getCategoryById(id: string): Promise<CategoryWithChildren> {
    const category = await this.model.findById(id).lean();
    if (!category) throw ApiException.notFound('Category not found');

    const children = await this.model.find({ parentID: id }).lean();
    const formattedChildren: CategoryDTO[] = children.map((c) => ({
      _id: c._id.toString(),
      name: c.name,
      parentID: c.parentID ? c.parentID.toString() : null,
      isActive: c.isActive !== false,
    }));

    return {
      _id: category._id.toString(),
      name: category.name,
      parentID: category.parentID ? category.parentID.toString() : null,
      isActive: category.isActive !== false,
      children: formattedChildren,
    };
  }

  async updateCategory(
    id: string,
    data: { name?: string; parentID?: string | null; isActive?: boolean },
  ) {
    const category = await this.model.findById(id);
    if (!category) throw ApiException.notFound('Category not found');

    if (data.name) {
      const duplicate = await this.model.findOne({
        name: data.name.trim(),
        _id: { $ne: id },
      });
      if (duplicate) throw ApiException.conflict('Category already exists');
    }

    if (data.parentID !== undefined) {
      if (data.parentID === id) {
        throw ApiException.badRequest('A category cannot be its own parent');
      }
      if (data.parentID) {
        const parentExists = await this.model.findById(data.parentID);
        if (!parentExists) {
          throw ApiException.badRequest('Parent category not found');
        }
      }
    }

    category.set({
      ...(data.name !== undefined ? { name: data.name.trim() } : {}),
      ...(data.parentID !== undefined ? { parentID: data.parentID } : {}),
      ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
    });
    await category.save();
    return category;
  }

  async deleteCategory(id: string): Promise<void> {
    const category = await this.model.findById(id);
    if (!category) throw ApiException.notFound('Category not found');

    const childrenCount = await this.model.countDocuments({ parentID: id });
    if (childrenCount > 0) {
      throw ApiException.conflict(
        'Cannot delete a category that has child categories',
      );
    }
    await this.model.findByIdAndDelete(id);
  }
}
