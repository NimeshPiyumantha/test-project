import { z } from "zod";
import {
  IdDocumentType,
  PaymentMethod,
  Salutation,
  Gender,
  BankAccountType,
  PaymentInfoVerificationStatus,
} from "../domain/provider.schema";

const COUNTRY_CODE_RE = /^\+[1-9]\d{0,2}$/;
const LOCAL_PHONE_RE = /^[1-9]\d{6,14}$/;

const countryCodeSchema = z
  .string()
  .trim()
  .min(1, "Country code is required")
  .regex(COUNTRY_CODE_RE, "Use a country code like +94");

const localPhoneNumberSchema = z
  .string()
  .trim()
  .min(1, "Phone number is required")
  .regex(LOCAL_PHONE_RE, "Enter the number without the leading 0");

// Note: files (profilePhoto, cv, video, documents) are handled by multer middleware,
// not validated here. Only JSON body fields are validated.

// ── Helpers for multipart form data ─────────────────────────
// Multipart forms send everything as strings. Arrays may arrive as:
//   - JSON string: '["A","B"]'
//   - Plain string (single value): "A"
//   - Already parsed array: ["A","B"]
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

const industryExperienceSchema = z.object({
  industry: z.string().trim().min(1),
  yearsOfExperience: z.preprocess(
    (val) => (val != null && val !== "" ? Number(val) : val),
    z.number().min(1, "Add at least 1 year of experience").nullable().optional()
  ),
});

const industryExperiencesSchema = z.preprocess(
  parseArray,
  z.array(industryExperienceSchema).optional()
);

// Objects may arrive as JSON strings: '{"key":"value"}'
// Empty strings or non-JSON strings → undefined (skip the field)
const parseObject = (val: unknown) => {
  if (val == null) return val;
  if (typeof val === "object") return val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "" || trimmed === "null" || trimmed === "undefined") return undefined;
    try {
      const parsed = JSON.parse(trimmed);
      return typeof parsed === "object" && parsed !== null ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
};

const parseBool = (val: unknown) => (val === "true" ? true : val === "false" ? false : val);
const providerLocationSchema = z.enum(["local", "international", "both"]);
const emptyStringToUndefined = (value: unknown) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

const normalizeOrganisationInput = (val: unknown) => {
  const parsed = parseObject(val);
  if (!parsed || typeof parsed !== "object") return parsed;

  const org = parsed as Record<string, unknown>;
  const nestedAddress =
    org.address && typeof org.address === "object"
      ? (org.address as Record<string, unknown>)
      : null;

  return {
    ...org,
    email: typeof org.email === "string" ? emptyStringToUndefined(org.email) : org.email,
    addressLine:
      typeof org.addressLine === "string"
        ? org.addressLine
        : typeof nestedAddress?.line1 === "string"
          ? nestedAddress.line1
          : typeof nestedAddress?.addressLine === "string"
            ? nestedAddress.addressLine
            : undefined,
    postalCode:
      typeof org.postalCode === "string"
        ? org.postalCode
        : typeof nestedAddress?.postalCode === "string"
          ? nestedAddress.postalCode
          : undefined,
    countryCode:
      typeof org.countryCode === "string"
        ? org.countryCode
        : typeof nestedAddress?.countryCode === "string"
          ? nestedAddress.countryCode
          : undefined,
  };
};

export const submitProviderSchema = z.object({
  body: z.object({
    // Service
    industry: z.string().min(1, "Industry is required"),
    industries: z.preprocess(parseArray, z.array(z.string().trim().min(1)).optional()),
    industryExperiences: industryExperiencesSchema,
    serviceCategories: z.preprocess(
      parseArray,
      z.array(z.string().min(1)).min(1, "At least one service category is required")
    ),
    isProviderOrg: z.preprocess(parseBool, z.boolean().optional()),
    organisation: z.preprocess(
      normalizeOrganisationInput,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          email: z.string().email().trim().toLowerCase().nullable().optional(),
          registrationNo: z.string().trim().nullable().optional(),
          addressLine: z.string().trim().nullable().optional(),
          postalCode: z.string().trim().nullable().optional(),
          countryCode: z.string().trim().nullable().optional(),
          contactNumber: z.string().trim().nullable().optional(),
        })
        .nullable()
        .optional()
    ),

    // Personal
    salutation: z.nativeEnum(Salutation).nullable().optional(),
    firstName: z.string().min(1, "First name is required").trim(),
    lastName: z.string().min(1, "Last name is required").trim(),
    personalEmail: z.preprocess(
      emptyStringToUndefined,
      z.string().email().trim().toLowerCase().nullable().optional()
    ),
    sstRegistrationNo: z.string().trim().nullable().optional(),
    nationality: z.string().trim().nullable().optional(),
    identity: z.preprocess(
      parseObject,
      z
        .object({
          documentType: z.nativeEnum(IdDocumentType).nullable().optional(),
          documentNumber: z.string().trim().nullable().optional(),
        })
        .optional()
    ),
    contact: z.preprocess(
      parseObject,
      z.object({
        countryCode: countryCodeSchema,
        number: localPhoneNumberSchema,
      })
    ),
    gender: z.nativeEnum(Gender).nullable().optional(),

    // Professional
    serviceLanguages: z.preprocess(parseArray, z.array(z.string()).optional()),
    highestAcademicQual: z.preprocess(
      parseObject,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          yearAwarded: z.string().trim().nullable().optional(),
        })
        .optional()
    ),
    professionalQual: z.preprocess(
      parseObject,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          yearAwarded: z.string().trim().nullable().optional(),
        })
        .optional()
    ),
    yearsOfCareerExperience: z.preprocess(
      (val) => (val != null && val !== "" ? Number(val) : val),
      z.number().min(0).nullable().optional()
    ),
    professionalSummary: z.string().trim().nullable().optional(),
    subCategory: z.string().trim().nullable().optional(),
    location: providerLocationSchema.nullable().optional(),
    serviceCountry: z.string().trim().nullable().optional(),

    // Referral & preferences
    introducerEmail: z.string().email().trim().toLowerCase().nullable().optional(),
    referralCode: z
      .string()
      .trim()
      .max(40)
      .regex(/^[A-Za-z0-9-]+$/, "Invalid referral code")
      .nullable()
      .optional(),
    paymentMethod: z.nativeEnum(PaymentMethod).nullable().optional(),
    optOutPremiumAutoUpgrade: z.preprocess(parseBool, z.boolean().optional()),

    // Payment info
    paymentInfo: z.preprocess(
      parseObject,
      z
        .object({
          payableTo: z.string().trim().nullable().optional(),
          bankName: z.string().trim().nullable().optional(),
          branchName: z.string().trim().nullable().optional(),
          accountNumber: z.string().trim().nullable().optional(),
          accountType: z.nativeEnum(BankAccountType).nullable().optional(),
          swiftCode: z.string().trim().nullable().optional(),
          verificationProof: z
            .object({
              originalName: z.string().trim(),
              storedName: z.string().trim(),
              mimeType: z.string().trim(),
              sizeBytes: z.number().int().nonnegative(),
              url: z.string().url().trim(),
              uploadedAt: z.preprocess(
                (val) => (typeof val === "string" ? new Date(val) : val),
                z.date()
              ),
            })
            .nullable()
            .optional(),
          verificationStatus: z.nativeEnum(PaymentInfoVerificationStatus).optional(),
          verificationRejectionReason: z.string().trim().nullable().optional(),
          verificationSubmittedAt: z.preprocess(
            (val) => (typeof val === "string" || typeof val === "number" ? new Date(val) : val),
            z.date().nullable().optional()
          ),
          verifiedByAdminId: z.string().trim().nullable().optional(),
          verifiedAt: z.preprocess(
            (val) => (typeof val === "string" || typeof val === "number" ? new Date(val) : val),
            z.date().nullable().optional()
          ),
        })
        .optional()
    ),

    // Consent
    agreedToTerms: z.preprocess(
      parseBool,
      z.literal(true, {
        errorMap: () => ({ message: "You must agree to the Terms and Conditions" }),
      })
    ),
  }),
});

// ── Update provider schema (multipart/form-data) ────────────
// Body fields arrive as strings when sent via multipart, so we
// reuse the same preprocess helpers as the submit schema.
export const updateProviderSchema = z.object({
  body: z.object({
    firstName: z.string().min(1).trim().optional(),
    lastName: z.string().min(1).trim().optional(),
    email: z.string().email().trim().toLowerCase().optional(),
    contact: z.preprocess(
      parseObject,
      z
        .object({
          countryCode: z.string().trim(),
          number: z.string().trim(),
        })
        .nullable()
        .optional()
    ),
    gender: z.nativeEnum(Gender).nullable().optional(),
    nationality: z.string().trim().nullable().optional(),
    industry: z.string().min(1).optional(),
    industries: z.preprocess(parseArray, z.array(z.string().trim().min(1)).optional()),
    industryExperiences: industryExperiencesSchema,
    serviceCategories: z.preprocess(
      parseArray,
      z.array(z.string().min(1)).min(1, "At least one service category is required").optional()
    ),
    serviceLanguages: z.preprocess(parseArray, z.array(z.string()).optional()),
    highestAcademicQual: z.preprocess(
      parseObject,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          yearAwarded: z.preprocess(
            (val) => (val != null && val !== "" ? String(val) : val),
            z.string().trim().nullable().optional()
          ),
        })
        .nullable()
        .optional()
    ),
    professionalQual: z.preprocess(
      parseObject,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          yearAwarded: z.preprocess(
            (val) => (val != null && val !== "" ? String(val) : val),
            z.string().trim().nullable().optional()
          ),
        })
        .nullable()
        .optional()
    ),
    yearsOfCareerExperience: z.preprocess(
      (val) => (val != null && val !== "" ? Number(val) : val),
      z.number().min(0).nullable().optional()
    ),
    isProviderOrg: z.preprocess(parseBool, z.boolean().optional()),
    organisation: z.preprocess(
      normalizeOrganisationInput,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          email: z.string().email().trim().toLowerCase().nullable().optional(),
          registrationNo: z.string().trim().nullable().optional(),
          addressLine: z.string().trim().nullable().optional(),
          postalCode: z.string().trim().nullable().optional(),
          countryCode: countryCodeSchema.nullable().optional(),
          contactNumber: localPhoneNumberSchema.nullable().optional(),
        })
        .nullable()
        .optional()
    ),
    professionalSummary: z.string().trim().nullable().optional(),
    subCategory: z.string().trim().nullable().optional(),
    location: providerLocationSchema.nullable().optional(),
    serviceCountry: z.string().trim().nullable().optional(),

    // File removal flags — send "true" to delete an existing file
    // removeDocuments can also be a string (fileId) to remove a specific document
    removeProfilePhoto: z.preprocess(parseBool, z.boolean().optional()),
    removeCv: z.preprocess(parseBool, z.boolean().optional()),
    removeVideo: z.preprocess(parseBool, z.boolean().optional()),
    removeDocuments: z.preprocess(
      (val) => {
        // If it's a non-empty string (fileId), pass it through
        if (typeof val === "string" && val.trim() !== "") return val.trim();
        // Otherwise treat as boolean
        return parseBool(val);
      },
      z.union([z.boolean().optional(), z.string().min(1)]).optional()
    ),
  }),
});

// ── Save provider draft (JSON body, no files, no terms) ────
// Looser than submitProviderSchema: accepts the partial profile that the
// 4-step quick onboarding collects, so a provider can land on the dashboard
// without uploading docs first. The /apply endpoint applies full validation
// when the draft is later promoted to a pending application.
export const saveDraftSchema = z.object({
  body: z.object({
    // Service
    industry: z.string().trim().nullable().optional(),
    industries: z.array(z.string().trim().min(1)).optional(),
    industryExperiences: z.array(industryExperienceSchema).optional(),
    serviceCategories: z
      .array(z.string().min(1))
      .min(1, "At least one service category is required"),
    isProviderOrg: z.boolean().optional(),
    organisation: z.preprocess(
      normalizeOrganisationInput,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          email: z.string().email().trim().toLowerCase().nullable().optional(),
          registrationNo: z.string().trim().nullable().optional(),
          addressLine: z.string().trim().nullable().optional(),
          postalCode: z.string().trim().nullable().optional(),
          countryCode: z.string().trim().nullable().optional(),
          contactNumber: z.string().trim().nullable().optional(),
        })
        .nullable()
        .optional()
    ),

    // Personal
    salutation: z.nativeEnum(Salutation).nullable().optional(),
    firstName: z.string().min(1, "First name is required").trim(),
    lastName: z.string().min(1, "Last name is required").trim(),
    personalEmail: z.preprocess(
      emptyStringToUndefined,
      z.string().email().trim().toLowerCase().nullable().optional()
    ),
    nationality: z.string().trim().nullable().optional(),
    contact: z.object({
      countryCode: countryCodeSchema,
      number: localPhoneNumberSchema,
    }),
    gender: z.nativeEnum(Gender).nullable().optional(),

    // Professional
    serviceLanguages: z.array(z.string()).optional(),
    highestAcademicQual: z
      .object({
        name: z.string().trim().nullable().optional(),
        yearAwarded: z.string().trim().nullable().optional(),
      })
      .optional(),
    professionalQual: z
      .object({
        name: z.string().trim().nullable().optional(),
        yearAwarded: z.string().trim().nullable().optional(),
      })
      .optional(),
    yearsOfCareerExperience: z.number().min(0).nullable().optional(),
    professionalSummary: z.string().trim().nullable().optional(),
    subCategory: z.string().trim().nullable().optional(),
    location: providerLocationSchema.nullable().optional(),
    serviceCountry: z.string().trim().nullable().optional(),

    // Referral
    introducerEmail: z.string().email().trim().toLowerCase().nullable().optional(),
    referralCode: z
      .string()
      .trim()
      .max(40)
      .regex(/^[A-Za-z0-9-]+$/, "Invalid referral code")
      .nullable()
      .optional(),
  }),
});

export const saveOnboardingDraftSchema = z.object({
  body: z.object({
    firstName: z.string().trim().nullable().optional(),
    lastName: z.string().trim().nullable().optional(),
    email: z.preprocess(
      emptyStringToUndefined,
      z.string().email().trim().toLowerCase().nullable().optional()
    ),
    personalEmail: z.preprocess(
      emptyStringToUndefined,
      z.string().email().trim().toLowerCase().nullable().optional()
    ),
    contact: z
      .object({
        countryCode: z.string().trim().nullable().optional(),
        number: z.string().trim().nullable().optional(),
      })
      .optional(),
    gender: z.union([z.nativeEnum(Gender), z.literal(""), z.null()]).optional(),
    nationality: z.string().trim().nullable().optional(),
    industry: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
    industries: z.array(z.string().trim().min(1)).optional(),
    industryExperiences: z.array(industryExperienceSchema).optional(),
    serviceCategories: z.array(z.string().min(1)).optional(),
    serviceLanguages: z.array(z.string().min(1)).optional(),
    location: z.union([providerLocationSchema, z.literal(""), z.null()]).optional(),
    serviceCountry: z.string().trim().nullable().optional(),
    highestAcademicQual: z.string().trim().nullable().optional(),
    professionalQual: z.string().trim().nullable().optional(),
    yearsOfCareerExperience: z.number().min(0).nullable().optional(),
    professionalSummary: z.string().trim().nullable().optional(),
    isProviderOrg: z.boolean().optional(),
    organisation: z.preprocess(
      normalizeOrganisationInput,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          email: z.string().email().trim().toLowerCase().nullable().optional(),
          registrationNo: z.string().trim().nullable().optional(),
          addressLine: z.string().trim().nullable().optional(),
          postalCode: z.string().trim().nullable().optional(),
          countryCode: z.string().trim().nullable().optional(),
          contactNumber: z.string().trim().nullable().optional(),
        })
        .nullable()
        .optional()
    ),
    introducerEmail: z.preprocess(
      emptyStringToUndefined,
      z.string().email().trim().toLowerCase().nullable().optional()
    ),
    agreedToTerms: z.boolean().optional(),
    profilePhotoName: z.preprocess(emptyStringToUndefined, z.string().trim().nullable().optional()),
    cvName: z.preprocess(emptyStringToUndefined, z.string().trim().nullable().optional()),
    certificateNames: z.array(z.string().trim().min(1)).optional(),
  }),
});

export const sendOrganisationEmailVerificationSchema = z.object({
  body: z.object({
    email: z.string().email().trim().toLowerCase(),
    organisation: z.preprocess(
      normalizeOrganisationInput,
      z
        .object({
          name: z.string().trim().nullable().optional(),
          email: z.string().email().trim().toLowerCase().nullable().optional(),
          registrationNo: z.string().trim().nullable().optional(),
          addressLine: z.string().trim().nullable().optional(),
          postalCode: z.string().trim().nullable().optional(),
          countryCode: z.string().trim().nullable().optional(),
          contactNumber: z.string().trim().nullable().optional(),
        })
        .optional()
    ),
  }),
});

export const confirmOrganisationEmailVerificationSchema = z.object({
  body: z.object({
    email: z.string().email().trim().toLowerCase(),
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter the 6-digit verification code"),
  }),
});

// Discriminated union mirrors the FE service contract in
// `services/admin.service.ts:reviewProvider` — each action's required
// fields are baked into the schema, so the two systems can't disagree.
export const reviewProviderSchema = z.object({
  params: z.object({
    id: z.string().min(1, "Provider ID is required"),
  }),
  body: z.discriminatedUnion("action", [
    z.object({ action: z.literal("approve") }),
    z.object({
      action: z.literal("reject"),
      rejectionReason: z
        .string()
        .trim()
        .min(1, "Rejection reason is required")
        .max(2000, "Rejection reason must be 2000 characters or fewer"),
    }),
    z.object({
      action: z.literal("request-changes"),
      feedback: z
        .string()
        .trim()
        .min(1, "Feedback is required")
        .max(2000, "Feedback must be 2000 characters or fewer"),
    }),
  ]),
});

export const sendPersonalEmailVerificationSchema = z.object({
  body: z.object({
    email: z.string().email().trim().toLowerCase(),
  }),
});

export const confirmPersonalEmailVerificationSchema = z.object({
  body: z.object({
    email: z.string().email().trim().toLowerCase(),
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter the 6-digit verification code"),
  }),
});

export const updatePaymentInfoSchema = z.object({
  body: z.object({
    payableTo: z.string().trim().min(1, "Payable to is required"),
    bankName: z.string().trim().min(1, "Bank name is required"),
    branchName: z.string().trim().min(1, "Branch name is required"),
    accountNumber: z.string().trim().min(1, "Account number is required"),
    accountType: z.nativeEnum(BankAccountType).nullable().optional(),
    swiftCode: z.string().trim().nullable().optional(),
  }),
});

export const rejectPaymentInfoSchema = z.object({
  body: z.object({
    reason: z
      .string()
      .trim()
      .min(1, "Rejection reason is required")
      .max(2000, "Rejection reason must be 2000 characters or fewer"),
  }),
});
