import { useStaticResourceUrl } from "@/hooks/useTileUrl";
import { useBaseMap } from "@/stateStores/map/mapView";
import { Source, Layer } from "react-map-gl/maplibre";

export const AerialImageryLayer = () => {
  const baseMap = useBaseMap();
  const enabled = baseMap === "aerial";
  const tileJsonUrl = useStaticResourceUrl("tiles", "hires-satellite");

  if (!enabled) return null;

  return (
    <Source id="aerial-imagery" type="raster" url={tileJsonUrl} tileSize={256}>
      <Layer id="aerial-imagery-layer" key="aerial-imagery-layer" type="raster" beforeId="satellite-target" />
    </Source>
  );
};
