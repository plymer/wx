import "dotenv/config";
import { lt, sql } from "drizzle-orm";
import { readGzipFile } from "./read-gzip.js";
import { xmlParser } from "../lib/utils.js";
import { tafs } from "../db/schemas.drizzle.js";
import type { CacheTafData, DataProcessResult, TafData, XMLCacheFile } from "../lib/types.js";
import { tafSchema } from "../lib/validation.js";
import { HOUR } from "../lib/constants.js";

import { pgDb as db } from "../services/database.js";
import { UPSERT_BATCH_SIZE } from "../config/alphanumeric.config.js";

const RESOURCE_URL = "https://aviationweather.gov/data/cache/tafs.cache.xml.gz";

export async function getTafs(): Promise<DataProcessResult> {
  if (!db) {
    throw new Error("[TAF] Database connection failed.");
  }

  const xml = await readGzipFile(RESOURCE_URL, "taf");

  if (xml === null) return { result: "skipped" };

  const { parser } = xmlParser();

  const tafData = (parser.parse(xml) as XMLCacheFile<CacheTafData, "taf">).response.data.taf;

  try {
    const output: TafData[] = tafData
      .map((taf) => {
        // if we can't geo-location the metars, throw them out
        if (taf.longitude === -99.99 || taf.latitude === -99.99 || taf.elevationM === 9999) return;

        // use our validation schema to make sure we are passing valid data into the database
        const parsed = tafSchema.safeParse(taf);

        if (!parsed.success) {
          console.error(parsed.error);
          throw new Error(parsed.error.message);
        }

        // destructure the parsed data to get the fields we want
        const { stationId: siteId, issueTime: validTime, rawText } = parsed.data;

        // return the data, ready to be inserted into the database
        return {
          siteId,
          validTime,
          rawText,
        };
      })
      .filter((entry) => entry !== undefined);

    const dedupedOutput = [
      ...new Map(
        output.map((taf) => [
          `${taf.siteId}|${taf.validTime instanceof Date ? taf.validTime.toISOString() : String(taf.validTime)}`,
          taf,
        ]),
      ).values(),
    ];

    await db.transaction(async (tx) => {
      // delete any tafs older than 24 hours within the transaction
      await tx.delete(tafs).where(lt(tafs.validTime, new Date(Date.now() - 24 * HOUR)));

      // insert the taf data in sequential batches, or update each taf if it already exists
      if (dedupedOutput.length > 0) {
        for (let i = 0; i < dedupedOutput.length; i += UPSERT_BATCH_SIZE) {
          const batch = dedupedOutput.slice(i, i + UPSERT_BATCH_SIZE);

          await tx
            .insert(tafs)
            .values(batch)
            .onConflictDoUpdate({
              target: [tafs.siteId, tafs.validTime],
              set: { rawText: sql`excluded.raw_text` },
            });
        }
      }
    });

    return { result: "success" };
  } catch (error) {
    console.log(`[TAF] Error processing TAF cache file: ${(error as Error).message}`);
    return { result: "error" };
  }
}
