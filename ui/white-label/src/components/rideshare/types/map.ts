import { GeoJsonObject } from "geojson";

/**
 * Map interface.
 */
export interface Map {
  /**
   * Force the map to recalculate its size.
   */
  invalidateSize(): void;

  /**
   * Render a map with given features.
   */
  render(input: {
    from?: { lat: number; lon: number };
    to?: { lat: number; lon: number };
    path?: GeoJsonObject;
  }): void;
}
