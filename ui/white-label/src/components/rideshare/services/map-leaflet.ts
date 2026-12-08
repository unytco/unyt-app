import { Map } from "../types/map";
import * as L from "leaflet";
import { GeoJsonObject } from "geojson";
import iconRetinaUrl from "leaflet/dist/images/marker-icon-2x.png";
import iconUrl from "leaflet/dist/images/marker-icon.png";
import shadowUrl from "leaflet/dist/images/marker-shadow.png";

// Fix Leaflet's default icon paths for bundled environments
// @ts-ignore
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({ iconRetinaUrl, iconUrl, shadowUrl });

/**
 * Map based on leaflet
 */
export class MapLeaflet implements Map {
  #map: L.Map;
  #markerFrom: null | L.Layer;
  #markerTo: null | L.Layer;
  #pathLayer: null | L.Layer;
  #regionCircle: null | L.Circle;

  constructor(elementOrId: string | HTMLElement) {
    this.#map = L.map(elementOrId as any);
    this.#markerFrom = null;
    this.#markerTo = null;
    this.#pathLayer = null;
    this.#regionCircle = null;

    // Set initial world view
    this.#map.setView([20, 0], 2);

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="http://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(this.#map);
  }

  #clear(): void {
    if (this.#markerFrom) {
      this.#map.removeLayer(this.#markerFrom);
      this.#markerFrom = null;
    }
    if (this.#markerTo) {
      this.#map.removeLayer(this.#markerTo);
      this.#markerTo = null;
    }
    if (this.#pathLayer) {
      this.#map.removeLayer(this.#pathLayer);
      this.#pathLayer = null;
    }
  }

  /**
   * Force the map to recalculate its size.
   */
  invalidateSize(): void {
    this.#map.invalidateSize();
  }

  /**
   * Set the map view to a specific center and zoom level.
   */
  setView(center: { lat: number; lon: number }, zoom: number): void {
    this.#map.setView([center.lat, center.lon], zoom);
  }

  /**
   * Pan the map to the left to avoid covering the circle with the control panel.
   */
  panLeft(): void {
    const mapSize = this.#map.getSize();
    // Pan right by approximately 15% of the map width (positive value moves map right)
    this.#map.panBy([mapSize.x * 0.15, 0], { animate: true, duration: 0.5 });
  }

  /**
   * Draw a circle showing the allowed region boundary.
   */
  setRegionCircle(center: { lat: number; lon: number }, radiusKm: number): void {
    // Remove existing circle if any
    if (this.#regionCircle) {
      this.#map.removeLayer(this.#regionCircle);
    }

    // Draw new circle
    this.#regionCircle = L.circle([center.lat, center.lon], {
      color: "#084fa2",
      fillColor: "#084fa2",
      fillOpacity: 0.1,
      radius: radiusKm * 1000, // Convert km to meters
      weight: 2,
    });

    this.#map.addLayer(this.#regionCircle);
  }

  /**
   * Remove the region circle from the map.
   */
  clearRegionCircle(): void {
    if (this.#regionCircle) {
      this.#map.removeLayer(this.#regionCircle);
      this.#regionCircle = null;
    }
  }

  /**
   * Render a map with given features.
   */
  render(input: {
    from?: { lat: number; lon: number };
    to?: { lat: number; lon: number };
    path?: GeoJsonObject;
  }): void {
    this.#clear();

    const { from, to, path } = input;

    // Don't reset the map view if no addresses yet - preserve region circle view
    if (!from) {
      return;
    }

    this.#markerFrom = L.marker([from.lat, from.lon]);
    this.#map.addLayer(this.#markerFrom);

    if (!to) {
      this.#map.setView([from.lat, from.lon], 12);
      return;
    }

    this.#markerTo = L.marker([to.lat, to.lon]);
    this.#map.addLayer(this.#markerTo);

    this.#map.fitBounds(L.latLngBounds(L.latLng(from.lat, from.lon), L.latLng(to.lat, to.lon)));

    if (!path) {
      return;
    }

    this.#pathLayer = L.geoJSON(path);
    this.#map.addLayer(this.#pathLayer);
  }
}
