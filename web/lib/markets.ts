/** Options for the optional market settings on the new-run form. */

/** Countries Adzuna covers, by its two-letter code. */
export const ADZUNA_COUNTRIES: readonly { code: string; name: string }[] = [
  { code: "in", name: "India" },
  { code: "us", name: "United States" },
  { code: "gb", name: "United Kingdom" },
  { code: "au", name: "Australia" },
  { code: "ca", name: "Canada" },
  { code: "de", name: "Germany" },
  { code: "fr", name: "France" },
  { code: "nl", name: "Netherlands" },
  { code: "sg", name: "Singapore" },
  { code: "nz", name: "New Zealand" },
  { code: "za", name: "South Africa" },
  { code: "br", name: "Brazil" },
  { code: "it", name: "Italy" },
  { code: "es", name: "Spain" },
  { code: "pl", name: "Poland" },
  { code: "mx", name: "Mexico" },
  { code: "at", name: "Austria" },
  { code: "be", name: "Belgium" },
  { code: "ch", name: "Switzerland" },
];

export const CURRENCIES: readonly string[] = [
  "INR", "USD", "GBP", "EUR", "AUD", "CAD", "SGD", "NZD", "ZAR", "BRL", "PLN", "MXN", "CHF",
];

/** Select value meaning "let the agent decide". Radix Select can't use an empty string. */
export const AUTO = "auto";

/** Example requests: clear, ambiguous (pauses to ask), clear, and a scarce niche role. */
export const EXAMPLE_REQUESTS: readonly string[] = [
  "Data Analyst, Bangalore",
  "Engineer, Texas",
  "Product Manager, London",
  "Underwater Welder, Kochi",
];
