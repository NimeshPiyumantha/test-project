/**
 * Ported from `sago-mente-backend/src/lib/membership.ts`.
 *
 * Format: `{ISO2}-{ROLE}-{NNNNN}-{SUFFIX}`, per-role running number, generated
 * once and immutable. Seams: `nextSequence` → CounterService; the industry-code
 * lookup → IndustryService.getIndustryCode (so membership never imports the
 * Industry model). The country resolution (countries-list) is copied verbatim.
 */
import { Injectable } from '@nestjs/common';
import { countries } from 'countries-list';
import { CounterService } from '../../common/counter/counter.service';
import { IndustryService } from '../industry/application/industry.service';

export type MembershipRole = 'PV' | 'UR';

const GENDER_LETTER: Record<string, string> = {
  Female: 'F',
  Male: 'M',
  'Non-binary': 'N',
  'Prefer not to say': 'D',
};

export function genderLetter(gender?: string | null): string {
  if (!gender) return 'X';
  return GENDER_LETTER[gender] ?? 'X';
}

// Canonical country name → ISO2, built once (same countries-list data the apps use).
const NAME_TO_ISO2 = new Map<string, string>();
for (const [iso, data] of Object.entries(countries)) {
  NAME_TO_ISO2.set(data.name.trim().toLowerCase(), iso);
}

function dialToIso2(dial?: string | null): string | null {
  if (!dial) return null;
  const digits = dial.replace(/\D/g, '');
  if (!digits) return null;
  const num = Number(digits);
  for (const [iso, data] of Object.entries(countries)) {
    if ((data.phone as number[]).includes(num)) return iso;
  }
  return null;
}

/** Resolve ISO2 from nationality (preferred) or dial code (fallback); "XX" if none. */
export function resolveCountryIso2(opts: {
  nationality?: string | null;
  dialCode?: string | null;
}): string {
  const byName = opts.nationality
    ? NAME_TO_ISO2.get(opts.nationality.trim().toLowerCase())
    : undefined;
  if (byName) return byName;
  return dialToIso2(opts.dialCode) ?? 'XX';
}

@Injectable()
export class MembershipService {
  constructor(
    private readonly counters: CounterService,
    private readonly industries: IndustryService,
  ) {}

  async generateMembershipNo(opts: {
    role: MembershipRole;
    nationality?: string | null;
    dialCode?: string | null;
    isOrganisation: boolean;
    gender?: string | null;
    /** Industry ObjectId string — only used for organisation users. */
    industryId?: string | null;
  }): Promise<string> {
    const country = resolveCountryIso2({
      nationality: opts.nationality,
      dialCode: opts.dialCode,
    });

    let suffix: string;
    if (opts.role === 'PV') {
      suffix = opts.isOrganisation ? 'OG' : genderLetter(opts.gender);
    } else if (opts.isOrganisation) {
      suffix = (await this.industries.getIndustryCode(opts.industryId)) ?? 'OG';
    } else {
      suffix = genderLetter(opts.gender);
    }

    const seq = await this.counters.nextSequence(`membership-${opts.role}`);
    return `${country}-${opts.role}-${String(seq).padStart(5, '0')}-${suffix}`;
  }
}
