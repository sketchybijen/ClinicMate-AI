import { knowledgeCollection } from "@/lib/api/knowledge-crud";
import { entryCreateSchema, entryPatchSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";
const crud = knowledgeCollection("knowledge_entries", { create: entryCreateSchema, patch: entryPatchSchema });

/** GET /api/knowledge/entries — list, with pending (unpublished) edits applied and flagged. */
export const GET = () => crud.list();
/** POST /api/knowledge/entries — create. The new row starts as an unpublished draft. */
export const POST = (req: Request) => crud.create(req);
