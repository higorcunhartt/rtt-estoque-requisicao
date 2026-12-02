import { handle, json } from "@/lib/server/http";
import { requireUser } from "@/lib/server/session";
import { sourceConfigured } from "@/lib/refresh";
import { readStatus } from "@/lib/store";

export const GET = handle(async (req: Request) => {
  await requireUser(req);
  const status = await readStatus();
  return json({
    ...status,
    config: {
      sistema: sourceConfigured(),
      agenda: process.env.SCHEDULE_LABEL || "08:00 e 13:00 (todos os dias)",
    },
  });
});
