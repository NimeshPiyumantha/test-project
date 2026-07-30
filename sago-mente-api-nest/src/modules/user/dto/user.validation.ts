/**
 * Copied verbatim from `sago-mente-backend/src/modules/user/user.validation.ts`.
 * The migration plan (§4.4) keeps zod and the `{ body: … }` wrapper shape — the
 * ZodBodyPipe parses `{ body: value }` and returns `parsed.body`. The ONLY change
 * from the original is the enum import path (`./user.model` → the ported
 * `../domain/user-profile.schema`).
 */
import { z } from 'zod';
import { Salutation, Gender } from '../domain/user-profile.schema';

const COUNTRY_CODE_RE = /^\+[1-9]\d{0,2}$/;
const LOCAL_PHONE_RE = /^[1-9]\d{6,14}$/;
const FULL_PHONE_RE = /^\+[1-9]\d{0,2}\s?[1-9]\d{6,14}$/;

// Field-content patterns. Kept in lock-step with the web client
// (sago-mente-frontend/lib/validators.ts) so the two can't disagree.
const PERSON_NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ' -]+$/;
const PERSON_NAME_MSG = "Only letters, spaces, hyphens, and apostrophes are allowed";
const ORG_NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ0-9 .&()'-]+$/;
const ORG_NAME_MSG = "Only letters, numbers, and basic punctuation are allowed";
const POSTAL_CODE_RE = /^[A-Za-z0-9 -]+$/;
const POSTAL_CODE_MSG = "Only letters, numbers, and hyphens are allowed";
const REGISTRATION_NO_RE = /^[A-Za-z0-9 /-]+$/;
const REGISTRATION_NO_MSG = "Only letters, numbers, hyphens, and slashes are allowed";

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

const fullPhoneNumberSchema = z
  .string()
  .trim()
  .min(1, "Contact number is required")
  .regex(FULL_PHONE_RE, "Use a country code like +94 followed by a number without the leading 0");

const emptyStringToUndefined = (value: unknown) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

export const createProfileSchema = z.object({
  body: z
    .object({
      firstName: z
        .string()
        .trim()
        .min(1, "First name is required")
        .max(50, "First name must be at most 50 characters")
        .regex(PERSON_NAME_RE, PERSON_NAME_MSG),
      lastName: z
        .string()
        .trim()
        .min(1, "Last name is required")
        .max(50, "Last name must be at most 50 characters")
        .regex(PERSON_NAME_RE, PERSON_NAME_MSG),
      salutation: z.nativeEnum(Salutation).nullable().optional(),
      // Gender is required for every person (individual + organisation accounts);
      // the membership suffix and profile display both depend on it.
      gender: z.nativeEnum(Gender, {
        errorMap: () => ({ message: "Gender is required" }),
      }),
      nationality: z.string().trim().nullable().optional(),
    nationalityOther: z.string().trim().max(100).nullable().optional(),
      contact: z.object({
        countryCode: countryCodeSchema,
        number: localPhoneNumberSchema,
      }),
      designation: z.string().trim().nullable().optional(),
      isOrganisation: z.boolean().optional(),
      organisation: z
        .object({
          name: z
            .string()
            .trim()
            .max(100, "Organization name must be at most 100 characters")
            .regex(ORG_NAME_RE, ORG_NAME_MSG)
            .nullable()
            .optional(),
          email: z.string().email().trim().toLowerCase().nullable().optional(),
          contactNumber: fullPhoneNumberSchema,
          address: z
            .object({
              line1: z.string().trim().nullable().optional(),
              line2: z.string().trim().nullable().optional(),
              line3: z.string().trim().nullable().optional(),
              postalCode: z
                .string()
                .trim()
                .max(20, "Postal code must be at most 20 characters")
                .regex(POSTAL_CODE_RE, POSTAL_CODE_MSG)
                .nullable()
                .optional(),
            })
            .optional(),
          registrationNo: z
            .string()
            .trim()
            .max(100, "Registration number must be at most 100 characters")
            .regex(REGISTRATION_NO_RE, REGISTRATION_NO_MSG)
            .nullable()
            .optional(),
        })
        .nullable()
        .optional(),
      // Industry (organisation accounts only). Accepts an Industry id or name.
      industry: z.string().trim().nullable().optional(),
      /** Person's personal email (organisation accounts only), distinct from the
       *  login/organisation email. */
      personalEmail: z
        .string()
        .email()
        .trim()
        .toLowerCase()
        .nullable()
        .optional(),
      introducerEmail: z.string().email().trim().toLowerCase().nullable().optional(),
      referralCode: z
        .string()
        .trim()
        .max(40)
        .regex(/^[A-Za-z0-9-]+$/, "Invalid referral code")
        .nullable()
        .optional(),
      agreedToTerms: z.literal(true, {
        errorMap: () => ({ message: "You must agree to the Terms of Service" }),
      }),
    })
    .superRefine((val, ctx) => {
      if (!val.isOrganisation) return;
      if (!val.industry) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["industry"],
          message: "Industry is required for organisation accounts",
        });
      }
      // Organisation accounts must supply the core org details. (Format is
      // validated above; here we require presence for org accounts only.)
      const org = val.organisation;
      const requireOrgField = (value: unknown, path: (string | number)[], message: string) => {
        if (typeof value !== "string" || value.trim() === "") {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
        }
      };
      requireOrgField(org?.name, ["organisation", "name"], "Organization name is required");
      requireOrgField(
        org?.registrationNo,
        ["organisation", "registrationNo"],
        "Registration number is required"
      );
      requireOrgField(
        org?.address?.line1,
        ["organisation", "address", "line1"],
        "Organization address is required"
      );
      requireOrgField(
        org?.address?.postalCode,
        ["organisation", "address", "postalCode"],
        "Postal code is required"
      );
    }),
});

export const saveProfileDraftSchema = z.object({
  body: z.object({
    firstName: z.string().trim().nullable().optional(),
    lastName: z.string().trim().nullable().optional(),
    salutation: z.union([z.nativeEnum(Salutation), z.literal(""), z.null()]).optional(),
    gender: z.union([z.nativeEnum(Gender), z.literal(""), z.null()]).optional(),
    nationality: z.string().trim().nullable().optional(),
    nationalityOther: z.string().trim().max(100).nullable().optional(),
    contact: z
      .object({
        countryCode: z.string().trim().nullable().optional(),
        number: z.string().trim().nullable().optional(),
      })
      .optional(),
    designation: z.string().trim().nullable().optional(),
    isOrganisation: z.boolean().optional(),
    organisation: z
      .object({
        name: z.string().trim().nullable().optional(),
        email: z.string().email().trim().toLowerCase().nullable().optional(),
        contactNumber: z.string().trim().nullable().optional(),
        address: z
          .object({
            line1: z.string().trim().nullable().optional(),
            line2: z.string().trim().nullable().optional(),
            line3: z.string().trim().nullable().optional(),
            postalCode: z.string().trim().nullable().optional(),
          })
          .optional(),
        registrationNo: z.string().trim().nullable().optional(),
      })
      .nullable()
      .optional(),
    industry: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
    personalEmail: z.preprocess(
      emptyStringToUndefined,
      z.string().email().trim().toLowerCase().nullable().optional()
    ),
    introducerEmail: z.preprocess(
      emptyStringToUndefined,
      z.string().email().trim().toLowerCase().nullable().optional()
    ),
    agreedToTerms: z.boolean().optional(),
    profilePhotoName: z.preprocess(emptyStringToUndefined, z.string().trim().nullable().optional()),
  }),
});

export const updateProfileSchema = z.object({
  body: z.object({
    firstName: z.string().min(1).trim().optional(),
    lastName: z.string().min(1).trim().optional(),
    salutation: z.nativeEnum(Salutation).nullable().optional(),
    gender: z.nativeEnum(Gender).nullable().optional(),
    nationality: z.string().trim().nullable().optional(),
    nationalityOther: z.string().trim().max(100).nullable().optional(),
    contact: z
      .object({
        countryCode: z.string().trim().nullable().optional(),
        number: z.string().trim().nullable().optional(),
      })
      .optional(),
    designation: z.string().trim().nullable().optional(),
    isOrganisation: z.boolean().optional(),
    organisation: z
      .object({
        name: z.string().trim().nullable().optional(),
        email: z.string().email().trim().toLowerCase().nullable().optional(),
        contactNumber: z.string().trim().nullable().optional(),
        address: z
          .object({
            line1: z.string().trim().nullable().optional(),
            line2: z.string().trim().nullable().optional(),
            line3: z.string().trim().nullable().optional(),
            postalCode: z.string().trim().nullable().optional(),
          })
          .optional(),
        registrationNo: z.string().trim().nullable().optional(),
      })
      .nullable()
      .optional(),
    industry: z.string().trim().nullable().optional(),
    personalEmail: z
      .string()
      .email()
      .trim()
      .toLowerCase()
      .nullable()
      .optional(),
    introducerEmail: z.string().email().trim().toLowerCase().nullable().optional(),
  }),
});

export const sendOrganisationEmailVerificationSchema = z.object({
  body: z.object({
    email: z.string().email().trim().toLowerCase(),
    organisation: z
      .object({
        name: z.string().trim().nullable().optional(),
        email: z.string().email().trim().toLowerCase().nullable().optional(),
        contactNumber: z.string().trim().nullable().optional(),
        address: z
          .object({
            line1: z.string().trim().nullable().optional(),
            line2: z.string().trim().nullable().optional(),
            line3: z.string().trim().nullable().optional(),
            postalCode: z.string().trim().nullable().optional(),
          })
          .optional(),
        registrationNo: z.string().trim().nullable().optional(),
      })
      .optional(),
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
