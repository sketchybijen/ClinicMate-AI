import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getLocationDto } from "@/lib/database/knowledge";
import { LOCATION_DRAFT_MAP, mapKeys } from "@/lib/knowledge/columns";
import { locationPatchSchema } from "@/lib/validation/knowledge";
import { assertPostcodeExists, loadForWrite, rethrowKnowledge, type Row } from "../../knowledge/_shared";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/locations/[id] — `name` and `isActive` apply immediately; the address, contact details
 * and opening hours are saved to the DRAFT and go live when published (for every location, the main
 * one included).
 */
export function PATCH(req: Request, ctx: RouteContext<"/api/locations/[id]">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "locations.manage" });
    const id = uuidParam((await ctx.params).id);
    const { name, isActive, ...details } = locationPatchSchema.parse(await readJson(req));
    await assertPostcodeExists(details.postcode);
    const row = await loadForWrite(c.supabase, c, "location", id, "id, draft");

    const changes = mapKeys(details, LOCATION_DRAFT_MAP);
    const update: Row = {};
    if (name !== undefined) update.name = name;
    if (isActive !== undefined) update.is_active = isActive;
    if (Object.keys(changes).length > 0) update.draft = { ...((row.draft as Row | null) ?? {}), ...changes };
    const { error } = await c.supabase.from("locations").update(update).eq("id", id).eq("practice_id", c.practiceId);
    if (error) rethrowKnowledge(error);
    return ok(await getLocationDto(c.supabase, c.practiceId, id));
  });
}
