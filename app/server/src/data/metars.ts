import "dotenv/config";
import { lt, sql } from "drizzle-orm";
import { lonLatToWebMercator } from "../lib/utils.js";
import { readGzipFile } from "./read-gzip.js";
import { xmlParser } from "../lib/utils.js";
import { metars } from "../db/schemas.drizzle.js";
import type { CacheMetarData, DataProcessResult, MetarData, XMLCacheFile } from "../lib/types.js";
import { metarSchema } from "../lib/validation.js";
import { HOUR } from "../lib/constants.js";
import { pgDb as db } from "../services/database.js";
import { UPSERT_BATCH_SIZE } from "../config/alphanumeric.config.js";

const RESOURCE_URL = "https://aviationweather.gov/data/cache/metars.cache.xml.gz";

export async function getMetars(): Promise<DataProcessResult> {
  if (!db) {
    throw new Error("[METAR] Database connection failed.");
  }

  const xml = await readGzipFile(RESOURCE_URL, "metar");

  if (xml === null) return { result: "skipped" };

  const { parser } = xmlParser();

  const metarData = (parser.parse(xml) as XMLCacheFile<CacheMetarData, "metar">).response.data.metar;
  const cycleCreatedAt = new Date();

  // const dataKeys = new Set<string>();

  try {
    const output: MetarData[] = metarData
      .map((metar) => {
        // if we can't geo-location the metars, throw them out
        if (metar.longitude === -99.99 || metar.latitude === -99.99 || metar.elevationM === 9999) return;

        // use our validation schema to make sure we are passing valid data into the database
        const parsed = metarSchema.safeParse(metar);

        if (!parsed.success) {
          console.error("PARSE ERROR", metar, parsed.error.issues);
          return;
        }

        // destructure the parsed data to get the fields we want
        const {
          latitude,
          longitude,
          stationId: siteId,
          observationTime: validTime,
          seaLevelPressureMb: mslp,
          rawText,
          flightCategory: category,
          tempC: tt,
          dewpointC: td,
          windDirDegrees: windDir,
          windGustKt: windGst,
          windSpeedKt: windSpd,
          wxString,
          visibilityStatuteMi: vis,
        } = parsed.data;

        const hasQnh = /Q\d{4}/.test(rawText);
        const outputMslp = mslp ? mslp : hasQnh ? parseInt(rawText.match(/Q\d{4}/)?.[0].substring(1) ?? "0") : null;

        let geometry: string | null = null;

        if (latitude !== undefined && longitude !== undefined) {
          const { x, y } = lonLatToWebMercator(longitude, latitude);
          geometry = `POINT(${x} ${y})`;
        }

        const timeString = `${validTime.getUTCHours().toString().padStart(2, "0")}:${validTime.getUTCMinutes().toString().padStart(2, "0")}`;

        // return the data, ready to be inserted into the database
        return {
          geometry,
          siteId,
          validTime,
          createdAt: cycleCreatedAt,
          stationPriority: 0,
          stationType: rawText.includes("AUTO") ? "AUTO" : "MANNED",
          obType: rawText.includes("SPECI") ? "SPECI" : "HOURLY",
          ceiling: null, // we can calculate this later i suppose
          timeString,
          rawText,
          category,
          windDir,
          windSpd,
          windGst,
          vis,
          wxString,
          mslp: outputMslp === 0 ? null : outputMslp,
          tt,
          td,
        };
      })
      .filter((entry) => entry !== undefined);

    const dedupedOutput = [
      ...new Map(
        output.map((metar) => [
          `${metar.siteId}|${metar.validTime instanceof Date ? metar.validTime.toISOString() : String(metar.validTime)}`,
          metar,
        ]),
      ).values(),
    ];

    // console.log(`[METAR] Inserting ${output.length} METARs...`);

    // console.log("METAR Data Keys:", Array.from(dataKeys).sort());

    // insert the metar data in one batch, or update each metar if it already exists
    if (dedupedOutput.length > 0) {
      for (let i = 0; i < dedupedOutput.length; i += UPSERT_BATCH_SIZE) {
        const batch = dedupedOutput.slice(i, i + UPSERT_BATCH_SIZE);

        await db
          .insert(metars)
          .values(batch)
          .onConflictDoUpdate({
            target: [metars.siteId, metars.validTime],
            set: {
              category: sql`excluded.category`,
              tt: sql`excluded.tt`,
              td: sql`excluded.td`,
              mslp: sql`excluded.mslp`,
              windDir: sql`excluded.wind_dir`,
              windSpd: sql`excluded.wind_spd`,
              windGst: sql`excluded.wind_gst`,
              vis: sql`excluded.vis`,
              wxString: sql`excluded.wx_string`,
              rawText: sql`excluded.raw_text`,
              geometry: sql`excluded.geometry`,
              createdAt: cycleCreatedAt,
            },
          });
      }
    }

    // console.log(`[METAR] Cleaning up old data...`);
    // now clean up the database and remove any metars older than 96 hours
    await db.delete(metars).where(lt(metars.validTime, new Date(Date.now() - 96 * HOUR)));
    return { result: "success" };

    // console.log(`[METAR] Cleanup complete.`);

    // console.log(`[METAR] Cache file processing complete.`);
  } catch (error) {
    console.error(`[METAR] Error processing cache file: ${(error as Error).stack}`);
    return { result: "error" };
  }
}
