import { cookies } from "next/headers";
import { z } from "zod";
import { ACTIVE_PRACTICE_COOKIE, requirePracticeContext } from "@/lib/api/auth";
import { forbidden } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { uuidSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ practiceId: uuidSchema });

/**
 * POST /api/session/practice — choose which of the caller's practices they are working in.
 * The id is only stored if it is one of the practices this user can reach (the list comes from the
 * database under the user's own Row Level Security), so the cookie can never grant access.
 */
export async function POST(req: Request) {
  try {
    const { practiceId } = bodySchema.parse(await readJson(req));
    const ctx = await requirePracticeContext();
    if (!ctx.practices.some((p) => p.id === practiceId)) throw forbidden("You do not have access to that practice");

    (await cookies()).set(ACTIVE_PRACTICE_COOKIE, practiceId, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    return ok({ practiceId });
  } catch (err) {
    return toErrorResponse(err);
  }
}
