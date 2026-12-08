/** Reference unit used for conversion display (e.g. USD, US Dollar). */
export interface ReferenceUnit {
  symbol: string;
  name: string;
}

/** Per-unit conversion data; current_price is serialized from ZFuel as a string in the UI. */
export interface ConversionData {
  current_price: string;
  volume: string;
  net_change: string;
  sources: string[];
  contract: string | null;
}

/** Forex exchange rate for the reference unit; rate is serialized from ZFuel as a string. */
export interface ForexRate {
  symbol: string;
  name: string;
  rate: string;
}

/** Conversion table: reference unit + map from unit index (string) to ConversionData. */
export interface ConversionTable {
  reference_unit: ReferenceUnit;
  data: Record<string, ConversionData>;
  forex_rates: ForexRate[];
  additional_data: number[] | null;
  global_definition: string;
}

/** Latest conversion sheet as returned by get_latest_conversion_sheet. */
export interface ConversionSheetExt {
  hash: string;
  entry: ConversionTable;
  timestamp: number;
}
