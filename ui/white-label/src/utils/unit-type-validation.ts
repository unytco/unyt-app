import {
  UnytTypeName,
  MonetaryUnitProperties,
  MeasurementUnitProperties,
  RatedUnitProperties,
  NameableUnitProperties,
  StateSummaryFunction,
} from "../types/lane";

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validates precision value (0-6 range)
 */
export function validatePrecision(precision: number): ValidationResult {
  const errors: string[] = [];

  if (precision === undefined || precision === null) {
    errors.push("Precision is required");
  } else if (!Number.isInteger(precision)) {
    errors.push("Precision must be a whole number");
  } else if (precision < 0 || precision > 6) {
    errors.push("Precision must be between 0 and 6");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates MonetaryUnit unit type properties
 */
export function validateMonetaryUnitProperties(
  properties: MonetaryUnitProperties
): ValidationResult {
  const errors: string[] = [];

  // Validate precision
  const precisionValidation = validatePrecision(properties.precision);
  if (!precisionValidation.valid) {
    errors.push(...precisionValidation.errors);
  }

  // Validate is_external
  if (typeof properties.is_external !== "boolean") {
    errors.push("External flag must be a boolean value");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates MeasurementUnit unit type properties
 */
export function validateMeasurementUnitProperties(
  properties: MeasurementUnitProperties
): ValidationResult {
  const errors: string[] = [];

  // Validate precision
  const precisionValidation = validatePrecision(properties.precision);
  if (!precisionValidation.valid) {
    errors.push(...precisionValidation.errors);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates RatedUnit unit type properties
 */
export function validateRatedUnitProperties(properties: RatedUnitProperties): ValidationResult {
  const errors: string[] = [];

  // Validate range if provided
  if (properties.range !== undefined) {
    if (!Array.isArray(properties.range) || properties.range.length !== 2) {
      errors.push("Range must be a tuple of [min, max]");
    } else {
      const [min, max] = properties.range;
      if (typeof min !== "number" || typeof max !== "number") {
        errors.push("Range values must be numbers");
      } else if (min >= max) {
        errors.push("Range minimum must be less than maximum");
      }
    }
  }

  // Validate summary function
  if (!properties.summary_function) {
    errors.push("Summary function is required");
  } else if (!Object.values(StateSummaryFunction).includes(properties.summary_function)) {
    errors.push("Invalid summary function");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates NameableUnit unit type properties
 */
export function validateNameableUnitProperties(
  properties: NameableUnitProperties
): ValidationResult {
  const errors: string[] = [];

  // Validate carry_forward (allow undefined for backward compatibility, treat as true when missing)
  if (properties.carry_forward !== undefined && typeof properties.carry_forward !== "boolean") {
    errors.push("Carry forward must be a boolean value");
  }

  // Validate expiration_duration when present
  if (properties.expiration_duration !== undefined && properties.expiration_duration !== null) {
    const d = properties.expiration_duration;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 0) {
      errors.push("Expiration duration must be a non-negative integer when set");
    }
  }

  // Validate dictionary
  if (!properties.dictionary || typeof properties.dictionary !== "object") {
    errors.push("Dictionary is required and must be an object");
  } else {
    const keys = Object.keys(properties.dictionary);

    if (keys.length === 0) {
      errors.push("Dictionary must have at least one mapping");
    }

    // Validate keys are numeric
    const numericKeys = new Set<number>();
    for (const key of keys) {
      const numKey = parseInt(key);
      if (isNaN(numKey)) {
        errors.push(`Dictionary key "${key}" must be a number`);
      } else {
        numericKeys.add(numKey);
      }
    }

    // Check for duplicate numeric keys
    if (numericKeys.size !== keys.length) {
      errors.push("Dictionary contains duplicate keys");
    }

    // Validate values are { name, badge? }
    for (const [key, value] of Object.entries(properties.dictionary)) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        errors.push(`Dictionary value for key "${key}" must be an object with name`);
        continue;
      }
      const entry = value as { name?: unknown; badge?: unknown };
      if (typeof entry.name !== "string") {
        errors.push(`Dictionary value for key "${key}" must have a string "name"`);
      } else if (entry.name.trim() === "") {
        errors.push(`Dictionary value for key "${key}" name cannot be empty`);
      }
      if (entry.badge !== undefined && entry.badge !== null && typeof entry.badge !== "string") {
        errors.push(`Dictionary value for key "${key}" badge must be a string when set`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates unit type properties based on the type
 */
export function validateUnitTypeProperties(
  typeName: UnytTypeName,
  properties: any
): ValidationResult {
  switch (typeName) {
    case "MonetaryUnit":
      return validateMonetaryUnitProperties(properties as MonetaryUnitProperties);
    case "MeasurementUnit":
      return validateMeasurementUnitProperties(properties as MeasurementUnitProperties);
    case "RatedUnit":
      return validateRatedUnitProperties(properties as RatedUnitProperties);
    case "NameableUnit":
      return validateNameableUnitProperties(properties as NameableUnitProperties);
    default:
      return {
        valid: false,
        errors: [`Unknown unit type: ${typeName}`],
      };
  }
}

/**
 * Validates basic unit fields (symbol, name)
 */
export function validateBasicUnitFields(symbol: string, name: string): ValidationResult {
  const errors: string[] = [];

  if (!symbol || symbol.trim() === "") {
    errors.push("Unit symbol is required");
  } else if (symbol.length > 10) {
    errors.push("Unit symbol must be 10 characters or less");
  }

  if (!name || name.trim() === "") {
    errors.push("Unit name is required");
  } else if (name.length > 100) {
    errors.push("Unit name must be 100 characters or less");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Comprehensive validation for a complete unit definition
 */
export function validateCompleteUnit(
  symbol: string,
  name: string,
  typeName: UnytTypeName,
  properties: any
): ValidationResult {
  const errors: string[] = [];

  // Validate basic fields
  const basicValidation = validateBasicUnitFields(symbol, name);
  if (!basicValidation.valid) {
    errors.push(...basicValidation.errors);
  }

  // Validate type properties
  const propertiesValidation = validateUnitTypeProperties(typeName, properties);
  if (!propertiesValidation.valid) {
    errors.push(...propertiesValidation.errors);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
