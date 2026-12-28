import { z } from "zod";

export const audioTrackParamsSchema = z.object({ id: z.uuid() }).strict();

export const audioAssetParamsSchema = z
  .object({
    id: z.uuid(),
    assetId: z.uuid(),
  })
  .strict();
