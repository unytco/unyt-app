import { encodeHashToBase64 } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "@shoelace-style/shoelace/dist/components/select/select.js";
import { GeoJsonObject } from "geojson";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { connectionService } from "../../services";
import { transactionService } from "../../services/components/transaction-service";
import { sharedStyles } from "../../styles/global-css";
import type { LaneResponse } from "../../types/lane";
import { extractErrorMessage } from "../../utils/formatters";
import "../dropdowns/select-contact";
import { GeocodeNominatim } from "./services/geocode-nominatim";
import { MapLeaflet } from "./services/map-leaflet";
import { RouteOsrm } from "./services/route-osrm";
import { GeocodeResult } from "./types/geocode";
import { RouteResult } from "./types/route";

// Import Leaflet CSS
// @ts-expect-error - Vite will handle ?raw CSS imports
import leafletCss from "./leaflet.css?raw";

const USD_PER_KM = 1;
const USD_PER_MIN = 2;
const SERVICE_FEES = 1;

// Network region configuration
interface NetworkRegion {
  name: string;
  center: { lat: number; lon: number };
  radiusKm: number;
  zoom: number;
}

const NETWORK_REGIONS: Record<string, NetworkRegion> = {
  barcelona: {
    name: "Barcelona",
    center: { lat: 41.3851, lon: 2.1734 },
    radiusKm: 50,
    zoom: 12,
  },
  berlin: {
    name: "Berlin",
    center: { lat: 52.52, lon: 13.405 },
    radiusKm: 50,
    zoom: 12,
  },
  amsterdam: {
    name: "Amsterdam",
    center: { lat: 52.3676, lon: 4.9041 },
    radiusKm: 50,
    zoom: 12,
  },
};

@customElement("rideshare-modal")
export class RideshareModal extends LitElement {
  @property({ type: Boolean }) isOpen: boolean = false;

  @state() private geocodeFrom: GeocodeResult | null = null;
  @state() private geocodeTo: GeocodeResult | null = null;
  @state() private routeInfo: RouteResult | null = null;
  @state() private fromSearchValue: string = "";
  @state() private toSearchValue: string = "";
  @state() private isProcessing: boolean = false;
  @state() private statusMessage: string = "";
  @state() private lanes: LaneResponse[] = [];
  @state() private selectedLaneId: string | null = null;
  @state() private selectedDriver: string | null = null;
  @state() private isBooking: boolean = false;
  @state() private bookingError: string | null = null;
  @state() private calculatedPricing: {
    distanceKm: number;
    durationMin: number;
    usdPerKm: number;
    usdPerMin: number;
    priceDistanceUSD: number;
    priceDurationUSD: number;
    priceTotalUSD: number;
    tollsPrice: number;
    surgePrice: number;
  } | null = null;
  @state() private showAttributionModal: boolean = false;

  private geocode = new GeocodeNominatim();
  private route = new RouteOsrm();
  private map: MapLeaflet | null = null;

  static override get styles() {
    return [
      css([leafletCss] as any),
      sharedStyles,
      css`
        sl-dialog::part(panel) {
          width: 90vw;
          max-width: 1400px;
          height: 85vh;
          display: flex;
          flex-direction: column;
        }

        sl-dialog::part(header) {
          padding: 1px;
        }

        sl-dialog::part(body) {
          padding: 0 !important;
          margin: 0 !important;
          position: relative;
          overflow: hidden;
          height: 100% !important;
          max-height: none !important;
          display: flex;
          flex-direction: column;
        }

        sl-dialog::part(footer) {
          display: none;
          padding: 0;
          margin: 0;
        }

        .rideshare-container {
          position: relative;
          width: 100%;
          height: 100%;
          flex: 1;
          display: flex;
          margin: 0;
          padding: 0;
        }

        #map {
          position: absolute;
          top: 0;
          right: 0;
          bottom: 0;
          left: 0;
          width: 100%;
          height: 100%;
          z-index: 1;
          margin: 0;
          padding: 0;
        }

        /* Ensure Leaflet container has proper sizing */
        #map .leaflet-container {
          width: 100%;
          height: 100%;
        }

        #ctrl {
          padding: 20px;
          z-index: 1000;
          position: absolute;
          top: 20px;
          right: 20px;
          bottom: 20px;
          left: 60%;
          background-color: rgba(255, 255, 255, 0.95);
          border: 1px solid #ccc;
          border-radius: 8px;
          overflow-y: auto;
          box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
        }

        /* Native select styling */
        .native-select {
          width: 100%;
          padding: 8px 12px;
          font-size: 14px;
          line-height: 1.5;
          color: var(--gray-9);
          background-color: #fff;
          border: 1px solid #ccc;
          border-radius: 4px;
          cursor: pointer;
          transition:
            border-color 0.15s ease-in-out,
            box-shadow 0.15s ease-in-out;
        }

        .native-select:hover {
          border-color: #888;
        }

        .native-select:focus {
          outline: none;
          border-color: var(--sl-color-primary-600);
          box-shadow: 0 0 0 3px rgba(var(--sl-color-primary-600-rgb), 0.1);
        }

        .native-select:disabled {
          background-color: #f5f5f5;
          cursor: not-allowed;
          opacity: 0.6;
        }

        .attribution-button {
          position: absolute;
          bottom: 10px;
          left: 10px;
          background: rgba(255, 255, 255, 0.9);
          border: 1px solid #ddd;
          border-radius: 4px;
          padding: 8px 12px;
          cursor: pointer;
          font-size: 20px;
          color: #4f4f5e;
          transition: all 0.2s;
          z-index: 1001;
        }

        .attribution-button:hover {
          background: rgba(255, 255, 255, 1);
          color: var(--gray-9);
          box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
        }

        .attribution-popup {
          position: absolute;
          bottom: 50px;
          left: 10px;
          padding: 15px;
          background-color: rgba(255, 255, 255, 0.95);
          border: 1px solid #ccc;
          border-radius: 8px;
          font-size: 12px;
          box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
          z-index: 1002;
          max-width: 250px;
        }

        .attribution-popup p {
          margin: 0 0 8px 0;
          font-weight: 500;
        }

        .attribution-popup ul {
          margin: 0;
          padding-left: 20px;
          list-style: disc;
        }

        .attribution-popup li {
          margin: 4px 0;
        }

        .attribution-popup a {
          color: var(--sl-color-primary-600);
          text-decoration: none;
        }

        .attribution-popup a:hover {
          text-decoration: underline;
        }

        .form-section {
          margin-bottom: 20px;
        }

        .form-section label {
          display: block;
          font-weight: 600;
          margin-bottom: 8px;
          color: var(--gray-9);
        }

        .route-details {
          background: #f8f9fa;
          padding: 16px;
          border-radius: 8px;
          border: 1px solid #e0e0e0;
        }

        .route-details h3 {
          margin-top: 0;
          margin-bottom: 12px;
          color: var(--gray-9);
        }

        .detail-item {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 0;
          border-bottom: 1px solid #e0e0e0;
        }

        .detail-item:last-child {
          border-bottom: none;
        }

        .detail-label {
          font-weight: 500;
          color: #3d3d4d;
        }

        .detail-value {
          font-weight: 600;
          color: var(--gray-9);
        }

        .detail-value.price {
          color: var(--sl-color-success-600);
          font-size: 18px;
        }

        .form-section h3 {
          margin: 0 0 12px 0;
          color: var(--gray-9);
          font-size: 16px;
          font-weight: 600;
        }

        .status-message {
          padding: 12px;
          background-color: #f1f6fb;
          border-radius: 4px;
          margin-bottom: 16px;
          color: var(--sl-color-primary-600);
          text-align: center;
        }

        .error-message {
          padding: 12px;
          background-color: #ffebee;
          border-radius: 4px;
          margin-bottom: 12px;
          color: #c62828;
          font-size: 14px;
        }

        .booking-section {
          padding-top: 20px;
          border-top: 1px solid #ddd;
          margin-top: 20px;
        }

        .booking-section label {
          margin-top: 16px;
        }

        .booking-section label:first-of-type {
          margin-top: 0;
        }

        pre {
          background-color: #f5f5f5;
          padding: 12px;
          border-radius: 4px;
          font-size: 12px;
          overflow-x: auto;
          white-space: pre-wrap;
          word-wrap: break-word;
          max-height: 300px;
          overflow-y: auto;
          margin: 0;
        }

        @media (max-width: 768px) {
          #ctrl {
            left: 0;
            right: 0;
            top: auto;
            bottom: 0;
            height: 50%;
            border-radius: 8px 8px 0 0;
          }

          #attrib {
            display: none;
          }
        }
      `,
    ];
  }

  private async _handleDialogOpen() {
    try {
      // Wait for the dialog animation to be complete and ensure map container has dimensions
      await new Promise(resolve => setTimeout(resolve, 500));

      const mapElement = this.shadowRoot?.querySelector("#map") as HTMLElement;
      if (mapElement) {
        if (!this.map) {
          this.map = new MapLeaflet(mapElement);
          // Give Leaflet extra time to initialize
          await new Promise(resolve => setTimeout(resolve, 100));
        }

        // Force Leaflet to recalculate the map size after dialog is shown
        this.map.invalidateSize();
        this.renderMap();

        // Additional invalidateSize calls to ensure all tiles load properly
        setTimeout(() => {
          if (this.map) {
            this.map.invalidateSize();
          }
        }, 100);

        setTimeout(() => {
          if (this.map) {
            this.map.invalidateSize();
          }
        }, 500);
      }

      // Fetch lanes
      await this.loadLanes();
    } catch (err) {
      console.error("Failed to handle dialog open:", err);
    }
  }

  private async loadLanes() {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_all_lane",
        payload: null,
      });

      this.lanes = result as LaneResponse[];
      //   console.log("Lanes loaded:", this.lanes.length);
    } catch (error) {
      console.error("Error loading lanes:", error);
      this.lanes = [];
    }
  }

  private _handleDialogClose() {
    // Keep the map instance so it can be reused, just close the dialog
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  private _handleRequestClose(e: CustomEvent) {
    const source = e.detail?.source;
    if (source === "overlay" || source === "close-button") {
      this._handleDialogClose();
    } else {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  private renderMap() {
    if (!this.map) return;

    const opts: {
      from?: { lat: number; lon: number };
      to?: { lat: number; lon: number };
      path?: GeoJsonObject;
    } = {};

    if (this.geocodeFrom) {
      opts.from = { lat: this.geocodeFrom.lat, lon: this.geocodeFrom.lon };
    }

    if (this.geocodeTo) {
      opts.to = { lat: this.geocodeTo.lat, lon: this.geocodeTo.lon };
    }

    if (this.routeInfo) {
      opts.path = this.routeInfo.geojson;
    }

    this.map.render(opts);
  }

  private async findRoute(e: Event) {
    e.preventDefault();

    if (!this.fromSearchValue.trim()) {
      this.statusMessage = "Please enter a starting address";
      return;
    }

    if (!this.toSearchValue.trim()) {
      this.statusMessage = "Please enter a destination address";
      return;
    }

    // Check if a rideshare network is selected
    if (!this.selectedLaneId) {
      this.statusMessage = "Please select a rideshare network first";
      return;
    }

    // Get the selected region
    const region = this.getSelectedRegion();
    if (!region) {
      this.statusMessage =
        "The selected rideshare network is not configured for region restrictions";
      return;
    }

    this.isProcessing = true;
    this.routeInfo = null;
    this.geocodeFrom = null;
    this.geocodeTo = null;

    try {
      // Step 1: Geocode FROM address
      this.statusMessage = "Finding starting location...";

      const fromResult = await this.geocode.geocode(this.fromSearchValue);
      this.geocodeFrom = fromResult;
      this.renderMap();

      // Validate FROM address is within region
      const fromDistance = this.calculateDistance(
        region.center.lat,
        region.center.lon,
        fromResult.lat,
        fromResult.lon
      );

      if (fromDistance > region.radiusKm) {
        this.statusMessage = `❌ Starting address is ${Math.round(fromDistance)}km from ${region.name}, but must be within ${region.radiusKm}km`;
        this.geocodeFrom = null;
        this.renderMap();
        return;
      }

      // Step 2: Geocode TO address
      this.statusMessage = "Finding destination...";

      const toResult = await this.geocode.geocode(this.toSearchValue);
      this.geocodeTo = toResult;
      this.renderMap();

      // Validate TO address is within region
      const toDistance = this.calculateDistance(
        region.center.lat,
        region.center.lon,
        toResult.lat,
        toResult.lon
      );

      if (toDistance > region.radiusKm) {
        this.statusMessage = `❌ Destination is ${Math.round(toDistance)}km from ${region.name}, but must be within ${region.radiusKm}km`;
        this.geocodeTo = null;
        this.renderMap();
        return;
      }

      // Step 3: Calculate route
      //   console.log("Calculating route...");
      this.statusMessage = "Calculating route...";

      const routeResult = await this.route.route(
        fromResult.lat,
        fromResult.lon,
        toResult.lat,
        toResult.lon
      );
      this.routeInfo = routeResult;
      //   console.log("Route found:", routeResult);

      // Calculate pricing
      // round to 2 decimal places
      const km = Math.round((routeResult.distanceMeters / 1000.0) * 100) / 100;
      const min = Math.round(routeResult.durationSecs / 60.0);
      const usdPerKm = USD_PER_KM;
      const usdPerMin = USD_PER_MIN;
      const priceDistanceUSD = Math.round(km * usdPerKm * 100) / 100;
      const priceDurationUSD = Math.round(min * usdPerMin * 100) / 100;
      // round to 2 decimal places
      const priceTotalUSD =
        Math.round((priceDistanceUSD + priceDurationUSD) * 100) / 100 + SERVICE_FEES;

      const pricing = {
        distanceKm: km,
        durationMin: min,
        usdPerKm,
        usdPerMin,
        priceDistanceUSD,
        priceDurationUSD,
        priceTotalUSD,
        tollsPrice: 0,
        surgePrice: 1,
      };

      console.log("Pricing calculated:", pricing);
      this.calculatedPricing = pricing;
      this.statusMessage = "Route found!";
      this.renderMap();

      // Scroll to show route details and booking button
      setTimeout(() => {
        const ctrlElement = this.shadowRoot?.querySelector("#ctrl");
        if (ctrlElement) {
          ctrlElement.scrollTo({
            top: ctrlElement.scrollHeight,
            behavior: "smooth",
          });
        }
      }, 100);
    } catch (err: any) {
      console.error(" Error:", err);
      this.statusMessage = `Error: ${err.message || err.toString()}`;
    } finally {
      this.isProcessing = false;
    }
  }

  private getSelectedLane(): LaneResponse | null {
    if (!this.selectedLaneId) return null;
    return this.lanes.find(sn => sn.definition.definition_hash === this.selectedLaneId) || null;
  }

  /**
   * Map lane names to region keys
   */
  private getNetworkRegionKey(networkName?: string): string | null {
    if (!networkName) return null;
    const name = networkName.toLowerCase();

    if (name.includes("barcelona") || name.includes("manejuntosr")) return "barcelona";
    if (name.includes("berlin")) return "berlin";
    if (name.includes("amsterdam")) return "amsterdam";

    return null;
  }

  /**
   * Calculate distance between two coordinates using Haversine formula
   * @returns distance in kilometers
   */
  private calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Earth's radius in km
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  /**
   * Get the currently selected network region
   */
  private getSelectedRegion(): NetworkRegion | null {
    const selectedSN = this.getSelectedLane();
    if (!selectedSN) return null;

    const regionKey = this.getNetworkRegionKey(selectedSN.basic_properties.name);
    if (!regionKey) return null;

    return NETWORK_REGIONS[regionKey] || null;
  }

  private clearForm() {
    // Reset all form state
    this.fromSearchValue = "";
    this.toSearchValue = "";
    this.geocodeFrom = null;
    this.geocodeTo = null;
    this.routeInfo = null;
    this.calculatedPricing = null;
    this.statusMessage = "";
    this.selectedDriver = null;
    this.bookingError = null;

    // Clear the map
    if (this.map) {
      this.map.render({});
      // Re-center on selected region if one is selected
      const region = this.getSelectedRegion();
      if (region) {
        this.map.setView(region.center, region.zoom);
        this.map.setRegionCircle(region.center, region.radiusKm);
        setTimeout(() => {
          if (this.map) {
            this.map.panLeft();
          }
        }, 100);
      }
    }
  }

  private async bookRide(e: Event) {
    e.preventDefault();

    // Validation
    if (!this.selectedLaneId) {
      this.bookingError = "Please select a rideshare network";
      return;
    }

    if (!this.selectedDriver) {
      this.bookingError = "Please select a driver";
      return;
    }

    if (!this.calculatedPricing) {
      this.bookingError = "Please calculate a route first";
      return;
    }

    // Get the proof of service agreement from the selected lane
    const selectedSN = this.getSelectedLane();
    if (!selectedSN) {
      this.bookingError = "Selected rideshare network not found";
      return;
    }

    const proofOfServiceAgreementId = selectedSN.definition.rave_agreements.proof_of_service;
    if (!proofOfServiceAgreementId) {
      this.bookingError = "Rideshare network does not have a proof of service agreement";
      return;
    }

    this.isBooking = true;
    this.bookingError = null;

    try {
      // console.log("Booking ride...");
      // console.log("Using proof of service agreement:", proofOfServiceAgreementId);
      // console.log("selectedSN", selectedSN);
      // get the keys of the service_units map
      const serviceUnits = Object.keys(selectedSN.definition.service_units);
      let hours_units_index = serviceUnits[0]?.toString() || "1";
      let distance_units_index = serviceUnits[1]?.toString() || "2";
      // let tolls_units_index = serviceUnits[2]?.toString() || "3";
      // let surge_units_index = serviceUnits[3]?.toString() || "4";

      // Build amount object with the total price
      const amountObject: Record<string, string> = {
        "0": this.calculatedPricing.priceTotalUSD.toString(),
        [hours_units_index]: this.calculatedPricing.durationMin.toString(),
        [distance_units_index]: this.calculatedPricing.distanceKm.toString(),
        // [tolls_units_index]:  this.calculatedPricing.tollsPrice.toString(),
        // [surge_units_index]:  this.calculatedPricing.surgePrice.toString(),
      };

      // Prepare spender_payload with receiver
      const spenderPayload = {
        from_address: this.fromSearchValue,
        to_address: this.toSearchValue,
        return_address: connectionService.myPubKeyB64 ?? "",
        receiver: this.selectedDriver,
        // distance_km: this.calculatedPricing.distanceKm,
        // duration_min: this.calculatedPricing.durationMin,
      };

      await transactionService.createParkedSpend(
        proofOfServiceAgreementId,
        this.selectedDriver,
        "spender",
        amountObject,
        spenderPayload
      );

      //   console.log("Ride booked successfully");

      this.statusMessage = "Ride booked successfully!";

      // Refresh transactions
      const unytStore = connectionService.unytStore;
      if (unytStore) {
        await unytStore.transactions.refresh();
      }

      // Dispatch event to notify parent that history should be updated
      this.dispatchEvent(
        new CustomEvent("parked-spend-created", {
          bubbles: true,
          composed: true,
          detail: { success: true },
        })
      );

      // Close dialog after a short delay
      setTimeout(() => {
        this._handleDialogClose();
      }, 2000);
    } catch (err: any) {
      const errorMsg = extractErrorMessage(err);
      if (typeof errorMsg === "string") {
        this.bookingError = errorMsg;
      } else if (Array.isArray(errorMsg)) {
        this.bookingError = errorMsg[0] || errorMsg[1] || "Failed to book ride";
      } else {
        this.bookingError = "Failed to book ride";
      }
    } finally {
      this.isBooking = false;
    }
  }

  override render() {
    return html`
      <sl-dialog
        label="Rideshare Map & Route Planning"
        ?open=${this.isOpen}
        @sl-after-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
        @sl-request-close=${this._handleRequestClose}
      >
        <div class="rideshare-container">
          <div id="map"></div>

          <div id="ctrl">
            <form @submit=${this.findRoute}>
              <div class="form-section booking-section">
                <label for="lane">Rideshare Network:</label>
                <select
                  id="lane"
                  class="native-select"
                  @change=${(e: Event) => {
                    const target = e.target as HTMLSelectElement;
                    this.selectedLaneId = target.value;
                    this.bookingError = null;

                    // Zoom map to selected region and show allowed boundary
                    const region = this.getSelectedRegion();
                    if (region && this.map) {
                      // Set view and circle first
                      this.map.setView(region.center, region.zoom);
                      this.map.setRegionCircle(region.center, region.radiusKm);

                      // Pan slightly left so circle isn't covered by control panel
                      // Wait a bit for the map to settle
                      setTimeout(() => {
                        if (this.map) {
                          this.map.panLeft();
                        }
                      }, 100);
                    } else if (this.map) {
                      this.map.clearRegionCircle();
                    }
                  }}
                  ?disabled=${this.isBooking}
                >
                  <option value="">
                    ${this.lanes.length === 0
                      ? "No rideshare networks available"
                      : "Select a rideshare network"}
                  </option>
                  ${this.lanes.map(
                    sn => html`
                      <option
                        value=${sn.definition.definition_hash}
                        ?selected=${this.selectedLaneId === sn.definition.definition_hash}
                      >
                        ${sn.basic_properties.name}
                      </option>
                    `
                  )}
                </select>
              </div>

              <div class="form-section booking-section">
                <label for="driver">Driver:</label>
                <select-contact
                  id="driver"
                  .selectedPubkey=${this.selectedDriver || ""}
                  .hideMyContact=${true}
                  @contact-selected=${(e: CustomEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this.selectedDriver = e.detail.pubkey;
                    this.bookingError = null;
                    // console.log("Driver selected:", this.selectedDriver);
                  }}
                  @click=${(e: Event) => e.stopPropagation()}
                  @mousedown=${(e: Event) => e.stopPropagation()}
                ></select-contact>
              </div>

              <div class="form-section">
                <label for="from_search">Starting Address:</label>
                <sl-input
                  id="from_search"
                  placeholder="Enter starting address"
                  .value=${this.fromSearchValue}
                  @sl-input=${(e: CustomEvent) => {
                    this.fromSearchValue = (e.target as any).value;
                  }}
                  ?disabled=${this.isProcessing}
                ></sl-input>
              </div>

              <div class="form-section">
                <label for="to_search">Destination Address:</label>
                <sl-input
                  id="to_search"
                  placeholder="Enter destination address"
                  .value=${this.toSearchValue}
                  @sl-input=${(e: CustomEvent) => {
                    this.toSearchValue = (e.target as any).value;
                  }}
                  ?disabled=${this.isProcessing}
                ></sl-input>
              </div>

              <div class="form-section">
                <div style="display: flex; gap: 8px;">
                  <sl-button
                    type="submit"
                    variant="primary"
                    ?disabled=${this.isProcessing || !this.selectedLaneId || !this.selectedDriver}
                    ?loading=${this.isProcessing}
                    style="flex: 1;"
                  >
                    ${this.isProcessing ? "Processing..." : "Find Route"}
                  </sl-button>
                  ${this.fromSearchValue ||
                  this.toSearchValue ||
                  this.calculatedPricing ||
                  this.statusMessage
                    ? html`
                        <sl-button
                          type="button"
                          variant="default"
                          @click=${this.clearForm}
                          ?disabled=${this.isProcessing || this.isBooking}
                          title="Clear form and start over"
                        >
                          Clear
                        </sl-button>
                      `
                    : ""}
                </div>
              </div>

              ${this.statusMessage
                ? html`
                    <div class="status-message">
                      <strong>${this.statusMessage}</strong>
                    </div>
                  `
                : ""}
              ${this.calculatedPricing
                ? html`
                    <div class="form-section route-details">
                      <h3>Route Details</h3>
                      <div class="detail-item">
                        <span class="detail-label">Distance:</span>
                        <span class="detail-value">${this.calculatedPricing.distanceKm} km</span>
                      </div>
                      <div class="detail-item">
                        <span class="detail-label">Duration:</span>
                        <span class="detail-value">${this.calculatedPricing.durationMin} min</span>
                      </div>
                      <div class="detail-item">
                        <span class="detail-label">Tolls price:</span>
                        <span class="detail-value">${this.calculatedPricing.tollsPrice} RE</span>
                      </div>
                      <div class="detail-item">
                        <span class="detail-label">Service fees:</span>
                        <span class="detail-value">${SERVICE_FEES} RE</span>
                      </div>
                      <div class="detail-item">
                        <span class="detail-label">Total Price:</span>
                        <span class="detail-value price"
                          >${this.calculatedPricing.priceTotalUSD} RE</span
                        >
                      </div>
                    </div>

                    <div class="form-section">
                      ${this.bookingError
                        ? html`<div class="error-message">${this.bookingError}</div>`
                        : ""}

                      <sl-button
                        variant="success"
                        @click=${this.bookRide}
                        ?disabled=${this.isBooking}
                        ?loading=${this.isBooking}
                        style="width: 100%; margin-top: 12px;"
                      >
                        ${this.isBooking ? "Booking..." : "Book My Ride"}
                      </sl-button>
                    </div>
                  `
                : ""}
            </form>
          </div>

          <button
            class="attribution-button"
            @click=${() => (this.showAttributionModal = !this.showAttributionModal)}
            title="View attributions"
          >
            ☰
          </button>

          ${this.showAttributionModal
            ? html`
                <div class="attribution-popup">
                  <p>Many thanks to the projects used here:</p>
                  <ul>
                    <li>
                      <a href="https://nominatim.org/" target="_blank" rel="noopener noreferrer"
                        >Nominatim</a
                      >
                    </li>
                    <li>
                      <a href="https://project-osrm.org/" target="_blank" rel="noopener noreferrer"
                        >OSRM</a
                      >
                    </li>
                    <li>
                      <a href="https://leafletjs.com/" target="_blank" rel="noopener noreferrer"
                        >Leaflet</a
                      >
                    </li>
                    <li>
                      <a
                        href="https://www.openstreetmap.org"
                        target="_blank"
                        rel="noopener noreferrer"
                        >OpenStreetMap</a
                      >
                    </li>
                  </ul>
                </div>
              `
            : ""}
        </div>
      </sl-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "rideshare-modal": RideshareModal;
  }
}
