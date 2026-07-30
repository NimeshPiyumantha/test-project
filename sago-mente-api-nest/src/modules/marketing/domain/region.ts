/**
 * Region taxonomy for CRM segmentation (SAGO Mailer spec §3.1 "Region").
 *
 * WHY THIS FILE EXISTS
 *
 * There was no region taxonomy anywhere in the codebase. Geography was free text
 * (`nationality`, `serviceCountry`, `MarketingContact.location`) plus Provider's
 * three-value `location` enum (local/international/both). Free text cannot be
 * filtered on: "Colombo", "colombo", "Colombo 07" and "COLOMBO DISTRICT" are
 * four different regions to a database and one to a human.
 *
 * GRANULARITY: PROVINCES, NOT DISTRICTS
 *
 * Sri Lanka has 9 provinces and 25 districts. Provinces are the right unit for a
 * marketing filter: 25 options is a scroll, not a choice, and no campaign is
 * meaningfully targeted at Mullaitivu but not Kilinochchi. `district` stays
 * available as free text on the contact for anyone who wants finer detail; it is
 * simply not what "Region" filters on.
 *
 * INTERNATIONAL is a first-class region rather than a null: providers can be
 * `location: "international"`, and "everyone outside Sri Lanka" is a real
 * audience. UNKNOWN is explicit for the same reason — a contact whose region we
 * have never captured is a distinct, and actionable, state.
 */

export enum Region {
  WESTERN = "western",
  CENTRAL = "central",
  SOUTHERN = "southern",
  NORTHERN = "northern",
  EASTERN = "eastern",
  NORTH_WESTERN = "north_western",
  NORTH_CENTRAL = "north_central",
  UVA = "uva",
  SABARAGAMUWA = "sabaragamuwa",
  INTERNATIONAL = "international",
  UNKNOWN = "unknown",
}

export interface RegionDefinition {
  value: Region;
  label: string;
  /** Districts within the province — used to infer a region from free text. */
  districts: string[];
}

export const REGIONS: RegionDefinition[] = [
  {
    value: Region.WESTERN,
    label: "Western",
    districts: ["Colombo", "Gampaha", "Kalutara"],
  },
  {
    value: Region.CENTRAL,
    label: "Central",
    districts: ["Kandy", "Matale", "Nuwara Eliya"],
  },
  {
    value: Region.SOUTHERN,
    label: "Southern",
    districts: ["Galle", "Matara", "Hambantota"],
  },
  {
    value: Region.NORTHERN,
    label: "Northern",
    districts: ["Jaffna", "Kilinochchi", "Mannar", "Vavuniya", "Mullaitivu"],
  },
  {
    value: Region.EASTERN,
    label: "Eastern",
    districts: ["Trincomalee", "Batticaloa", "Ampara"],
  },
  {
    value: Region.NORTH_WESTERN,
    label: "North Western",
    districts: ["Kurunegala", "Puttalam"],
  },
  {
    value: Region.NORTH_CENTRAL,
    label: "North Central",
    districts: ["Anuradhapura", "Polonnaruwa"],
  },
  {
    value: Region.UVA,
    label: "Uva",
    districts: ["Badulla", "Monaragala"],
  },
  {
    value: Region.SABARAGAMUWA,
    label: "Sabaragamuwa",
    districts: ["Ratnapura", "Kegalle"],
  },
  {
    value: Region.INTERNATIONAL,
    label: "International",
    districts: [],
  },
  {
    value: Region.UNKNOWN,
    label: "Not specified",
    districts: [],
  },
];

export const REGION_LABELS: Record<Region, string> = REGIONS.reduce(
  (acc, r) => ({ ...acc, [r.value]: r.label }),
  {} as Record<Region, string>,
);

/** district (lowercased) → region. Built once; inferRegion is called per contact. */
const DISTRICT_TO_REGION = new Map<string, Region>(
  REGIONS.flatMap((r) => r.districts.map((d) => [d.toLowerCase(), r.value] as const)),
);

/**
 * Best-effort region from free-text geography.
 *
 * Used by the CRM sync and by imports, where the only signal is whatever someone
 * typed. Deliberately conservative: it returns UNKNOWN rather than guessing,
 * because a wrong region is worse than an absent one — it silently puts a contact
 * in the wrong campaign, and nobody ever audits a field that looks filled in.
 *
 * Substring matching is intentional: "Colombo 07", "colombo district" and
 * "No. 4, Galle Road, Colombo" should all resolve to Western.
 */
export function inferRegion(input: {
  district?: string | null;
  address?: string | null;
  country?: string | null;
}): Region {
  const country = input.country?.trim().toLowerCase() ?? "";

  // An explicit non-LK country wins outright. Someone in "Colombo, Australia"
  // is international, and address-matching would otherwise claim them as Western.
  if (country && !isSriLanka(country)) return Region.INTERNATIONAL;

  const haystacks = [input.district, input.address].filter(Boolean).map((h) => h!.toLowerCase());

  for (const haystack of haystacks) {
    for (const [district, region] of DISTRICT_TO_REGION) {
      if (haystack.includes(district)) return region;
    }
  }

  return Region.UNKNOWN;
}

function isSriLanka(country: string): boolean {
  return ["sri lanka", "srilanka", "lk", "lka", "ceylon"].includes(country.replace(/\./g, ""));
}

export function isValidRegion(value: unknown): value is Region {
  return typeof value === "string" && Object.values(Region).includes(value as Region);
}
