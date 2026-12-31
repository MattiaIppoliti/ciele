/**
 * What the seed and the ledger of the public demo share: how far back Acme's
 * history goes and who its customers are.
 */

/** Two years, because Insights compares its longest range, a year, with the year before. */
export const HISTORY_DAYS = 730;
/** When the AI Teammates arrived, in days ago. */
export const TEAMMATES_DAYS = 200;

/** The same numbers on every server process, so a page opened on another one shows the same rows. */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** [name, company, plan, city, browser language] of customers who wrote before this week. */
export const CUSTOMERS = [
  ["Emma Clarke", "Harrow Books", "Business, 18 seats", "London", "en-GB"],
  ["Lena Vogt", "Vogt Elektro", "Business, 32 seats", "Berlin", "de-DE"],
  ["Tiago Moura", "Moura Vinhos", "Starter, 6 seats", "Lisbon", "pt-PT"],
  ["Ingrid Solberg", "Fjordgear", "Business, 25 seats", "Oslo", "nb-NO"],
  ["Paolo Ferri", "Ferri Ricambi", "Business, 14 seats", "Turin", "it-IT"],
  ["Sofie Claes", "Claes Tuincentrum", "Starter, 9 seats", "Ghent", "nl-BE"],
  ["Petr Novotny", "Novotny Sklo", "Starter, 4 seats", "Prague", "cs-CZ"],
  ["Camille Roux", "Atelier Roux", "Starter, 8 seats", "Lyon", "fr-FR"],
  ["Hannah Doyle", "Doyle Outdoor", "Business, 21 seats", "Dublin", "en-IE"],
  ["Javier Molina", "Molina Deportes", "Business, 16 seats", "Madrid", "es-ES"],
  ["Anouk de Wit", "De Wit Fietsen", "Business, 28 seats", "Rotterdam", "nl-NL"],
  ["Felix Brandl", "Brandl Kaffee", "Starter, 10 seats", "Vienna", "de-AT"],
  ["Grace Okafor", "Okafor Textiles", "Business, 36 seats", "Leeds", "en-GB"],
  ["Mateusz Zielinski", "Zielinski Meble", "Business, 19 seats", "Krakow", "pl-PL"],
  ["Freja Holm", "Holm Keramik", "Starter, 5 seats", "Aarhus", "da-DK"],
  ["Daniel Price", "Price and Sons", "Business, 44 seats", "Bristol", "en-GB"],
] as const;
