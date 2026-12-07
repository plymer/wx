// this script will download and parse the station catalog 'cache' files from aviationweather.gov
// stations update once per day

import "dotenv/config";
import { sql } from "drizzle-orm";
import { readGzipFile } from "./read-gzip.js";
import { stations } from "../db/schemas.drizzle.js";
import { FEET_PER_METRE } from "../lib/constants.js";
import type { CacheStationData, DataProcessResult, StationData } from "../lib/types.js";
import { stationSchema } from "../lib/validation.js";
// import { scrapeWiki } from "./canada-airports.js";
import { pgDb as db } from "../services/database.js";
import { UPSERT_BATCH_SIZE } from "../config/alphanumeric.config.js";

const RESOURCE_URL = "https://aviationweather.gov/data/cache/stations.cache.json.gz";

export async function buildStationCatalog(): Promise<DataProcessResult> {
  if (!db) {
    throw new Error("[STATIONS] Database connection failed.");
  }

  let wasError = false;
  try {
    const data = await readGzipFile(RESOURCE_URL, "station");

    if (data === null) {
      console.log("[STATION] Station catalog is up to date, skipping fetch.");
      return { result: "skipped" };
    }

    // parse the JSON data
    const stationData: CacheStationData[] = JSON.parse(data);

    if (stationData.length === 0) {
      throw new Error(`[STATION] No station data found in the cache file.`);
    }

    const output: StationData[] = stationData
      .map((station) => {
        if (!station.icaoId) return undefined; // skip stations without an ICAO ID
        // parse our object and validate it against the schema
        const parsed = stationSchema.safeParse(station);
        if (!parsed.success) {
          // console.error(`[STATION] Invalid station data (${station.icaoId}): ${parsed.error.message}`);
          return undefined; // skip invalid station data
        }

        return {
          name: station.site,
          siteId: station.icaoId,
          lat: station.lat,
          lon: station.lon,
          elevF: Math.floor(station.elev * FEET_PER_METRE),
          elevM: station.elev,
          country: station.country,
          state: station.state,
          minZoom: 7.5, // default value, will be updated later
        };
      })
      .filter((entry) => entry !== undefined); // filter out any undefined entries

    const dedupedOutput = [...new Map(output.map((station) => [station.siteId, station])).values()];

    // insert the station data in sequential batches, or update each station if it already exists
    if (dedupedOutput.length > 0) {
      for (let i = 0; i < dedupedOutput.length; i += UPSERT_BATCH_SIZE) {
        const batch = dedupedOutput.slice(i, i + UPSERT_BATCH_SIZE);

        await db
          .insert(stations)
          .values(batch)
          .onConflictDoUpdate({
            target: stations.siteId,
            set: {
              name: sql`excluded.name`,
              lat: sql`excluded.lat`,
              lon: sql`excluded.lon`,
              elevF: sql`excluded.elev_f`,
              elevM: sql`excluded.elev_m`,
              country: sql`excluded.country`,
              state: sql`excluded.state`,
            },
          });
      }
    }
  } catch (error) {
    console.error(`[STATION] Error processing station cache file: ${(error as Error).message}`);
    wasError = true;
  }

  // try {
  //   await scrapeWiki();
  // } catch (error) {
  //   console.error(`[STATION] Error scraping Canadian Sites from Wikipedia: ${(error as Error).message}`);
  //   wasError = true;
  // }

  if (wasError) {
    return { result: "error" };
  } else {
    return { result: "success" };
  }
}
