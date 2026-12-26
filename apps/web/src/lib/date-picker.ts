import type { Dates } from "@/lib/date-format";

/** Date-only values stay in ISO form; parsing never converts through a local timezone. */
export function validDateDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/** What the picker's trigger says. Its text field reads and writes the same format. */
export function formatPickerDate(value: string, dates: Dates): string {
  return validDateDay(value) ? dates.day(value) : "Pick a date";
}

export interface PickerRange { from: string; to: string }
export interface PickerPreset { label: string; range: PickerRange }
