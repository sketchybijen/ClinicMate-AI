import { requirePracticeContext } from "@/lib/api/auth";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { rateLimit } from "@/lib/api/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createReceptionistStore } from "@/lib/database/ai";
import { getAiProvider, aiMode } from "@/lib/ai/provider-factory";
import { runTestTurn } from "@/lib/knowledge/test-turn";
import { testChatSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/knowledge/test — "Test Your AI Receptionist".
 * Body: { messages: [{role, content}...], collected?, preview? }. The last message is the new customer message.
 *
 * Nothing is saved or sent: no customer, conversation, handover or appointment request is created.
 * The practice comes from the signed-in owner's membership, so only that practice's knowledge is used.
 * Rate limited, because in live mode every call is a paid AI request.
 */
export async function POST(req: Request) {
  try {
    const { practiceId, user } = await requirePracticeContext({ permission: "knowledge.edit" });
    rateLimit(`knowledge-test:${user.id}`, 30, 60_000);
    const body = testChatSchema.parse(await readJson(req));

    const result = await runTestTurn({
      store: createReceptionistStore(createSupabaseAdminClient()),
      provider: getAiProvider(),
      practiceId,
      messages: body.messages,
      collected: body.collected,
      preview: body.preview,
    });
    return ok({ ...result, aiMode: aiMode() });
  } catch (err) {
    return toErrorResponse(err);
  }
}
