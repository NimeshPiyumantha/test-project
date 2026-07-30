/**
 * Ported from `sago-mente-backend/src/modules/industry/industry.service.ts`.
 * Logic verbatim; seams: ApiError→ApiException, Industry static→injected model.
 *
 * `deleteIndustry` guards on providers still referencing the industry. The
 * provider module is NOT yet ported, so — rather than register a second Provider
 * model here (which would violate single-ownership) — the reference count reads
 * the `providers` collection directly through the shared connection. This is a
 * documented seam: when the provider module lands, route this through its
 * exported service and delete the raw query. Behaviour is identical: it counts
 * providers whose `industry` equals this id (cast to ObjectId, as Mongoose did).
 */
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import { Industry, type IndustryDocument } from '../domain/industry.schema';

@Injectable()
export class IndustryService {
  constructor(
    @InjectModel(Industry.name) private readonly model: Model<IndustryDocument>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /** Resolve an industry input (ObjectId string or name) → ObjectId string. */
  async resolveIndustryInput(input: unknown): Promise<string | null> {
    if (input == null) return null;
    const value = typeof input === 'string' ? input.trim() : '';
    if (!value) return null;

    if (Types.ObjectId.isValid(value) && value.length === 24) {
      const exists = await this.model.exists({ _id: value });
      if (!exists) throw ApiException.badRequest(`Unknown industry id: ${value}`);
      return value;
    }
    const byName = await this.model.findOne({ name: value.trim() });
    if (!byName) throw ApiException.badRequest(`Unknown industry: ${value}`);
    return String(byName._id);
  }

  /** Lenient variant: returns null instead of throwing for an unknown value. */
  async resolveKnownIndustryInput(input: unknown): Promise<string | null> {
    try {
      return await this.resolveIndustryInput(input);
    } catch (error) {
      if (error instanceof ApiException && error.statusCode === 400) return null;
      throw error;
    }
  }

  async listIndustries() {
    return this.model.find().sort({ displayOrder: 1, name: 1 }).lean();
  }

  /**
   * The 3-letter code for an industry id, or null. Consumed by the membership
   * generator (organisation-user suffix) — the `Industry.findById(id).select('code')`
   * lookup from the backend's membership lib, routed through this service so
   * membership never touches the Industry model directly.
   */
  async getIndustryCode(industryId?: string | null): Promise<string | null> {
    if (!industryId) return null;
    const ind = await this.model.findById(industryId).select('code').lean();
    return ind?.code ?? null;
  }

  async createIndustry(data: {
    name: string;
    code?: string;
    displayOrder?: number;
  }) {
    const exists = await this.model.findOne({ name: data.name.trim() });
    if (exists) throw ApiException.conflict('Industry already exists');

    return this.model.create({
      name: data.name.trim(),
      ...(data.code ? { code: data.code } : {}),
      displayOrder: data.displayOrder ?? 0,
    });
  }

  async updateIndustry(
    id: string,
    data: { name?: string; code?: string; displayOrder?: number },
  ) {
    const industry = await this.model.findById(id);
    if (!industry) throw ApiException.notFound('Industry not found');

    if (data.name) {
      const duplicate = await this.model.findOne({
        name: data.name.trim(),
        _id: { $ne: id },
      });
      if (duplicate) throw ApiException.conflict('Industry already exists');
    }

    industry.set({
      ...(data.name !== undefined ? { name: data.name.trim() } : {}),
      ...(data.code !== undefined ? { code: data.code } : {}),
      ...(data.displayOrder !== undefined
        ? { displayOrder: data.displayOrder }
        : {}),
    });
    await industry.save();
    return industry;
  }

  async deleteIndustry(id: string): Promise<void> {
    const industry = await this.model.findById(id);
    if (!industry) throw ApiException.notFound('Industry not found');

    // SEAM (see file header): direct `providers` count until the provider module
    // is ported. `industry` is an ObjectId ref on Provider, so cast to match.
    const industryRef = Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : id;
    const refCount = await this.connection
      .collection('providers')
      .countDocuments({ industry: industryRef });
    if (refCount > 0) {
      throw ApiException.conflict(
        'Cannot delete an industry that providers still use',
      );
    }
    await this.model.findByIdAndDelete(id);
  }
}
