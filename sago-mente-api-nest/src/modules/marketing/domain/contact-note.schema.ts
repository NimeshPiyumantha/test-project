/**
 * Ported VERBATIM from `contact-note.model.ts`. Raw mongoose Schema.
 * Model name `ContactNote` → collection `marketing_contact_notes` (frozen).
 */
import mongoose, { Document, Schema } from 'mongoose';

/** A follow-up note on a CRM contact (spec §6.4 "Contacts should maintain history"). */
export interface IContactNote extends Document {
  contactId: mongoose.Types.ObjectId;
  note: string;
  createdBy: string;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const contactNoteSchema = new Schema<IContactNote>(
  {
    contactId: {
      type: Schema.Types.ObjectId,
      ref: 'MarketingContact',
      required: true,
      index: true,
    },
    note: { type: String, required: true, trim: true },
    createdBy: { type: String, required: true },
    createdByName: { type: String, default: null },
  },
  { timestamps: true, collection: 'marketing_contact_notes' },
);

contactNoteSchema.index({ contactId: 1, createdAt: -1 });

export const CONTACT_NOTE_MODEL = 'ContactNote';
export const ContactNoteSchema = contactNoteSchema;
