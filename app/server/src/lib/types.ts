import type { InferSelectModel } from "drizzle-orm";
import type { FeatureCollection, MultiPolygon, Point } from "geojson";

import { metars, aqData, sigmets, stations, tafs } from "../db/schemas.drizzle.js";
import { z } from "zod";
import { awcSigmetsSchema, aqSchema, metarSchema, pirepSchema, stationSchema, tafSchema } from "./validation.js";

import { XMET_TYPES } from "../config/alphanumeric.config.js";
import type { OUTLOOK_OFFICES } from "../config/charts.config.js";

export type Prettify<T> = {
  [K in keyof T]: T[K];
} & {};

export type Nullable<T> = {
  [K in keyof T]: T[K] | null;
};

export type DataProcessResult = {
  result: "success" | "error" | "skipped";
};

export type GFAData = {
  domain: string;
  cldwx: string[];
  turbc: string[];
};

export type OtherChartData = {
  domain: string;
  images: string[];
};

export type OutlookOffices = (typeof OUTLOOK_OFFICES)[number];

export type OutlookData = Record<OutlookOffices, Record<string, RegionData>>;

export type RegionData = {
  office: OutlookOffices;
  id: string;
  name: string;
  panels: Panel[];
};

export type Panel = {
  id: string;
  name: string;
  date: string;
  product: string;
  office: OutlookOffices;
  region: string;
  validPeriod: string;
  url: string;
};

export type XmetTypes = (typeof XMET_TYPES)[number];

export type XmetAPIData = {
  firRegion: string;
  issuer: string;
  header: string;
  domain: string;
  alphaCode?: string;
  charCode: string;
  numberCode: number;
  sequenceId: string;
  startTime: number;
  endTime: number;
  hazard: string;
  motionVector: {
    direction: number | null;
    speed: number;
  };
  text: string;
  dataType: XmetTypes;
};

export type XmetGeoJSON = FeatureCollection<MultiPolygon, XmetAPIData>;

export type RadarDomains = "national";
export type SatelliteDomains = "east" | "west" | "europe" | "indianOcean" | "himawari" | "nowcoast";
export type WMSDomains = Prettify<RadarDomains | SatelliteDomains>;
export type WMSLayerTypes = "radar" | "satellite";
export type WMSLayer = {
  name: string;
  dimension: string;
  domain: WMSDomains;
  type: WMSLayerTypes;
  title?: string;
  timeSteps?: {
    validTime: number;
  }[];
};

export type XMLCacheFile<TData, TDataName extends string> = {
  response: {
    requestIndex: number;
    dataSource: { name: string };
    request: { type: string };
    errors: any;
    warnings: any;
    timeTakenMs: number;
    data: { [Key in TDataName extends string ? TDataName : string]: TData[] };
  };
};

export type TileJSON = {
  tilejson: string;
  tiles: string[];
  description: string;
  name: string;
};

// data from aq csv files
export type CSVAQData = z.infer<typeof aqSchema>;

// data from the avwx cache files
export type CacheStationData = z.infer<typeof stationSchema>;
export type CacheMetarData = z.infer<typeof metarSchema>;
export type CacheTafData = z.infer<typeof tafSchema>;
export type CachePirepData = z.infer<typeof pirepSchema>;
export type CacheSigmetsData = z.infer<typeof awcSigmetsSchema>;

// database schema-derived types
export type AQData = InferSelectModel<typeof aqData>;
export type StationData = InferSelectModel<typeof stations>;
export type MetarData = InferSelectModel<typeof metars>;
export type TafData = InferSelectModel<typeof tafs>;
// export type PirepData = InferSelectModel<typeof pireps>;
export type SigmetData = InferSelectModel<typeof sigmets>;

export type WmoDirection =
  | "N"
  | "NNE"
  | "NE"
  | "ENE"
  | "E"
  | "ESE"
  | "SE"
  | "SSE"
  | "S"
  | "SSW"
  | "SW"
  | "WSW"
  | "W"
  | "WNW"
  | "NW"
  | "NNW"
  | "-";

export type TextDirection =
  | "NORTH"
  | "NORTHNORTHEAST"
  | "NORTHEAST"
  | "EASTNORTHEAST"
  | "EAST"
  | "EASTSOUTHEAST"
  | "SOUTHEAST"
  | "SOUTHSOUTHEAST"
  | "SOUTH"
  | "SOUTH-SOUTHWEST"
  | "SOUTHWEST"
  | "WEST-SOUTHWEST"
  | "WEST"
  | "WEST-NORTHWEST"
  | "NORTHWEST"
  | "NORTH-NORTHWEST";

export type AirQualityData = Prettify<Nullable<Omit<AQData, "lat" | "lon" | "validTime"> & { validTime: Date }>>;

export type RawIntlSigmetData = {
  isigmetId: number;
  icaoId: string;
  firId: string;
  firName: string;
  receiptTime: string;
  validTimeFrom: number;
  validTimeTo: number;
  seriesId: string;
  hazard: string;
  qualifier: string;
  base: number | null;
  top: number | null;
  geom: "AREA" | "AREAS";
  coords: Coords[] | Coords[][];
  dir: WmoDirection | null;
  spd: "STNR" | number | null;
  chng: "NC" | "WKN" | "INTSF";
  rawSigmet: string;
};

// used in intermediate steps of the api data return for /wxmap/metars
export type MetarElements = Prettify<Omit<MetarData, "siteId" | "rawText" | "geometry" | "createdAt">>;
export type StationPlotData = {
  siteId: string;
  stationPriority: number;
  metars: MetarElements[];
};

export type MetarWithStation = Prettify<
  Omit<MetarData, "rawText" | "createdAt" | "geometry" | "stationPriority" | "stationType" | "obType" | "ceiling"> & {
    stations: {
      lat: number;
      lon: number;
    } | null;
  }
>;

export type StationPlotPopupData = {
  siteName: string | null;
  siteCountry: string | null;
  siteState: string | null;
  metars: string[];
  taf: string | null;
};

// used for the rendering and filtering of station plots on the map
export type StationPlotGeoJSON = FeatureCollection<
  Point,
  Prettify<Omit<MetarData, "rawText"> & { validTimeString: string }>
>;

export type Coords = { lat: number; lon: number };

export type AlertType = "warning" | "watch" | "advisory" | "statement";
export type AlertColour = "grey" | "yellow" | "orange" | "red";

export type WxOAlert = {
  alertCode: string;
  status: "ended" | "active";
  type: AlertType;
  colour: AlertColour;
  issueTime: string;
  timezone: string;
  issueTimeText: string;
  expiryTime: string;
  eventOnsetTime: string;
  eventEndTime: string;
  bannerText: string;
  alertNameShort: string;
  text: string;
  impact: string;
  confidence: string;
};

export type WxOPolygonAlert = Record<string, WxOAlert>;

export type WxOAPIResponse = {
  displayName: string;
  lastUpdated: number;
  alert: {
    zoneId: string;
    uuid: string;
    mostSevere: string;
    alerts: WxOAlert[];
    lastUpdated: number;
    hwyMostSevere: string;
  };
  observation: {
    observedAt: string;
    provinceCode: string;
    tcid: string;
    timeStamp: string;
    iconCode: string;
    condition: string;
    temperature: {
      metric: string;
      metricUnrounded: string;
    };
    dewpoint: {
      metric: string;
      metricUnrounded: string;
    };
    feelsLike: {
      metric: string;
    };
    pressure: {
      metric: string;
    };
    tendency: string;
    visibility: {
      metric: string;
    };
    humidity: string;
    windSpeed: {
      metric: string;
    };
    windGust: {
      metric: string;
    };
    windDirection: string;
  };
  dailyFcst: {
    regionalNormals: {
      metric: {
        highTemp: number;
        lowTemp: number;
      };
    };
    daily: Array<{
      date: string;
      periodID: number;
      periodLabel: string;
      iconCode: string;
      text: string;
      temperature: { metric: string; imperial: string; periodHigh?: number; periodLow?: number };
    }>;
    dailyIssuedTimeEpoch: string;
  };
  aqhi: {
    riskText: string;
    aqhiVal: number;
    epochTime: number;
  };
  riseSet: {
    set: {
      time12h: string;
      epochTimeRounded: string;
      time: string;
    };
    timeZone: string;
    rise: {
      time12h: string;
      epochTimeRounded: string;
      time: string;
    };
  };
  riseSetNextDay: {
    set: {
      time12h: string;
      epochTimeRounded: string;
      time: string;
    };
    timeZone: string;
    rise: {
      time12h: string;
      epochTimeRounded: string;
      time: string;
    };
  };
  riseData: Array<{
    set: {
      time12h: string;
      epochTimeRounded: string;
      time: string;
    };
    timeZone: string;
    rise: {
      time12h: string;
      epochTimeRounded: string;
      time: string;
    };
  }>;
  metNotes: Array<unknown>;
  aqhiFcst: {
    epochTime: number;
    daily: Array<{
      aqhiVal: number;
      periodID: number;
    }>;
  };
  zonePoly: string;
  province: string;
  tcId: string;
  climateId: string;
  tc2Id: string;
};

export type WxOAlertFeatureProperties = {
  index: string;
  name: string;
  prov: string;
  alerts: {
    zoneName: string;
    prov: string;
    status: string;
    locId: string;
    feaId: string;
    program: string;
    wxoCode: string;
    zones: string[];
    alertRef: string;
  }[];
};

export type WxOAlertVisualGeometryProperties = {
  index: string;
  class: AlertType;
  riskColour: AlertColour;
  level: number;
  weighting: number;
  program: string;
  zoneType: "freeform" | "fixed";
  alertId: string; // this maps to the WxOAlertMetadataProperties.id field
};

export type WxOAlertMetadataProperties = {
  alertCode: string;
  type: AlertType;
  zoneType: "freeform" | "fixed";
  alertName: string;
  alertNameShort: string;
  program: string;
  issueTime: string;
  timezone: string;
  issueTimeText: string;
  issuingOfficeTZ: string;
  id: string;
  expiry: string;
  text: string;
  bannerText: string;
  headerText: string;
  colour: AlertColour;
  impact: string;
  confidence: string;
  level: number;
  dataType: "publicAlert";
};

export type WxOAlertMapProperties = Prettify<
  Omit<WxOAlertMetadataProperties, "type" | "issueTime" | "expiry"> & {
    alertType: AlertType;
    startTime: number;
    expiryTime: number;
  }
>;

export type PointForecastData = {
  placeName: string;
  currentConditions: {
    time: string;
    siteId: string;
    siteName: string;
    iconCode: string;
    weather: {
      condition: string;
      tt: string;
      td: string;
      vis: string;
      mslp: string;
      humidity: string;
      wSpd: string;
      wDir: string;
      wGust: string;
    };
    aqhi: {
      value: number;
      time: number;
      text: string | undefined;
    };
  };
  alerts: {
    type: AlertType;
    issueTime: string;
    timezone: string;
    issueTimeText: string;
    expiryTime: string;
    eventOnsetTime: string;
    eventEndTime: string;
    bannerText: string;
    text: string;
  }[];
  normals: {
    high: number;
    low: number;
  };
  dailyForecasts: {
    date: string;
    id: number;
    label: string;
    text: string;
    iconCode: string;
    tt: string;
    ttType: "high" | "low";
    aqhiVal: number;
  }[];
  riseSet: {
    rise: string;
    set: string;
  };
};
