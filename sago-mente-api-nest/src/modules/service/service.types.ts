export type StoredFileDTO = {
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: string;
};

export type ServiceAddressDTO = {
  street: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};

export type ServiceListingDTO = {
  _id: string;
  providerId: string;
  parentCategoryId: string;
  subCategoryId?: string | null;
  subject: string;
  objectives: string;
  description: string;
  targetGroup: string;
  keywords: string[];
  minPax: number;
  maxPax?: number | null;
  maxBookingsPerSlot: number;
  price: number;
  priceLkr: number | null;
  currency: string;
  priceType: string;
  exchangeRateToLkr: number | null;
  exchangeRateUpdatedAt: string | null;
  deliveryMethod: string;
  deliveryModeDetail?: string | null;
  providerMapLink?: string | null;
  onlinePlatform?: string | null;
  onlineJoinDetails?: string | null;
  deliveryLanguages: string[];
  deliveryLocations: {
    local: boolean;
    international: boolean;
  };
  serviceCountry?: string | null;
  address?: ServiceAddressDTO | null;
  startDate: string;
  endDate: string;
  brochure?: StoredFileDTO | null;
  brochureDownloadCount: number;
  clickCount: number;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export type ServiceListingFilters = {
  status?: string;
  serviceType?: string;
  parentCategoryId?: string;
  subCategoryId?: string;
  deliveryMethod?: string;
  deliveryLocation?: "local" | "international";
  /** One or more delivery languages; comma-separated string or array. Matches
   *  services delivered in ANY of the given languages (OR semantics). */
  language?: string | string[];
  /** Minimum provider years of experience — keep only services whose provider
   *  has at least this many years (see Provider.yearsOfCareerExperience). */
  minExperience?: number;
  providerId?: string;
  search?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: "relevance" | "price_asc" | "price_desc" | "name_asc";
  page?: number;
  limit?: number;
};
