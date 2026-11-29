import type { Feature, MultiPolygon } from "geojson";
import { TRPCError } from "@trpc/server";

import {
  metarSchema,
  publicBulletinSchema,
  publicPointSchema,
  singleSiteSchema,
  xmetSchema,
} from "../validationSchemas/alphanumeric.zod.js";
import type { XmetEventData } from "../lib/alphanumeric.types.js";
import { getSunTimes, isConvectiveSigmet, processCoordinates, stringifyPosition } from "../lib/utils.js";

import { DEFAULT_REMOTE_HEADERS, HOUR } from "../lib/constants.js";

import { publicProcedure, router } from "../services/trpc.js";
import type { PointForecastData, WxOAPIResponse, XmetGeoJSON } from "../lib/types.js";
import { pgDb as db } from "../services/database.js";

// import { updateRequestStats, updateRequestStatsByTime } from "../lib/updateRequestStats.js";

export const alphanumericRouter = router({
  metars: publicProcedure.input(metarSchema).query(async ({ input }) => {
    if (!db) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No avwx connection available" });
    }

    const { site, hrs } = input;
    const siteId = site === "CYEU" ? "CWEU" : site;

    // updateRequestStatsByTime({ siteId }); // may need to make this awaited
    // updateRequestStats({ hours: hrs });

    console.log("[API] Requesting METARs for:", siteId, "for the last", hrs, "hours");

    try {
      const metarData = await db.query.metars.findMany({
        where: { siteId, validTime: { gte: new Date(Date.now() - hrs * HOUR) } },
        columns: { rawText: true },
        orderBy: { validTime: "asc" },
      });

      if (!metarData || metarData.length === 0) {
        return undefined;
      }

      return metarData.map((m) => m.rawText).filter((m) => m !== null && m !== undefined);
    } catch (error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }),

  sitedata: publicProcedure.input(singleSiteSchema).query(async ({ input }) => {
    if (!db) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No avwx connection available" });
    }

    const { site } = input;
    const siteId = site === "CWEU" ? "CYEU" : site;

    console.log("[API] Requesting site data for:", siteId);

    try {
      const stationData = await db.query.stations.findFirst({
        where: { siteId },
      });

      if (!stationData) {
        return undefined;
      }

      const { name, lat, lon, elevF, elevM, country, state } = stationData;

      const { rise: sunrise, set: sunset } = getSunTimes([lon, lat]);
      const { lat: latString, lon: lonString } = stringifyPosition([lon, lat]);

      return {
        siteId,
        name,
        lat: latString,
        lon: lonString,
        rawLat: lat,
        rawLon: lon,
        elevF,
        elevM,
        country,
        state,
        sunrise,
        sunset,
      };
    } catch (error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }),

  taf: publicProcedure.input(singleSiteSchema).query(async ({ input }) => {
    if (!db) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No avwx connection available" });
    }

    const { site } = input;
    const siteId = site === "CWEU" ? "CYEU" : site;

    console.log("[API] Requesting TAF for:", siteId);

    try {
      const tafData = await db.query.tafs.findMany({
        columns: { rawText: true },
        where: { siteId },
        orderBy: { validTime: "desc" },
      });

      if (!tafData || tafData.length === 0) {
        return undefined;
      }

      return tafData[0].rawText ? tafData[0].rawText : undefined;
    } catch (error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }),

  publicBulletin: publicProcedure.input(publicBulletinSchema).query(async ({ input }): Promise<string> => {
    const { bulletin, office } = input;

    const searchUrl =
      bulletin === "focn45" && office === "cwwg"
        ? "https://tgftp.nws.noaa.gov/data/raw/fo/focn45.cwwg..txt"
        : `https://weather.gc.ca/forecast/public_bulletins_e.html?Bulletin=${bulletin}.${office}`;

    console.log(`[API] Requesting public bulletin for: ${bulletin.toUpperCase()} - ${office.toUpperCase()}`);

    try {
      const bulletinData: string = await fetch(searchUrl, { headers: DEFAULT_REMOTE_HEADERS }).then((bulletin) =>
        bulletin.text(),
      );

      if (bulletinData.length === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Bulletin data is empty" });
      }

      let output = bulletinData;

      if (bulletin !== "focn45") {
        const refPattern = /(\n[-]{2,})\n?((.+)\n){1,}([-]{2,})/g;
        const bulletinText = bulletinData.match(/<pre>[\s\S]*?<\/pre>/g);

        if (!bulletinText || bulletinText.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "No bulletin content found in response" });
        }

        output = bulletinText[0]
          .replace(/<pre>/g, "")
          .replace(/<\/pre>/g, "")
          .replace(refPattern, "");
      }

      return output;
    } catch (error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }),

  pointForecast: publicProcedure.input(publicPointSchema).query(async ({ input }): Promise<PointForecastData> => {
    const { lat, lon } = input;

    console.log("[API] Requesting point forecast for:", lat.toFixed(3), lon.toFixed(3));

    // https://weather.gc.ca/api/app/v3/en/Location/53.536,-113.494?type=city
    const apiUrl = `https://weather.gc.ca/api/app/v3/en/Location/${lat.toFixed(3)},${lon.toFixed(3)}?type=city`;

    try {
      const response = (await fetch(apiUrl, { headers: DEFAULT_REMOTE_HEADERS }).then((res) =>
        res.json(),
      )) as WxOAPIResponse[];

      if (!response) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No forecast data found for the provided coordinates" });
      }

      const data = response[0];
      // we want to extract and transform only the relevant parts that we want to show the client

      const alerts = data.alert.alerts
        ?.map((alert) => {
          if (alert.status === "ended") return undefined;

          return {
            type: alert.type,
            issueTime: alert.issueTime,
            timezone: alert.timezone,
            issueTimeText: alert.issueTimeText,
            expiryTime: alert.expiryTime,
            eventOnsetTime: alert.eventOnsetTime,
            eventEndTime: alert.eventEndTime,
            bannerText: alert.bannerText,
            text: alert.text,
          };
        })
        .filter((a) => a !== undefined);

      const ob = data.observation;
      const aq = data.aqhi;
      const aqFcst = data.aqhiFcst;

      const aqText = aq?.riskText ? aq.riskText.replace("Risk", "").trim() : undefined;

      const placeName = data.displayName;

      const currentConditions = {
        time: ob?.timeStamp,
        siteId: ob?.tcid,
        siteName: ob?.observedAt,
        iconCode: ob?.iconCode,
        weather: {
          condition: ob?.condition,
          tt: ob?.temperature?.metricUnrounded ?? ob?.temperature?.metric,
          td: ob?.dewpoint?.metricUnrounded ?? ob?.dewpoint?.metric,
          vis: ob?.visibility?.metric,
          mslp: ob?.pressure?.metric,
          humidity: ob?.humidity,
          wSpd: ob?.windSpeed?.metric,
          wDir: ob?.windDirection,
          wGust: ob?.windGust?.metric,
        },
        aqhi: { value: aq?.aqhiVal, time: aq?.epochTime, text: aqText },
      };

      const normals = {
        high: data.dailyFcst.regionalNormals.metric.highTemp,
        low: data.dailyFcst.regionalNormals.metric.lowTemp,
      };

      const dailyForecasts = data.dailyFcst.daily.map((period) => {
        return {
          date: period.date,
          id: period.periodID,
          label: period.periodLabel,
          text: period.text,
          iconCode: period.iconCode,
          ttType:
            period.temperature.periodHigh !== undefined && period.temperature.periodHigh !== null
              ? ("high" as const)
              : ("low" as const),
          tt: period.temperature.metric,
          aqhiVal: 9999,
        };
      });

      aqFcst?.daily?.forEach((aqhiPeriod, index) => {
        if (dailyForecasts[index]) {
          dailyForecasts[index].aqhiVal = aqhiPeriod.aqhiVal;
        }
      });

      const riseSet = { rise: data.riseSet.rise.time, set: data.riseSet.set.time };

      return { placeName, currentConditions, alerts, normals, dailyForecasts, riseSet };
    } catch (error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }),

  sigmets: publicProcedure.input(xmetSchema).query(async ({ input }) => {
    if (!db) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No avwx connection available" });
    }

    try {
      const { hours } = input;
      const queryResult = await db.query.sigmets.findMany({
        where: { endTime: { gt: new Date(Date.now() - hours * HOUR) } },
        orderBy: { endTime: "desc" },
      });

      const xmetList = queryResult.sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());

      const xmetEvents: XmetEventData[] = xmetList
        .map((xmet) => {
          const firRegion = xmet.firRegion;
          const issuer = xmet.issuer;
          const text = xmet.rawText;
          const domain = xmet.domain;
          const charCode = xmet.charCode;
          const numberCode = xmet.numberCode;
          const startTime = new Date(xmet.issueTime).getTime();
          const endTime = new Date(xmet.endTime).getTime();
          const motionVector = {
            direction: xmet.direction,
            speed: xmet.speed,
          };
          const header = xmet.header;

          const hazard = {
            type: xmet.hazard,
            trend: xmet.hazardTrend,
            top: xmet.hazardTop,
            bottom: xmet.hazardBottom,
            name: xmet.hazardName,
          };

          const dataType: "sigmet" = "sigmet";

          const shape = xmet.initialShape;
          const coords = processCoordinates(shape, 0, xmet.initialCoords);
          const sequenceId = !isConvectiveSigmet(header) ? `${domain}${charCode}` : `conv`;

          return {
            firRegion,
            issuer,
            text,
            domain,
            charCode,
            numberCode,
            sequenceId,
            startTime,
            endTime,
            motionVector,
            header,
            hazard,
            coords,
            dataType,
          };
        })
        .filter((xmet) => xmet !== undefined && xmet !== null);

      const output: Feature<MultiPolygon, XmetEventData>[] | undefined = xmetEvents
        .map((xmet) => {
          const {
            firRegion,
            issuer,
            text,
            domain,
            charCode,
            numberCode,
            sequenceId,
            startTime,
            endTime,
            motionVector,
            header,
            hazard,
            coords,
            dataType,
          } = xmet;

          if (!coords) return null;

          return {
            type: "Feature",
            geometry: {
              coordinates: [coords],
              type: "MultiPolygon",
            },
            properties: {
              firRegion,
              issuer,
              header,
              domain,
              charCode,
              numberCode,
              sequenceId,
              startTime,
              endTime,
              hazard,
              motionVector,
              text,
              dataType,
            },
          };
        })
        .filter((f): f is Feature<MultiPolygon, XmetEventData> => f !== null && f !== undefined);

      return { type: "FeatureCollection", features: output } as unknown as XmetGeoJSON;
    } catch (error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }),
});
