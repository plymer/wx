import { useMemo } from "react";

export const useTileUrl = (product: string) => {
  const tileUrl = useMemo(() => {
    const baseUrl = import.meta.env.DEV ? "http://localhost:3000/api/tiles" : "/api/tiles";
    return `${baseUrl}/${product}`;
  }, [product]);

  return tileUrl;
};
