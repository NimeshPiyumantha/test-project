import { z } from "zod";

const participantSchema = z.object({
  name: z.string().min(1, "Participant name is required").trim(),
  email: z.string().email().trim().optional().nullable(),
  phone: z.string().trim().optional().nullable(),
});

const timeFormat = z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM format");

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

const bookingAddressSchema = z.preprocess(
  parseJsonObject,
  z
    .object({
      street: z.string().min(1, "Street is required").trim(),
      city: z.string().min(1, "City is required").trim(),
      state: z.string().trim().optional().nullable(),
      postalCode: z.string().trim().optional().nullable(),
      country: z.string().min(1, "Country is required").trim(),
    })
    .optional()
    .nullable(),
);

export const createBookingSchema = z.object({
  body: z.object({
    serviceId: z.string().min(1, "Service ID is required"),
    requestedDate: z.string().min(1, "Requested date is required"),
    requestedEndDate: z.string().optional().nullable(),
    requestedTimeSlot: z.string().trim().optional().nullable(),
    timeSlotFrom: timeFormat.optional().nullable(),
    timeSlotTo: timeFormat.optional().nullable(),
    alternativeDate: z.string().optional().nullable(),
    numberOfPax: z.coerce.number().int().min(1, "At least 1 participant"),
    participants: z.array(participantSchema).optional().default([]),
    userMessage: z.string().trim().optional().nullable(),
    deliveryMethod: z.enum(["online", "on_site", "hybrid"]).optional(),
    customerAddress: bookingAddressSchema,
    customerMapLink: z.string().url().trim().optional().nullable(),
    locationInstructions: z.string().trim().optional().nullable(),
  }),
});

export const confirmBookingSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    confirmedDate: z.string().optional(),
    confirmedEndDate: z.string().optional().nullable(),
    meetingLink: z.string().url().trim().optional().nullable(),
    venue: z.string().trim().optional().nullable(),
    providerNotes: z.string().trim().optional().nullable(),
    customerAddress: bookingAddressSchema,
    customerMapLink: z.string().url().trim().optional().nullable(),
    locationInstructions: z.string().trim().optional().nullable(),
  }),
});

export const rejectBookingSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    rejectionReason: z.string().min(1, "Rejection reason is required").trim(),
  }),
});

export const cancelBookingSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    cancellationReason: z
      .string()
      .min(1, "Cancellation reason is required")
      .trim(),
  }),
});

export const bookingActionSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    // "accept"/"decline" are the new names; "confirm"/"reject" kept as aliases.
    action: z.enum([
      "accept",
      "decline",
      "confirm",
      "reject",
      "cancel",
      "reschedule-respond",
      "delivered",
      "complete",
    ]),
    // Optional fields depending on action
    confirmedDate: z.string().optional(),
    confirmedEndDate: z.string().optional().nullable(),
    meetingLink: z.string().url().trim().optional().nullable(),
    venue: z.string().trim().optional().nullable(),
    providerNotes: z.string().trim().optional().nullable(),
    customerAddress: bookingAddressSchema,
    customerMapLink: z.string().url().trim().optional().nullable(),
    locationInstructions: z.string().trim().optional().nullable(),
    rejectionReason: z.string().trim().optional(),
    cancellationReason: z.string().trim().optional().nullable(),
    // reschedule-respond
    decision: z.enum(["approve", "reject"]).optional(),
    note: z.string().trim().optional().nullable(),
  }),
});

// User changes the date before payment (PENDING/ACCEPTED, unpaid).
export const changeBookingDateSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    requestedDate: z.string().min(1, "A new date is required"),
    requestedEndDate: z.string().optional().nullable(),
    requestedTimeSlot: z.string().trim().optional().nullable(),
    timeSlotFrom: timeFormat.optional().nullable(),
    timeSlotTo: timeFormat.optional().nullable(),
  }),
});

// User requests a reschedule after payment (CONFIRMED, paid).
export const requestRescheduleSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    requestedDate: z.string().min(1, "A new date is required"),
    requestedEndDate: z.string().optional().nullable(),
    timeSlotFrom: timeFormat.optional().nullable(),
    timeSlotTo: timeFormat.optional().nullable(),
    note: z.string().trim().optional().nullable(),
    priceDeltaLkr: z.coerce.number().optional().nullable(),
  }),
});

// Provider approves/rejects a reschedule request.
export const respondRescheduleSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    decision: z.enum(["approve", "reject"]),
    note: z.string().trim().optional().nullable(),
  }),
});

export const bookingQuerySchema = z.object({
  query: z.object({
    status: z
      .enum([
        "pending",
        "accepted",
        "confirmed",
        "rejected",
        "cancelled",
        "delivered",
        "completed",
      ])
      .optional(),
    paymentStatus: z.enum(["unpaid", "paid", "refunded"]).optional(),
    serviceType: z.string().optional(),
    fromDate: z.string().optional(),
    toDate: z.string().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});
