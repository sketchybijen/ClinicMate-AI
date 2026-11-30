import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getLocationDto, listLocations } from "@/lib/database/knowledge";
import { LOCATION_DRAFT_MAP, mapKeys } from "@/lib/knowledge/columns";
import { locationCreateSchema } from "@/lib/validation/knowledge";
import { assertPostcodeExists, rethrowKnowledge } from "../knowledge/_shared";

export const dynamic = "force-dynamic";

/** GET /api/locations — the practice's locations with their live and pending details (any member). */
export function GET() {
  return handle(async () => {
    const ctx = await requirePracticeContext();
    return ok(await listLocations(ctx.supabase, ctx.practiceId));
  });
}

/**
 * POST /api/locations — add a location. Only its name is created live; the address, contact details
 * and opening hours are saved as a DRAFT and go live when the Knowledge Centre is published.
 */
export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requirePracticeContext({ permission: "locations.manage" });
    const { name, ...details } = locationCreateSchema.parse(await readJson(req));
    await assertPostcodeExists(details.postcode);
    const draft = mapKeys(details, LOCATION_DRAFT_MAP);
    const { data, error } = await ctx.supabase.from("locations")
      .insert({ practice_id: ctx.practiceId, name, draft: Object.keys(draft).length > 0 ? draft : null })
      .select("id").single();
    if (error) rethrowKnowledge(error);
    return ok(await getLocationDto(ctx.supabase, ctx.practiceId, (data as { id: string }).id), 201);
  });
}
