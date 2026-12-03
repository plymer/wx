import { useBaseMap } from "@/stateStores/map/mapView";
import { useShowSatellite } from "@/stateStores/map/rasterData";
import { Layer } from "react-map-gl/maplibre";

export const HillshadeLayer = () => {
  const baseMap = useBaseMap();
  const showSatellite = useShowSatellite();
  const enabled = (baseMap === "hillshade" && !showSatellite) || baseMap === "liberty";

  if (!enabled) return null;

  return (
    <Layer
      id="hillshade-layer"
      key="hillshade-layer"
      type="hillshade"
      source="elevation"
      beforeId="satellite-target"
      paint={{
        "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 5, 0, 8, 0.5],
        "hillshade-highlight-color": baseMap === "liberty" ? "#fff" : "#999",
        "hillshade-shadow-color": baseMap === "liberty" ? "#aaa" : "#000",
        "hillshade-illumination-direction": 90,
      }}
    />
  );
};
