import { knowledgeCollection } from "@/lib/api/knowledge-crud";
import { faqCreateSchema, faqPatchSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";
const crud = knowledgeCollection("faqs", { create: faqCreateSchema, patch: faqPatchSchema });

/** GET /api/faqs — list, with pending (unpublished) edits applied and flagged. */
export const GET = () => crud.list();
/** POST /api/faqs — create. The new row starts as an unpublished draft. */
export const POST = (req: Request) => crud.create(req);
