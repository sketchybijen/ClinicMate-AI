import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { requireUser } from "@/lib/api/auth";
import { conflict, ApiError } from "@/lib/api/errors";
import { checkPostcodeExists } from "@/lib/address/postcode";
import { onboardingSalonSchema } from "@/lib/validation/salon";

/** POST /api/onboarding/salon — create the caller's salon and make them its owner. */
export async function POST(req: Request) {
  try {
    const { supabase } = await requireUser();
    const input = onboardingSalonSchema.parse(await readJson(req));

    if ((await checkPostcodeExists(input.postcode)) === "not_found") {
      throw new ApiError(422, "validation_error", "Invalid input", [
        { path: "postcode", message: "We couldn't find that postcode. Please check it and try again." },
      ]);
    }

    const { data, error } = await supabase.rpc("create_salon_with_owner", {
      p_name: input.name,
      p_category: input.category,
      p_address_line1: input.addressLine1,
      p_address_line2: input.addressLine2 ?? null,
      p_city: input.city,
      p_postcode: input.postcode,
      p_phone: input.phone ?? null,
      p_opening_hours: input.openingHours,
      p_owner_name: input.ownerName,
    });
    if (error) {
      if (error.code === "23505") throw conflict("This account already has a salon");
      throw error;
    }
    return ok({ salonId: data as string }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}
