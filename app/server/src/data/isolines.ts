import { lt, sql } from "drizzle-orm";

import {
  generateMarchedIsolines,
  getExtremaLocations,
  getIsolineThreshold,
  type Tuple2DWithValue,
} from "@plymer/fast-barnes-ts";

import { isolines, mslpExtrema } from "../db/schemas.drizzle.js";
import { lonLatToWebMercator } from "../lib/utils.js";
import { HOUR, MINUTE } from "../lib/constants.js";
import { pgDb as db } from "../services/database.js";
import type { DataProcessResult } from "../lib/types.js";

// export const DATA_TYPES = ["mslp", "tt", "td"] as const;
export const DATA_TYPES = ["mslp", "tt"] as const;

export async function createIsolines(): Promise<DataProcessResult> {
  // const DATA_TYPES = ["mslp", "tt"] as const;
  const BASE_RESOLUTION = 2048;

  type IsolineConfig = Record<
    (typeof DATA_TYPES)[number],
    {
      spacing: number;
      resolution: number | readonly [number, number];
      sigma: ReadonlyArray<number>;
      allowedRange: readonly [number, number];
    }
  >;

  const CONFIG: IsolineConfig = {
    mslp: {
      spacing: 4,
      resolution: [BASE_RESOLUTION, BASE_RESOLUTION / 1.45],
      sigma: [1.1, 2.2],
      allowedRange: [850, 1100],
    },
    tt: {
      spacing: 5,
      resolution: [BASE_RESOLUTION * 1.5, (BASE_RESOLUTION * 1.5) / 1.45],
      sigma: [0.6, 1.2],
      allowedRange: [-90, 60],
    },
    // td: {
    //   spacing: 2,
    //   resolution: [BASE_RESOLUTION * 1.5, (BASE_RESOLUTION * 1.5) / 1.45],
    //   sigma: [0.4, 0.6],
    // },
  };

  const now = new Date().getTime();

  try {
    if (!db) {
      throw new Error("[ISOLINES] Database connection failed.");
    }

    await db.transaction(async (tx) => {
      await tx.delete(isolines).where(lt(isolines.startTime, new Date(now - 3.5 * HOUR)));
      await tx.delete(mslpExtrema).where(lt(mslpExtrema.startTime, new Date(now - 3.5 * HOUR)));
    });
  } catch (error) {
    console.error("[ISOLINES] Error during isoline processing:", (error as Error).stack);
    return { result: "error" };
  }

  for await (const dataType of DATA_TYPES) {
    const northernHemisphereQuery = sql`
          SELECT DISTINCT ON (site_id)
            metars.${sql.identifier(dataType)} AS value,
            ST_X(ST_Transform("geometry", 4326)) AS lng,
            ST_Y(ST_Transform("geometry", 4326)) AS lat
          FROM metars
          WHERE valid_time >= NOW() - INTERVAL '90 minute'
           AND ST_Intersects(
              ST_Transform("geometry", 4326),
              ST_MakeEnvelope(-180, 10, 180, 85, 4326)
            )
          ORDER BY site_id, valid_time DESC
        `;

    const northAmericaQuery = sql`
          SELECT DISTINCT ON (site_id)
            metars.${sql.identifier(dataType)} AS value,
            ST_X(ST_Transform("geometry", 4326)) AS lng,
            ST_Y(ST_Transform("geometry", 4326)) AS lat
          FROM metars
          WHERE valid_time >= NOW() - INTERVAL '90 minute'
            AND ST_Intersects(
              ST_Transform("geometry", 4326),
              ST_MakeEnvelope(-130, 25, -30, 60, 4326)
            )
          ORDER BY site_id, valid_time DESC
        `;

    const queryResult = await db.execute(dataType === "mslp" ? northernHemisphereQuery : northAmericaQuery);

    const rows = queryResult.rows as Array<{
      value: number | null;
      lng: number;
      lat: number;
    }>;

    const [rangeMin, rangeMax] = CONFIG[dataType].allowedRange;

    const tupleData: Tuple2DWithValue[] = rows
      .filter((row) => row.value !== null && row.value >= rangeMin && row.value <= rangeMax)
      .map((row) => [row.lng, row.lat, row.value as number]);

    if (tupleData.length === 0) {
      console.warn(`[ISOLINES] Skipping '${dataType}' due to no valid values in range ${rangeMin}..${rangeMax}.`);
      continue;
    }

    const [valueMin, valueMax] = tupleData.reduce(
      (acc, [, , value]) => [Math.min(acc[0], value), Math.max(acc[1], value)],
      [Infinity, -Infinity] as [number, number],
    );

    let thresholdStep = CONFIG[dataType].spacing;
    const thresholdCount = Math.ceil((valueMax - valueMin) / thresholdStep) + 1;

    if (thresholdCount > 255) {
      const stepMultiple = Math.ceil((valueMax - valueMin) / (254 * thresholdStep));
      thresholdStep = thresholdStep * stepMultiple;

      console.warn(
        `[ISOLINES] '${dataType}' threshold count ${thresholdCount} exceeded 255. Increasing step to ${thresholdStep}.`,
      );
    }

    const { barnesParams, barnesResult, ...marched } = generateMarchedIsolines(tupleData, {
      thresholdStep,
      resolution: CONFIG[dataType].resolution as [number, number],
      sigma: CONFIG[dataType].sigma,
    });

    const lineData = marched.polylines
      .map((line, idx) => {
        const coords = line.map(([lng, lat]) => {
          const { x, y } = lonLatToWebMercator(lng, lat);
          return `${x} ${y}`;
        });

        const value = getIsolineThreshold(marched, idx);

        return { value, geometry: `(${coords.join(",")})` };
      })
      .reduce(
        (acc, line) => {
          acc[line.value] = acc[line.value] || [];
          acc[line.value].push(line.geometry);
          return acc;
        },
        {} as Record<number, string[]>,
      );

    const isolineData = Object.entries(lineData).map(([value, geometries]) => ({
      expiryTime: new Date(now + 10 * MINUTE),
      startTime: new Date(now),
      value: Number(value),
      lineType: dataType,
      geometry: `MULTILINESTRING(${geometries.join(",")})`,
    }));

    await db.insert(isolines).values(isolineData);

    if (dataType === "mslp") {
      const extremaPointData = getExtremaLocations(
        dataType,
        barnesResult,
        barnesParams.x0,
        barnesParams.step,
        { minProminence: 0.00000001 },
        barnesParams.unproject,
      );

      console.log(`[ISOLINES] Found ${extremaPointData.length} ${dataType} extrema points to store.`);

      const extrema = extremaPointData.map((point) => ({
        expiryTime: new Date(now + 10 * MINUTE),
        kind: point.kind,
        startTime: new Date(now),
        value: point.value,
        geometry: point.geometry,
      }));

      await db.insert(mslpExtrema).values(extrema);
    }

    console.log(`[ISOLINES] '${dataType}' processing completed and results were stored.`);
  }

  return { result: "success" };
}
