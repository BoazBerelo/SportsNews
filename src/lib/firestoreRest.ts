/**
 * @fileoverview Pure TypeScript Firestore REST v1 value/document decoders and client-side ranking helpers.
 * Kept dependency-free (no `firebase/*` or `@/` aliases) so Node `--experimental-strip-types` tests
 * can verify decoding and ordering behavior directly.
 */

export interface FirestoreRestDocument {
  name?: string;
  fields?: Record<string, unknown>;
}

/**
 * Decode a single Firestore REST API v1 typed field value into plain JS data.
 * @param val - Firestore REST typed value wrapper (e.g. `{ stringValue }`, `{ mapValue }`).
 * @returns Decoded primitive, array, plain object, or `null`.
 */
export function decodeFirestoreRestValue(val: unknown): unknown {
  if (!val || typeof val !== "object") return null;
  const v = val as Record<string, unknown>;

  if ("nullValue" in v) return null;
  if (typeof v.stringValue === "string") return v.stringValue;
  if (typeof v.booleanValue === "boolean") return v.booleanValue;
  if (typeof v.integerValue === "string" || typeof v.integerValue === "number") {
    const n = Number(v.integerValue);
    return Number.isFinite(n) ? n : 0;
  }
  if (typeof v.doubleValue === "number") return v.doubleValue;
  if (typeof v.timestampValue === "string") {
    const ms = Date.parse(v.timestampValue);
    return Number.isFinite(ms) ? ms : v.timestampValue;
  }
  if (v.arrayValue && typeof v.arrayValue === "object") {
    const arr = (v.arrayValue as { values?: unknown[] }).values;
    return Array.isArray(arr) ? arr.map((item) => decodeFirestoreRestValue(item)) : [];
  }
  if (v.mapValue && typeof v.mapValue === "object") {
    const fields = (v.mapValue as { fields?: Record<string, unknown> }).fields;
    if (!fields || typeof fields !== "object") return {};
    const out: Record<string, unknown> = {};
    for (const [key, fieldVal] of Object.entries(fields)) {
      out[key] = decodeFirestoreRestValue(fieldVal);
    }
    return out;
  }

  return null;
}

/**
 * Decode a Firestore REST API v1 document object into `{ id, data }`.
 * @param doc - Raw Firestore REST document payload containing `name` and `fields`.
 * @returns Decoded ID and plain data record, or `null` if the payload is malformed.
 */
export function decodeFirestoreRestDocument(
  doc: FirestoreRestDocument | null | undefined
): { id: string; data: Record<string, unknown> } | null {
  if (!doc || typeof doc !== "object" || typeof doc.name !== "string") return null;
  const trimmedName = doc.name.trim();
  if (!trimmedName) return null;
  const lastSlash = trimmedName.lastIndexOf("/");
  const id = lastSlash >= 0 ? trimmedName.slice(lastSlash + 1) : trimmedName;
  if (!id) return null;

  const data: Record<string, unknown> = {};
  if (doc.fields && typeof doc.fields === "object") {
    for (const [key, fieldVal] of Object.entries(doc.fields)) {
      data[key] = decodeFirestoreRestValue(fieldVal);
    }
  }
  return { id, data };
}

/**
 * Deterministically sort Firestore story records for feed presentation (`isHero` -> `gravityScore` -> `pubDateTimestamp`).
 * WHY: Diff-only Firestore persistence (`planStoryUpserts`) preserves original `createdAt` on
 * unchanged documents so unchanged docs aren't rewritten every 15 minutes. Sorting client-side
 * by hero/gravity/recency guarantees consistent ranking across SDK snapshots and REST fetches.
 * @param stories - Array of normalized story records.
 * @returns Sorted shallow copy without mutating the input array.
 */
export function sortFirestoreStories<
  T extends { isHero?: boolean; gravityScore?: number; pubDateTimestamp?: number },
>(stories: T[]): T[] {
  return [...stories].sort((a, b) => {
    const heroDiff = (b.isHero ? 1 : 0) - (a.isHero ? 1 : 0);
    if (heroDiff !== 0) return heroDiff;

    const gravityDiff = (b.gravityScore || 0) - (a.gravityScore || 0);
    if (gravityDiff !== 0) return gravityDiff;

    return (b.pubDateTimestamp || 0) - (a.pubDateTimestamp || 0);
  });
}
