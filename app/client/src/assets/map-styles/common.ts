export const PUBLIC_URL = new URL(import.meta.url).origin;
export const LOCAL_TILE_URL = import.meta.env.DEV ? `http://localhost:3000/api/tiles` : `${PUBLIC_URL}/api/tiles`;
export const ATTRIBUTION =
  "<a href='https://www.maplibre.org' target='_blank'>MapLibre</a> | " +
  "<a href='https://openfreemap.org' target='_blank'>OpenFreeMap</a> " +
  "<a href='https://www.openmaptiles.org/' target='_blank'>&copy; OpenMapTiles</a> " +
  "Data from <a href='https://www.openstreetmap.org/copyright' target='_blank'>OpenStreetMap</a>";
