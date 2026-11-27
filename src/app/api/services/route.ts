import { knowledgeCollection } from "@/lib/api/knowledge-crud";
import { serviceCreateSchema, servicePatchSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";
const crud = knowledgeCollection("services", { create: serviceCreateSchema, patch: servicePatchSchema });

/** GET /api/services — list, with pending (unpublished) edits applied and flagged. */
export const GET = () => crud.list();
/** POST /api/services — create. The new row starts as an unpublished draft. */
export const POST = (req: Request) => crud.create(req);
