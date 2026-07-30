/**
 * Ported verbatim from `sago-mente-backend/src/modules/invoice/invoice.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the sub-schemas, the
 * `_id:false` embeds, the unique/index declarations and the enum defaults are
 * preserved byte-for-byte. Model name `Invoice` → collection `invoices`
 * (frozen). Registered via `MongooseModule.forFeature([{ name: INVOICE_MODEL,
 * schema: InvoiceSchema }])`.
 *
 * Seam: the backend imported `Currency` from `../service/service.model`; the
 * currency enum's single home in sago-api is the currency module.
 */
import mongoose, { Schema, Document, Model } from 'mongoose';
import { Currency } from '../../currency/domain/currency.enum';

// ── Enums ─────────────────────────────────────────────────
export enum InvoiceStatus {
  DRAFT = 'draft',
  ISSUED = 'issued',
  PAID = 'paid',
  VOID = 'void',
}

// ── Sub-document interfaces ───────────────────────────────
export interface ILineItem {
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface IInvoiceBillingInfo {
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  address?: string | null;
}

export interface IProviderInfo {
  name: string;
  email: string;
}

// ── Main interface ────────────────────────────────────────
export interface IInvoice extends Document {
  invoiceNumber: string;
  paymentId: mongoose.Types.ObjectId;
  bookingId: mongoose.Types.ObjectId;
  userId: string;
  providerId: mongoose.Types.ObjectId;

  // Line items
  items: ILineItem[];
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  currency: string;

  // Commission split (carried from the Payment doc — the platform keeps
  // `platformFeeAmount`, the provider nets `providerPayoutAmount`).
  platformFeePercent: number;
  platformFeeAmount: number;
  providerPayoutAmount: number;

  // LKR equivalents — frozen at the booking's exchange rate (copied from
  // the Payment so a reprinted invoice always shows the same figures).
  exchangeRateToLkr?: number | null;
  totalAmountLkr?: number | null;
  platformFeeAmountLkr?: number | null;
  providerPayoutAmountLkr?: number | null;

  // Details
  billingInfo: IInvoiceBillingInfo;
  providerInfo: IProviderInfo;
  notes: string | null;

  // File
  pdfUrl: string | null;
  emailSentAt: Date | null;

  // Status
  status: InvoiceStatus;
  issuedAt: Date | null;
  paidAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export interface InvoiceModel extends Model<IInvoice> {}

// ── Sub-schemas ───────────────────────────────────────────
const lineItemSchema = new Schema<ILineItem>(
  {
    description: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true }, // Can be negative (discounts)
    total: { type: Number, required: true }, // Can be negative (discounts)
  },
  { _id: false },
);

const billingInfoSchema = new Schema<IInvoiceBillingInfo>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true },
    phone: { type: String, trim: true, default: null },
    company: { type: String, trim: true, default: null },
    address: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const providerInfoSchema = new Schema<IProviderInfo>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true },
  },
  { _id: false },
);

// ── Schema ────────────────────────────────────────────────
const invoiceSchema = new Schema<IInvoice, InvoiceModel>(
  {
    invoiceNumber: {
      type: String,
      unique: true,
      required: true,
    },
    paymentId: {
      type: Schema.Types.ObjectId,
      ref: 'Payment',
      required: true,
      unique: true,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
    },
    userId: {
      type: String,
      required: true,
      index: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      required: true,
    },

    // Line items
    items: { type: [lineItemSchema], required: true },
    subtotal: { type: Number, required: true, min: 0 },
    discountPercent: { type: Number, default: 0 },
    discountAmount: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    currency: {
      type: String,
      enum: Object.values(Currency),
      required: true,
      default: Currency.MYR,
    },

    // Commission split — defaulted (not required) so legacy invoices created
    // before this field existed still load cleanly.
    platformFeePercent: { type: Number, default: 0 },
    platformFeeAmount: { type: Number, default: 0 },
    providerPayoutAmount: { type: Number, default: 0 },

    // LKR equivalents (frozen at the booking's exchange rate)
    exchangeRateToLkr: { type: Number, default: null, min: 0 },
    totalAmountLkr: { type: Number, default: null, min: 0 },
    platformFeeAmountLkr: { type: Number, default: null, min: 0 },
    providerPayoutAmountLkr: { type: Number, default: null, min: 0 },

    // Details
    billingInfo: { type: billingInfoSchema, required: true },
    providerInfo: { type: providerInfoSchema, required: true },
    notes: { type: String, trim: true, default: null },

    // File
    pdfUrl: { type: String, default: null },
    emailSentAt: { type: Date, default: null },

    // Status
    status: {
      type: String,
      enum: Object.values(InvoiceStatus),
      default: InvoiceStatus.DRAFT,
      index: true,
    },
    issuedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// ── Indexes ───────────────────────────────────────────────
invoiceSchema.index({ userId: 1, status: 1 });
invoiceSchema.index({ providerId: 1, status: 1 });

export const INVOICE_MODEL = 'Invoice';
export const InvoiceSchema = invoiceSchema;
