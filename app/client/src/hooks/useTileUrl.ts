import { useClockTime } from "@/stateStores/map/animation";
import { useMemo } from "react";

export const useTileUrl = (product: string) => {
  const time = useClockTime();
  const tileUrl = useMemo(() => {
    const baseUrl = import.meta.env.DEV ? "http://localhost:3000/api/tiles" : "/api/tiles";
    return `${baseUrl}/${product}?${time}`;
  }, [product, time]);

  return tileUrl;
};

export const useStaticResourceUrl = (type: "tiles", product: string) => {
  const tileUrl = useMemo(() => {
    const baseUrl = import.meta.env.DEV ? `http://localhost:3000/api/${type}` : `/api/${type}`;
    return `${baseUrl}/${product}`;
  }, [type, product]);

  return tileUrl;
};
