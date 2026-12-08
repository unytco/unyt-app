import type { Locale } from "./locale-store";
import type { Copy } from "./copy";

export function importCopyFromCSV(csvContent: string): Copy {
  const lines = csvContent.trim().split("\n");

  if (lines.length < 2) {
    throw new Error("CSV must have at least a header row and one data row");
  }

  // Parse header to get locales
  const headerLine = lines[0];
  if (!headerLine) {
    throw new Error("CSV header is missing");
  }
  const headers = parseCSVRow(headerLine);

  if (headers.length < 2 || headers[0] !== "key") {
    throw new Error('CSV must start with "key" column followed by locale columns');
  }

  const locales = headers.slice(1, -1) as Locale[];
  console.log("Parsed locales from CSV header:", locales, "headers", headers);

  // Validate locales
  const validLocales = [
    "en-US",
    "ru-RU",
    "it-IT",
    "fr-FR",
    "de-DE",
    "es-ES",
    "tr-TR",
    "nl-NL",
  ] as const;
  for (const locale of locales) {
    if (!validLocales.includes(locale as any)) {
      throw new Error(
        `Invalid locale: ${locale} of ${locales}. Supported locales: ${validLocales.join(", ")}`
      );
    }
  }

  const copy: Copy = {};

  // Process data rows
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue; // Skip undefined lines

    const row = parseCSVRow(line);

    if (row.length === 0) continue; // Skip empty rows

    const key = row[0];
    if (!key || key.trim() === "") continue; // Skip rows without keys

    copy[key] = {} as Record<Locale, string>;

    // Map locale values
    for (let j = 0; j < locales.length; j++) {
      const locale = locales[j];
      if (!locale) continue; // Skip undefined locales

      const value = row[j + 1] || ""; // Default to empty string if value missing
      copy[key]![locale] = value;
    }
  }

  return copy;
}

function parseCSVRow(row: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  let i = 0;

  while (i < row.length) {
    const char = row[i];
    const nextChar = row[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        // Escaped quote
        current += '"';
        i += 2;
      } else {
        // Toggle quote state
        inQuotes = !inQuotes;
        i++;
      }
    } else if (char === "," && !inQuotes) {
      // End of field
      result.push(current);
      current = "";
      i++;
    } else {
      current += char;
      i++;
    }
  }

  // Add the last field
  result.push(current);
  return result;
}

export function generateCopyExport(copy: Copy): string {
  const sortedKeys = Object.keys(copy).sort();

  let output = "export const copy: Copy = {\n";

  for (let i = 0; i < sortedKeys.length; i++) {
    const key = sortedKeys[i];
    if (!key) continue; // Skip undefined keys

    const translations = copy[key];
    if (!translations) continue; // Skip if translations don't exist

    output += `  "${key}": {\n`;

    const locales = Object.keys(translations) as Locale[];
    for (let j = 0; j < locales.length; j++) {
      const locale = locales[j];
      if (!locale) continue; // Skip undefined locales

      const value = translations[locale];
      const escapedValue = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      output += `    ${locale}: "${escapedValue}",\n`;
    }

    output += "  }";
    if (i < sortedKeys.length - 1) {
      output += ",";
    }
    output += "\n";
  }

  output += "};\n";
  return output;
}

// Utility function to handle file reading
export async function importCopyFromFile(file: File): Promise<Copy> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = event => {
      try {
        const csvContent = event.target?.result as string;
        console.log("CSV Content:", csvContent);
        const copy = importCopyFromCSV(csvContent);
        resolve(copy);
      } catch (error) {
        reject(error);
      }
    };

    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsText(file);
  });
}

export async function importCopyFromFilePath(filePath: string): Promise<Copy> {
  try {
    const response = await fetch(filePath);
    if (!response.ok) {
      throw new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);
    }

    // Check if we got HTML instead of CSV
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      throw new Error(`Received HTML instead of CSV. File might not exist at: ${filePath}`);
    }

    const csvContent = await response.text();

    // Basic check to see if it looks like CSV
    if (csvContent.trim().startsWith("<!doctype") || csvContent.includes("<html>")) {
      throw new Error(`Received HTML content instead of CSV from: ${filePath}`);
    }

    return importCopyFromCSV(csvContent);
  } catch (error) {
    throw new Error(`Failed to load file from ${filePath}: ${error}`);
  }
}
