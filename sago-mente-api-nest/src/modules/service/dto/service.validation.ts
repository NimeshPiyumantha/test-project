import { z } from "zod";

// ── Helpers for multipart form data ─────────────────────────
// Multer sends all body fields as strings. Arrays may arrive as
// JSON strings '["a","b"]' or repeated form fields (already arrays).
const parseArray = (val: unknown) => {
  if (Array.isArray(val)) return val;
  if (typeof val !== "string") return val;
  try {
    const parsed = JSON.parse(val);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [val];
  }
};

const parseBool = (val: unknown) => (val === "true" ? true : val === "false" ? false : val);
const nullableTrimmedString = z.preprocess(
  (val) => (val === "" || val === "null" ? null : val),
  z.string().trim().nullable().optional()
);
const nullableUrlString = z.preprocess(
  (val) => (val === "" || val === "null" ? null : val),
  z.string().url().trim().nullable().optional()
);

const deliveryLocationsSchema = z.preprocess(
  (val) => {
    if (val == null) return val;
    if (typeof val === "object") return val;
    if (typeof val === "string") {
      try {
        return JSON.parse(val);
      } catch {
        return undefined;
      }
    }
    return undefined;
  },
  z
    .object({
      local: z.preprocess(parseBool, z.boolean().optional().default(false)),
      international: z.preprocess(parseBool, z.boolean().optional().default(false)),
    })
    .optional()
    .default({ local: false, international: false })
);

// ── Coerce helpers ──────────────────────────────────────────
const optionalInt = (defaultVal?: number) =>
  z.preprocess(
    (val) => (val != null && val !== "" ? Number(val) : undefined),
    defaultVal != null
      ? z.number().int().min(1).optional().default(defaultVal)
      : z.number().int().min(1).optional()
  );

const currencyEnum = z.enum(["LKR", "MYR", "USD", "EUR", "GBP", "SGD"], {
  errorMap: () => ({
    message: "Currency must be one of LKR, MYR, USD, EUR, GBP, or SGD",
  }),
});
const priceTypeEnum = z.enum(["project_base", "hourly_pay", "fixed_price"]);

// ── Availability & time slots ────────────────────────────────
const parseJsonObject = (val: unknown) => {
  if (val == null) return val;
  if (typeof val === "object") return val;
  if (typeof val === "string") {
    try {
      return JSON.parse(val);
    } catch {
      return undefined;
    }
  }
  return undefined;
};

const availabilitySchema = z.preprocess(
  parseJsonObject,
  z
    .object({
      months: z.array(z.number().int().min(1).max(12)).min(1, "At least one month required"),
      daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1, "At least one day required"),
      weeksOfMonth: z.array(z.number().int().min(1).max(4)).nullable().optional(),
    })
    .nullable()
    .optional()
);

const timeSlotSchema = z.object({
  from: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM format"),
  to: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM format"),
});

const timeSlotsArraySchema = z.preprocess((val) => {
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      return JSON.parse(val);
    } catch {
      return undefined;
    }
  }
  return val;
}, z.array(timeSlotSchema).optional());

// ── Address schema ──────────────────────────────────────────
const addressSchema = z.preprocess(
  parseJsonObject,
  z
    .object({
      street: z.string().min(1, "Street is required").trim(),
      city: z.string().min(1, "City is required").trim(),
      state: z.string().trim().nullable().optional(),
      postalCode: z.string().trim().nullable().optional(),
      country: z.string().min(1, "Country is required").trim(),
    })
    .nullable()
    .optional()
);

function detailNeedsFixedAddress(detail: unknown): boolean {
  return (
    detail === "provider_location" || detail === "provider_location_online"
  );
}

// ── Create schema ───────────────────────────────────────────
export const createServiceSchema = z.object({
  body: z
    .object({
      parentCategoryId: z.string().min(1, "Parent category ID is required"),
      subCategoryId: z.string().nullable().optional(),

      subject: z.string().min(1, "Subject is required").trim(),
      objectives: z.string().min(1, "Objectives are required").trim(),
      description: z.string().min(1, "Description is required").trim(),

      targetGroup: z.string().min(1, "Target group is required").trim(),
      keywords: z.preprocess(parseArray, z.array(z.string().trim()).default([])),

      minPax: optionalInt(1),
      maxPax: optionalInt(),

      price: z.coerce.number().min(0, "Price cannot be negative"),
      currency: currencyEnum.default("MYR"),
      priceType: priceTypeEnum,

      maxBookingsPerSlot: z.preprocess(
        (val) => (val != null && val !== "" ? Number(val) : undefined),
        z.number().int().min(1).optional().default(1)
      ),

      deliveryMethod: z.enum(["online", "on_site", "hybrid"]),
      deliveryModeDetail: z
        .enum([
          "provider_location",
          "provider_location_online",
          "customer_location",
          "online_only",
          "customer_location_online",
        ])
        .nullable()
        .optional(),
      providerMapLink: nullableUrlString,
      onlinePlatform: nullableTrimmedString,
      onlineJoinDetails: nullableTrimmedString,
      deliveryLanguages: z.preprocess(
        parseArray,
        z.array(z.string().trim()).min(1, "At least one delivery language is required")
      ),
      deliveryLocations: deliveryLocationsSchema,
      serviceCountry: nullableTrimmedString,
      address: addressSchema,

      // Service period — provider defines when the service runs
      startDate: z.string().min(1, "Start date is required"),
      endDate: z.string().min(1, "End date is required"),

      availability: availabilitySchema,
      timeSlots: timeSlotsArraySchema,

      // ── Service type & training-program fields ──────────────
      serviceType: z.string().trim().optional().default("service"),
      title: nullableTrimmedString,
      curriculum: nullableTrimmedString,
      level: nullableTrimmedString,
      totalDuration: nullableTrimmedString,
      prerequisites: nullableTrimmedString,
      totalLessons: optionalInt(),
      totalModules: optionalInt(),
      maxEnrollments: optionalInt(),
      learningOutcomes: z.preprocess(parseArray, z.array(z.string().trim()).default([])),

      status: z.enum(["draft", "active", "archived"]).optional().default("draft"),
    })
    .superRefine((data, ctx) => {
      if (
        data.status !== "draft" &&
        detailNeedsFixedAddress(data.deliveryModeDetail) &&
        !data.address
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Address is required for services delivered at your location",
          path: ["address"],
        });
      }

      // Training programs need a curriculum and a level so they can be enrolled.
      if (data.serviceType === "training_program") {
        if (!data.curriculum || data.curriculum.trim() === "") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Curriculum is required for training programs",
            path: ["curriculum"],
          });
        }
        if (!data.level) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Level is required for training programs",
            path: ["level"],
          });
        }
      }
    }),
});

// ── Update schema (all fields optional) ─────────────────────
export const updateServiceSchema = z.object({
  body: z
    .object({
      parentCategoryId: z.string().min(1).optional(),
      subCategoryId: z.string().nullable().optional(),

      subject: z.string().min(1).trim().optional(),
      objectives: z.string().min(1).trim().optional(),
      description: z.string().min(1).trim().optional(),

      targetGroup: z.string().min(1).trim().optional(),
      keywords: z.preprocess(parseArray, z.array(z.string().trim()).optional()),

      minPax: optionalInt(),
      maxPax: optionalInt(),

      price: z.preprocess(
        (val) => (val != null && val !== "" ? Number(val) : undefined),
        z.number().min(0).optional()
      ),
      currency: currencyEnum.optional(),
      priceType: priceTypeEnum.optional(),

      maxBookingsPerSlot: z.preprocess(
        (val) => (val != null && val !== "" ? Number(val) : undefined),
        z.number().int().min(1).optional()
      ),

      deliveryMethod: z.enum(["online", "on_site", "hybrid"]).optional(),
      deliveryModeDetail: z
        .enum([
          "provider_location",
          "provider_location_online",
          "customer_location",
          "online_only",
          "customer_location_online",
        ])
        .nullable()
        .optional(),
      providerMapLink: nullableUrlString,
      onlinePlatform: nullableTrimmedString,
      onlineJoinDetails: nullableTrimmedString,
      deliveryLanguages: z.preprocess(parseArray, z.array(z.string().trim()).min(1).optional()),
      deliveryLocations: deliveryLocationsSchema.optional(),
      serviceCountry: nullableTrimmedString,
      address: addressSchema,

      startDate: z.string().optional(),
      endDate: z.string().optional(),

      availability: availabilitySchema,
      timeSlots: timeSlotsArraySchema,

      // ── Service type & training-program fields ──────────────
      serviceType: z.string().trim().optional(),
      title: nullableTrimmedString,
      curriculum: nullableTrimmedString,
      level: nullableTrimmedString,
      totalDuration: nullableTrimmedString,
      prerequisites: nullableTrimmedString,
      totalLessons: optionalInt(),
      totalModules: optionalInt(),
      maxEnrollments: optionalInt(),
      learningOutcomes: z.preprocess(parseArray, z.array(z.string().trim()).optional()),

      status: z.enum(["draft", "active", "archived"]).optional(),
    })
    .superRefine((data, ctx) => {
      if (
        data.status !== "draft" &&
        detailNeedsFixedAddress(data.deliveryModeDetail) &&
        data.address === null
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Address is required for services delivered at your location",
          path: ["address"],
        });
      }
    }),
});

// ── Query schema ────────────────────────────────────────────
export const serviceQuerySchema = z.object({
  query: z.object({
    status: z.enum(["draft", "active", "archived"]).optional(),
    serviceType: z.string().optional(),
    parentCategoryId: z.string().optional(),
    subCategoryId: z.string().optional(),
    deliveryMethod: z.enum(["online", "on_site", "hybrid"]).optional(),
    // Location is Local / International only — "Global" was removed (change-req 6.1).
    deliveryLocation: z.enum(["local", "international"]).optional(),
    /** Delivery language(s) — repeated `?language=` params (array) or a single
     *  comma-separated value. Matches services offered in ANY of them. */
    language: z.union([z.string(), z.array(z.string())]).optional(),
    /** Minimum provider years of experience (services whose provider has >= N years). */
    minExperience: z.coerce.number().int().min(0).max(100).optional(),
    providerId: z.string().optional(),
    search: z.string().optional(),
    minPrice: z.coerce.number().min(0).optional(),
    maxPrice: z.coerce.number().min(0).optional(),
    sort: z.enum(["relevance", "price_asc", "price_desc", "name_asc"]).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});

// ── Inferred body/query types (added for the Nest controller — the schemas
// above are copied VERBATIM from the backend `service.validation.ts`). ───────
export type CreateServiceBody = z.infer<typeof createServiceSchema>['body'];
export type UpdateServiceBody = z.infer<typeof updateServiceSchema>['body'];
export type ServiceQuery = z.infer<typeof serviceQuerySchema>['query'];
