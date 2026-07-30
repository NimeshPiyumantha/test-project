/**
 * Marketing CRM roles. These are Better-Auth login roles (stored on the `user`
 * record's `role` field) for internal marketing STAFF — distinct from the
 * referral "marketing members" (commission partners with no login).
 *
 * Hierarchy (broad → narrow): admin > marketing_manager > marketing_executive >
 * marketing_viewer.
 */
export const MARKETING_ROLES = {
  MANAGER: "marketing_manager",
  EXECUTIVE: "marketing_executive",
  VIEWER: "marketing_viewer",
} as const;

export type MarketingRole = (typeof MARKETING_ROLES)[keyof typeof MARKETING_ROLES];

/**
 * accountType for internal marketing staff — a third value alongside the
 * customer-facing "user" and "provider".
 *
 * Deliberately NOT added to auth.config's VALID_ACCOUNT_TYPES: that allow-list
 * guards public sign-up and /update-account-type, so leaving it out means a
 * customer cannot self-promote to staff. Only the admin-only createMarketingUser
 * path may set this.
 *
 * Staff are not customers, so this value must NOT match the user/provider
 * branches that assign free subscription tiers or route to the customer and
 * provider dashboards.
 */
export const MARKETING_ACCOUNT_TYPE = "marketing";

/** All marketing role values. */
export const MARKETING_ROLE_VALUES: MarketingRole[] = Object.values(MARKETING_ROLES);

/** Roles allowed into the marketing area — admins plus every marketing role. */
export const MARKETING_ACCESS_ROLES: string[] = ["admin", ...MARKETING_ROLE_VALUES];

/** Roles that may create/edit content — build campaigns, add contacts, import. */
export const MARKETING_EDIT_ROLES: string[] = [
  "admin",
  MARKETING_ROLES.MANAGER,
  MARKETING_ROLES.EXECUTIVE,
];

/**
 * Roles that may APPROVE and SEND a bulk campaign, un-suppress an address, or
 * delete a contact/template.
 *
 * Spec §4: "A junior marketing user may prepare campaigns, but final sending
 * should require Marketing Manager/Admin approval." Executives are therefore
 * deliberately EXCLUDED here even though they are in MARKETING_EDIT_ROLES —
 * they can build a campaign and send themselves a test, but cannot blast it.
 */
export const MARKETING_SEND_ROLES: string[] = ["admin", MARKETING_ROLES.MANAGER];

export function isMarketingRole(role: unknown): role is MarketingRole {
  return typeof role === "string" && MARKETING_ROLE_VALUES.includes(role as MarketingRole);
}

/** Human labels for the UI. */
export const MARKETING_ROLE_LABELS: Record<MarketingRole, string> = {
  [MARKETING_ROLES.MANAGER]: "Marketing Manager",
  [MARKETING_ROLES.EXECUTIVE]: "Marketing Executive",
  [MARKETING_ROLES.VIEWER]: "Viewer",
};
