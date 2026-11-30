import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle, parseQuery } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { listPatients } from "@/lib/database/patients";
import { createConfirmedPatient, intakePatient, toPayload } from "@/lib/patients/intake";
import type { IncomingPatient } from "@/lib/patients/matching";
import { displayName } from "@/lib/patients/normalise";
import type { MatchCandidateDto } from "@/lib/patients/dto";
import { patientCreateSchema, patientListQuery } from "@/lib/validation/patients";

export const dynamic = "force-dynamic";

/** GET /api/patients?q=&status=&limit=&offset= — search the practice's patients. */
export function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.view" });
    const query = parseQuery(patientListQuery, req.url);
    return ok(await listPatients(supabase, practiceId, query));
  });
}

/**
 * POST /api/patients — add a patient. Duplicate-aware: if the practice may already have this person
 * the request is refused with 409 `possible_duplicate` and the candidates; the caller resubmits with
 * `confirmNotDuplicate: true` once a person has looked. The practice comes from the session only.
 */
export function POST(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const input = patientCreateSchema.parse(await readJson(req));
    const incoming: IncomingPatient = {
      firstName: input.firstName, lastName: input.lastName, dateOfBirth: input.dateOfBirth,
      mobile: input.mobile, phone: input.phone, email: input.email,
    };

    if (input.confirmNotDuplicate) {
      const patientId = await createConfirmedPatient(supabase, practiceId, toPayload(incoming, "manual", input.status));
      return ok({ patientId }, 201);
    }

    const result = await intakePatient(supabase, practiceId, incoming, { source: "manual", mode: "interactive", status: input.status });
    if (result.outcome === "created") return ok({ patientId: result.patientId }, 201);
    if (result.outcome === "review") {
      const details: MatchCandidateDto[] = result.candidates.map((c) => ({
        patientId: c.patient.id,
        displayName: displayName({ firstName: c.patient.firstName, lastName: c.patient.lastName, name: c.patient.name, waId: c.patient.waId }),
        dateOfBirth: c.patient.dateOfBirth, status: c.patient.status, score: c.score, reasons: c.reasons,
      }));
      throw new ApiError(409, "possible_duplicate", "This may be a patient you already have", details);
    }
    // Interactive intake never links silently.
    throw new Error(`unexpected intake outcome: ${result.outcome}`);
  });
}
