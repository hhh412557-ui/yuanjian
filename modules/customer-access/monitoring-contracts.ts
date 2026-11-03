export type CallOutcome = "success" | "empty" | "error" | "denied";
export type MonitoringScope = "all" | "customers" | "legacy-unbound" | "static-config";
export type TokenState = "not_issued" | "valid" | "revoked" | "customer_disabled" | "user_disabled" | "grant_disabled" | "not_started" | "expired" | "plan_restricted";

export interface UsageTotals {
  calls: number;
  successes: number;
  empty_results: number;
  errors: number;
  success_rate: number | null;
  last_call_at: string | null;
}

export interface MonitoringUser extends UsageTotals {
  id: string; code: string; customer_id: string; customer_code: string;
  profile_id: string | null; token_prefix: string | null;
  token_state: TokenState; starts_at: string | null; ends_at: string | null;
  allowed_tools: string[]; max_window: string | null;
  first_success_at: string | null; last_success_at: string | null; last_error_at: string | null;
  active_days: number; activated_at: string | null; activation_created_at: string | null;
  themes: string[]; survey: Record<string, unknown> | null;
}

export interface MonitoringCustomer extends UsageTotals {
  id: string; code: string; active: boolean; grant_active: boolean;
  starts_at: string | null; ends_at: string | null; users: number; active_users: number;
  issued_tokens: number; valid_tokens: number;
}

export interface MonitoringLegacyProfile extends UsageTotals {
  id: string; label: string; token_prefix: string; themes: string[];
  created_at: string; last_used_at: string | null; revoked_at: string | null;
  customer_code: string | null; user_code: string | null;
  denied: number; last_denied_at: string | null; active_days: number;
}

export interface MonitoringData {
  access_mode: "open" | "authorized" | "paid";
  window: { days: number; since: string; until: string; scope: MonitoringScope; profile_id: string | null; customer_id: string | null; user_id: string | null; tool: string | null; outcome: CallOutcome | null };
  generated_at: string;
  data_updated_at: string | null;
  health: { process_started_at: string; writes: number; failures: number; last_success_at: string | null; last_failure_at: string | null; status: "incomplete" | "no_failure_observed" };
  summary: UsageTotals & { customers: number; enabled_customers: number; users: number; active_users: number; legacy_profiles: number; active_legacy_profiles: number; customer_calls: number; legacy_calls: number; static_calls: number; denied: number; p95_ms: number | null; timed_calls: number };
  tokens: Record<TokenState, number>;
  daily: Array<UsageTotals & { date: string; denied: number }>;
  tools: Array<UsageTotals & { tool: string }>;
  customers: MonitoringCustomer[];
  users: MonitoringUser[];
  legacy_profiles: MonitoringLegacyProfile[];
  options: { customers: Array<{ id: string; code: string }>; users: Array<{ id: string; code: string; customer_id: string }>; tools: string[] };
  recent: Array<{
    id: string; created_at: string; customer_code: string | null; user_code: string | null;
    credential_kind: "customers" | "legacy-unbound" | "static-config" | "unknown"; profile_id: string | null;
    tool: string | null; outcome: CallOutcome; request_id: string | null;
    duration_ms: number | null; result_count: number | null; error_code: string | null; release_id: string | null;
  }>;
  page: number; page_size: number; has_more: boolean;
  unbound: Array<UsageTotals & { credential_kind: "legacy-unbound" | "static-config" }>;
}
