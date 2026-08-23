/**
 * server/tenants.js — Multi-Tenant + White-Label (Feature 12)
 *
 * Lets one Aera deployment serve multiple clients, each with their own
 * embed key(s), branding (name/logo/colors), and default persona/vertical
 * — without spinning up separate servers.
 *
 * What this DOES provide
 * ───────────────────────
 * • A tenant registry (id, brandName, logo, colors, embed keys, defaults).
 * • Embed-key → tenant resolution, so /api/embed/validate/:key and the
 *   widget loader can fetch the right branding for the site it's on.
 * • Per-tenant admin tokens, so each client can view only their own
 *   analytics via /api/admin/analytics without seeing another tenant's data.
 * • tenantId tagged onto every chat turn (see index.js) for analytics
 *   segmentation, the same pattern already used for `vertical`.
 *
 * What this DOES NOT (yet) provide
 * ─────────────────────────────────
 * Full storage-layer isolation. Memory, knowledge, plugins, webhooks, and
 * experiments are still stored in shared server/data/* directories keyed by
 * deviceId, not namespaced per tenant. That's fine for a single operator
 * running several branded embeds off shared configuration, but if two
 * *unrelated* clients need hard data isolation (client A must never be able
 * to enumerate client B's knowledge base or plugins), that requires
 * prefixing every data directory with tenantId — a larger migration, and
 * the natural next step once there's a concrete second client who needs it.
 * Track that as the "hard isolation" follow-up rather than assuming it's
 * covered by what's here.
 *
 * Zero-tenant behavior: if no tenants are registered, every endpoint that
 * looks up a tenant returns null harmlessly and the app behaves exactly
 * like the single-tenant deployment it always was (AERA_EMBED_KEYS /
 * AERA_ADMIN_TOKEN env vars still work as the global fallback).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TENANT_DIR = path.join(__dirname, "data", "tenants");

const TENANT_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

export function validateTenantSpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object") return ["spec must be an object"];
  if (!spec.id || !TENANT_ID_RE.test(spec.id)) errors.push("id must be 1-64 chars [a-zA-Z0-9_-]");
  if (!spec.brandName || typeof spec.brandName !== "string" || spec.brandName.trim().length < 2) {
    errors.push("brandName must be at least 2 characters");
  }
  if (spec.primaryColor !== undefined && !HEX_COLOR_RE.test(spec.primaryColor)) errors.push("primaryColor must be a hex color, e.g. #2563eb");
  if (spec.accentColor !== undefined && !HEX_COLOR_RE.test(spec.accentColor)) errors.push("accentColor must be a hex color, e.g. #7c3aed");
  if (spec.logoUrl !== undefined && typeof spec.logoUrl !== "string") errors.push("logoUrl must be a string if provided");
  if (spec.embedKeys !== undefined && !Array.isArray(spec.embedKeys)) errors.push("embedKeys must be an array of strings if provided");
  if (spec.allowedOrigins !== undefined && !Array.isArray(spec.allowedOrigins)) errors.push("allowedOrigins must be an array of strings if provided");
  if (spec.defaultPersona !== undefined && typeof spec.defaultPersona !== "string") errors.push("defaultPersona must be a string if provided");
  if (spec.defaultVertical !== undefined && typeof spec.defaultVertical !== "string") errors.push("defaultVertical must be a string if provided");
  return errors;
}

function ensureDir() {
  fs.mkdirSync(TENANT_DIR, { recursive: true });
}

function tenantPath(id) {
  return path.join(TENANT_DIR, `${id}.json`);
}

export function listTenants() {
  ensureDir();
  try {
    return fs
      .readdirSync(TENANT_DIR)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        try { return [JSON.parse(fs.readFileSync(path.join(TENANT_DIR, f), "utf-8"))]; }
        catch { return []; }
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export function getTenant(id) {
  if (!id || !TENANT_ID_RE.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(tenantPath(id), "utf-8")); }
  catch { return null; }
}

/** Resolves a tenant from an embed key. O(n) over the tenant list — fine
 *  at the scale a single deployment's registry realistically reaches;
 *  move to an index file if this ever needs to scale past a few hundred. */
export function getTenantByEmbedKey(key) {
  if (!key) return null;
  return listTenants().find((t) => Array.isArray(t.embedKeys) && t.embedKeys.includes(key)) || null;
}

export function getTenantByAdminToken(token) {
  if (!token) return null;
  return listTenants().find((t) => t.adminToken && t.adminToken === token) || null;
}

export function saveTenant(spec) {
  ensureDir();
  const existing = getTenant(spec.id);
  const record = {
    id: spec.id,
    brandName: spec.brandName.trim(),
    logoUrl: typeof spec.logoUrl === "string" ? spec.logoUrl.trim() : (existing?.logoUrl || ""),
    primaryColor: spec.primaryColor || existing?.primaryColor || "#2563eb",
    accentColor: spec.accentColor || existing?.accentColor || "#7c3aed",
    embedKeys: Array.isArray(spec.embedKeys) ? spec.embedKeys.filter((k) => typeof k === "string" && k.trim()) : (existing?.embedKeys || []),
    // Browser Origins allowed to call the API when authenticated with this
    // tenant's embed key (CORS allowlist — see server/security.js). Empty
    // array = no browser-origin restriction beyond the global allowlist.
    allowedOrigins: Array.isArray(spec.allowedOrigins)
      ? spec.allowedOrigins.filter((o) => typeof o === "string" && o.trim())
      : (existing?.allowedOrigins || []),
    // Auto-generated once, kept stable across updates unless explicitly rotated.
    adminToken: existing?.adminToken || spec.adminToken || crypto.randomBytes(24).toString("hex"),
    defaultPersona: typeof spec.defaultPersona === "string" ? spec.defaultPersona : (existing?.defaultPersona || "companion"),
    defaultVertical: typeof spec.defaultVertical === "string" ? spec.defaultVertical : (existing?.defaultVertical || "none"),
    enabled: spec.enabled !== false,
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  fs.writeFileSync(tenantPath(spec.id), JSON.stringify(record, null, 2));
  return record;
}

export function patchTenant(id, patch) {
  const current = getTenant(id);
  if (!current) return null;
  return saveTenant({ ...current, ...patch, id });
}

/** Rotates a tenant's admin token (e.g. after suspected leakage). */
export function rotateTenantAdminToken(id) {
  const current = getTenant(id);
  if (!current) return null;
  current.adminToken = crypto.randomBytes(24).toString("hex");
  current.updatedAt = Date.now();
  fs.writeFileSync(tenantPath(id), JSON.stringify(current, null, 2));
  return current;
}

export function deleteTenant(id) {
  const p = tenantPath(id);
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  return true;
}

/** Public-safe branding subset — never leaks adminToken. */
export function publicBranding(tenant) {
  if (!tenant) return null;
  const { id, brandName, logoUrl, primaryColor, accentColor, defaultPersona, defaultVertical } = tenant;
  return { id, brandName, logoUrl, primaryColor, accentColor, defaultPersona, defaultVertical };
}
