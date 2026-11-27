import { ApiError } from "./errors";
import { safeEqual } from "@/lib/whatsapp/signature";

/** Vercel Cron calls with "Authorization: Bearer <CRON_SECRET>". Anything else is rejected. */
export function requireCronSecret(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new ApiError(500, "not_configured", "CRON_SECRET is not set");
  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ") || !safeEqual(header.slice(7), secret)) {
    throw new ApiError(401, "unauthorized", "Invalid cron credentials");
  }
}
