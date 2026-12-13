import type { SupabaseClient } from "@supabase/supabase-js";
import { pool } from "./database.ts";
import { createAuthAdmin, getUser } from "./auth.ts";

// Only the existing account handlers construct these queries. There is no
// HTTP endpoint for this adapter. Public reads and writes go through RLS in
// the Neon Data API, never through the account-management database role.
const tables = new Set([
  "profiles", "patient_links", "password_copies", "password_access_log", "username_history",
]);
const routines = new Set([
  "username_state", "is_email_registered", "password_login_email", "add_username_login",
  "change_username", "complete_new_clinician", "link_new_patient", "delete_account",
  "link_existing_patient", "remove_clinician_role", "transfer_patients",
]);

function identifier(name: string) {
  if (!/^[a-z][a-z_0-9]*$/.test(name)) throw new Error("Unexpected account identifier");
  return '"' + name + '"';
}

type Row = Record<string, unknown>;

class AccountQuery {
  private values: unknown[] = [];
  private filters: string[] = [];
  private ordering: string[] = [];
  private limitClause = "";
  private fields = "";
  private countOnly = false;
  private mutation = "";
  private cardinality: "one" | "optional" | "many" = "many";

  constructor(private name: string, private args?: Row) {
    if (!(args ? routines : tables).has(name)) throw new Error("Unknown account operation");
  }

  private bind(value: unknown) {
    this.values.push(value);
    return "$" + this.values.length;
  }

  select(fields: string, options?: { head?: boolean }) {
    this.fields = fields.split(",").map((field) => identifier(field.trim())).join(",");
    this.countOnly = options?.head === true;
    return this;
  }

  eq(field: string, value: unknown) {
    this.filters.push(identifier(field) + " = " + this.bind(value));
    return this;
  }

  neq(field: string, value: unknown) {
    this.filters.push(identifier(field) + " <> " + this.bind(value));
    return this;
  }

  like(field: string, value: string) {
    this.filters.push(identifier(field) + " LIKE " + this.bind(value));
    return this;
  }

  in(field: string, values: string[]) {
    this.filters.push(identifier(field) + " = ANY(" + this.bind(values) + ")");
    return this;
  }

  order(field: string, options: { ascending: boolean }) {
    this.ordering.push(identifier(field) + (options.ascending ? " ASC" : " DESC"));
    return this;
  }

  limit(value: number) {
    this.limitClause = " LIMIT " + this.bind(value);
    return this;
  }

  single() { this.cardinality = "one"; return this; }
  maybeSingle() { this.cardinality = "optional"; return this; }

  insert(row: Row) {
    const keys = Object.keys(row).map(identifier);
    const values = Object.values(row).map((value) => this.bind(value));
    this.mutation = "INSERT INTO public." + identifier(this.name)
      + " (" + keys.join(",") + ") VALUES (" + values.join(",") + ")";
    return this;
  }

  upsert(row: Row) {
    if (this.name !== "password_copies") throw new Error("Unsupported upsert");
    this.insert(row);
    const assignments = Object.keys(row).filter((key) => key !== "user_id")
      .map((key) => identifier(key) + " = excluded." + identifier(key));
    this.mutation += " ON CONFLICT (user_id) DO UPDATE SET " + assignments.join(",");
    return this;
  }

  update(row: Row) {
    const assignments = Object.entries(row)
      .map(([key, value]) => identifier(key) + " = " + this.bind(value));
    this.mutation = "UPDATE public." + identifier(this.name) + " SET " + assignments.join(",");
    return this;
  }

  delete() {
    this.mutation = "DELETE FROM public." + identifier(this.name);
    return this;
  }

  private statement() {
    const target = "public." + identifier(this.name);
    if (this.args) {
      const args = Object.entries(this.args)
        .map(([name, value]) => identifier(name) + " => " + this.bind(value));
      const call = target + "(" + args.join(",") + ")";
      return this.name === "username_state" ? "SELECT * FROM " + call : "SELECT " + call + " AS value";
    }
    const where = this.filters.length ? " WHERE " + this.filters.join(" AND ") : "";
    if (this.mutation) {
      if (!where && !this.mutation.startsWith("INSERT")) throw new Error("Unscoped account mutation");
      return this.mutation + where + (this.fields ? " RETURNING " + this.fields : "");
    }
    const order = this.ordering.length ? " ORDER BY " + this.ordering.join(",") : "";
    const projection = this.countOnly ? "count(*)::int AS total" : this.fields;
    return "SELECT " + projection + " FROM " + target + where + order + this.limitClause;
  }

  private async execute() {
    try {
      const { rows } = await pool.query(this.statement(), this.values);
      if (this.countOnly) return { data: null, count: rows[0].total, error: null };
      if (this.args && this.name !== "username_state") return { data: rows[0].value, error: null };
      if (this.cardinality === "many") return { data: rows, error: null };
      if (rows.length > 1 || (!rows.length && this.cardinality === "one")) {
        throw new Error("Unexpected account result count");
      }
      return { data: rows[0] ?? null, error: null };
    } catch (error) {
      return { data: null, error };
    }
  }

  // Preserve the existing handler contract: queries execute only on await.
  then(resolve: (result: unknown) => void, reject: (reason: unknown) => void) {
    return this.execute().then(resolve, reject);
  }
}

export function accountClient(): SupabaseClient {
  // The shared Deno handlers are typed against the complete SDK. Keep the
  // compatibility boundary here, with only the server-only subset above.
  return {
    auth: { getUser, admin: createAuthAdmin() },
    from: (name: string) => new AccountQuery(name),
    rpc: (name: string, args: Row) => new AccountQuery(name, args),
  } as unknown as SupabaseClient;
}
