export type AccessMode = "open" | "authorized" | "paid";
export type GrantPlan = "free" | "paid" | "internal";
export interface AccessPolicy { mode: AccessMode; revision: string }

export interface CustomerRow {
  id: string; code: string; owner_ref: string; ledger_ref: string; active: boolean;
  plan_code: GrantPlan; authorization_ref: string | null; grant_active: boolean; starts_at: string; ends_at: string | null;
  allowed_tools: string[]; max_window: "7d" | "30d" | "all"; updated_by: string; updated_at: string;
}

export interface CustomerUserRow {
  id: string; code: string; customer_id: string; customer_code: string; active: boolean;
  profile_id: string | null; token_prefix: string | null; revoked_at: string | null;
  last_used_at: string | null; verified_by: string; verified_at: string;
  queries: number; successes: number; empty_results: number; errors: number;
  last_query_at: string | null;
}

export interface CustomerOverview {
  policy: AccessPolicy;
  customers: CustomerRow[]; users: CustomerUserRow[];
  legacy_unbound: number; static_credentials: number;
  tools: { name: string; label: string }[];
  themes: { id: string; name: string }[];
  now: string;
}

