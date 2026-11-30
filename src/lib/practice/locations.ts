import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A practice's address, contact details and opening hours live on its PRIMARY location
 * (locations.is_primary; exactly one per practice, enforced by a unique index). Until Knowledge
 * Centre v2 adds per-location editing, the receptionist and the Knowledge Centre use that one.
 */
export const LOCATION_COLUMNS = "address_line1, address_line2, city, postcode, phone, email, website, opening_hours";

export function primaryLocationQuery(db: SupabaseClient, practiceId: string, columns: string = LOCATION_COLUMNS) {
  return db.from("locations").select(columns).eq("practice_id", practiceId).eq("is_primary", true).single();
}
