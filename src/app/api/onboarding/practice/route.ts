import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { requireUser } from "@/lib/api/auth";
import { conflict, ApiError } from "@/lib/api/errors";
import { checkPostcodeExists } from "@/lib/address/postcode";
import { onboardingPracticeSchema } from "@/lib/validation/practice";

/** POST /api/onboarding/practice — create the caller's organisation, first practice and primary location; the caller becomes the organisation owner. */
export async function POST(req: Request) {
  try {
    const { supabase } = await requireUser();
    const input = onboardingPracticeSchema.parse(await readJson(req));

    if ((await checkPostcodeExists(input.postcode)) === "not_found") {
      throw new ApiError(422, "validation_error", "Invalid input", [
        { path: "postcode", message: "We couldn't find that postcode. Please check it and try again." },
      ]);
    }

    const { data, error } = await supabase.rpc("create_organisation_with_practice", {
      p_organisation_name: input.organisationName ?? input.practiceName,
      p_practice_name: input.practiceName,
      p_address_line1: input.addressLine1,
      p_address_line2: input.addressLine2 ?? null,
      p_city: input.city,
      p_postcode: input.postcode,
      p_phone: input.phone ?? null,
      p_opening_hours: input.openingHours,
      p_owner_name: input.ownerName,
    });
    if (error) {
      if (error.code === "23505") throw conflict("This account already belongs to an organisation");
      throw error;
    }
    const created = data as { organisation_id: string; practice_id: string; location_id: string };
    return ok({ organisationId: created.organisation_id, practiceId: created.practice_id, locationId: created.location_id }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}
