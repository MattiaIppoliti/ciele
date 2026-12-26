/** Tab accepts visible text, never guesses a value or overwrites a selection. */
export function textCompletion({
  value, suggestions, start, end, maxLength = -1,
}: {
  value: string;
  suggestions: readonly string[];
  start: number | null;
  end: number | null;
  maxLength?: number;
}): string | null {
  if (start !== value.length || end !== start) return null;
  return suggestions.find((suggestion) =>
    suggestion.length > value.length &&
    (maxLength < 0 || suggestion.length <= maxLength) &&
    suggestion.toLocaleLowerCase().startsWith(value.toLocaleLowerCase()),
  ) ?? null;
}

/** What a field may complete from, in order of precedence: an explicit
 * suggestion, then its datalist, then its placeholder. The placeholder counts
 * only once the person has typed something, so Tab in an empty field moves on
 * and never turns a hint into a value. */
export function completionCandidates({
  value, explicit, options, placeholder,
}: {
  value: string;
  explicit?: string;
  options: readonly string[];
  placeholder: string;
}): readonly string[] {
  if (explicit) return [explicit];
  if (options.length) return options;
  return value && placeholder ? [placeholder] : [];
}
