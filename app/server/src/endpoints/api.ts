import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { productSchema, tileSchema } from "../validationSchemas/tiles.zod.js";
import { redisCache } from "../middleware/redisCache.js";
import { MINUTE } from "../lib/constants.js";
import { COUNT_FIELD } from "../lib/updateRequestStats.js";
import { cacheClient } from "../services/redis.js";
import type { TileJSON } from "../lib/types.js";

const apiRouter = new Hono();

apiRouter.get("/health", (c) => {
  return c.json({ status: "ok" });
});

apiRouter.get("/stats", async (c) => {
  if (!cacheClient || !cacheClient.isReady) {
    console.warn("[REQUEST STATS] Redis client is not initialized.");
    return;
  }

  const statsKeys: string[] = [];

  for await (const k of cacheClient.scanIterator({ MATCH: "stats:*", COUNT: 100 })) {
    statsKeys.push(...k);
  }

  if (statsKeys.length === 0) return c.text("no stats available");

  const values = (await Promise.all(statsKeys.map((key) => cacheClient.hGet(key, COUNT_FIELD))))
    .filter((count): count is string => count !== null)
    .map((count, idx) => {
      const keyParts = statsKeys[idx].replace("stats:", "").split(":");

      switch (keyParts[0]) {
        case "hours": {
          const [type, hours] = keyParts;
          return { type, hours: parseInt(hours, 10), count: parseInt(count, 10) };
        }
        case "siteId": {
          const [type, date, site] = keyParts;
          return { type, date, site, count: parseInt(count, 10) };
        }

        case "position": {
          const [type, date, tile] = keyParts;
          return { type, date, tile, count: parseInt(count, 10) };
        }

        default:
          return { ...keyParts };
      }
    })
    .sort((a, b) => (a.type ? a.type.localeCompare(b.type || "") : -1));

  return c.json(values, 200);
});

apiRouter.get("/tiles/:product", zValidator("param", productSchema), async (c) => {
  const { product } = c.req.valid("param");

  const currentMinute = Math.round(new Date().getTime() / MINUTE) * MINUTE;

  const tileJSON = await fetch(`http://localhost:3001/${product}`).then((res) => res.json() as Promise<TileJSON>);

  const upgradeToSecure = process.env["NODE_ENV"] === "production";
  const apiRoot = c.req.url.substring(0, c.req.url.lastIndexOf("/"));
  const basePath = upgradeToSecure ? apiRoot.replace("http://", "https://") : apiRoot;

  tileJSON.tiles = [`${basePath}/${product}/${currentMinute}/{z}/{x}/{y}`];

  return c.json(tileJSON);
});

apiRouter.get("/tiles/:product/:z/:x/:y", zValidator("param", tileSchema), async (c) => {
  const { product, z, x, y } = c.req.valid("param");

  const tileResponse = await fetch(`http://localhost:3001/${product}/${z}/${x}/${y}`);

  if (!tileResponse.ok || !tileResponse.headers.get("Content-Type") || !tileResponse.body)
    return c.text("Tile not found", 404);

  c.header("Content-Type", tileResponse.headers.get("Content-Type")!);

  // await updateRequestStatsByTime({ position: `${z}-${x}-${y}` });
  return c.body(tileResponse.body as unknown as any);
});

apiRouter.get("/tiles/:product/:t/:z/:x/:y", redisCache(MINUTE, "mvt"), zValidator("param", tileSchema), async (c) => {
  const { product, z, x, y } = c.req.valid("param");

  const tileResponse = await fetch(`http://localhost:3001/${product}/${z}/${x}/${y}`);

  if (!tileResponse.ok || !tileResponse.headers.get("Content-Type") || !tileResponse.body)
    return c.text("Tile not found", 404);

  c.header("Content-Type", tileResponse.headers.get("Content-Type")!);

  // await updateRequestStatsByTime({ position: `${z}-${x}-${y}` });

  return c.body(tileResponse.body as unknown as any);
});

export { apiRouter };
