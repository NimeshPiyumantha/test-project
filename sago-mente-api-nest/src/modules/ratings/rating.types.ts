// Ported verbatim from `sago-mente-backend/src/modules/ratings/rating.types.ts`.

// Interface for creating a review — either tied to a booking (bookingId) or a
// standalone service review (service, no bookingId).
export interface ICreateRating {
  // Service/provider may be derived from the booking when bookingId is given.
  service?: string;
  provider?: string;
  bookingId?: string;
  rating?: number;
  comment?: string;
}

// Interface for updating a rating, allowing optional fields for rating and comment, with the same constraints as the creation interface.
export interface IUpdateRating {
  rating?: number;
  comment?: string;
}
