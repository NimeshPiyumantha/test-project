/**
 * Ported from `sago-mente-backend/src/modules/admin/settings.service.ts`.
 * Logic copied verbatim. Seams:
 *   - `SystemSettings` default-export model → injected model (@InjectModel).
 *   - `appConfig.inactivity.thresholdDays` → `ConfigService.get('INACTIVITY_THRESHOLD_DAYS')`
 *     (backend default: env `INACTIVITY_THRESHOLD_DAYS ?? "30"`).
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Env } from '../../../config/env.schema';
import {
  ISystemSettings,
  SETTINGS_ID,
  SYSTEM_SETTINGS_MODEL,
} from '../domain/settings.schema';

export interface SystemSettingsView {
  inactivityThresholdDays: number;
  /** Whether the effective value comes from an admin override or the config default. */
  inactivityThresholdSource: 'admin' | 'default';
  updatedAt: Date | null;
}

@Injectable()
export class SettingsService {
  constructor(
    @InjectModel(SYSTEM_SETTINGS_MODEL)
    private readonly settingsModel: Model<ISystemSettings>,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private defaultThresholdDays(): number {
    return this.config.get('INACTIVITY_THRESHOLD_DAYS', { infer: true });
  }

  /** The admin-facing settings snapshot (effective values + provenance). */
  async getSystemSettings(): Promise<SystemSettingsView> {
    const doc = await this.settingsModel.findById(SETTINGS_ID).lean();
    const override = doc?.inactivityThresholdDays;
    const hasOverride = typeof override === 'number' && override > 0;
    return {
      inactivityThresholdDays: hasOverride ? override : this.defaultThresholdDays(),
      inactivityThresholdSource: hasOverride ? 'admin' : 'default',
      updatedAt: doc?.updatedAt ?? null,
    };
  }

  /**
   * Effective inactivity threshold in days — the admin override when set,
   * otherwise the app.config/env default. Used by the inactive-accounts worker
   * and the admin list endpoint so both agree on "inactive".
   */
  async getInactivityThresholdDays(): Promise<number> {
    const doc = await this.settingsModel.findById(SETTINGS_ID).lean();
    const override = doc?.inactivityThresholdDays;
    return typeof override === 'number' && override > 0
      ? override
      : this.defaultThresholdDays();
  }

  /**
   * Update system settings. `inactivityThresholdDays: null` clears the override
   * and reverts to the config default.
   */
  async updateSystemSettings(
    input: { inactivityThresholdDays?: number | null },
    updatedBy: string,
  ): Promise<SystemSettingsView> {
    const $set: Record<string, unknown> = { updatedBy };
    if (input.inactivityThresholdDays !== undefined) {
      $set.inactivityThresholdDays = input.inactivityThresholdDays;
    }
    await this.settingsModel.findByIdAndUpdate(
      SETTINGS_ID,
      { $set },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    return this.getSystemSettings();
  }
}
