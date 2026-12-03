import { z } from "zod";

export const productSchema = z.object({ product: z.string() });

export const tileSchema = z.object({
  product: z.string(),
  t: z.coerce.number().optional(),
  x: z.coerce.number(),
  y: z.coerce.number(),
  z: z.coerce.number(),
});
