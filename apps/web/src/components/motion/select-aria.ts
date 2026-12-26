/**
 * How the Select trigger says a choice is required.
 *
 * The trigger is a `<button>` that opens a listbox, and `aria-required` is
 * not an attribute a button may carry (it belongs to the form-field roles:
 * combobox, listbox, textbox and the like), so a screen reader is free to
 * ignore it there and an audit reports it. Turning the trigger into a
 * combobox would fix the attribute and break something larger: a combobox
 * takes no name from its content, so every Select that is named by the value
 * it shows would become an unnamed field.
 *
 * So the trigger keeps its role, and a required one is described as
 * "Required": the word lives in a hidden element the trigger points at with
 * `aria-describedby`, next to whatever the caller already described it by (a
 * hint, an error). A caller keeps passing `aria-required`; the trigger takes
 * it off the button and says it this way.
 */

/** What React accepts for a boolean ARIA attribute. */
export type AriaBoolean = boolean | "true" | "false" | undefined;

export const isAriaTrue = (value: AriaBoolean): boolean => value === true || value === "true";

/** The word a required trigger is described by. */
export const REQUIRED_DESCRIPTION = "Required";

/** The hidden element that holds it, for the trigger with this id. */
export const requiredDescriptionId = (triggerId: string): string => `${triggerId}-required`;

/**
 * The trigger's `aria-describedby`: the caller's ids, then the required note.
 * Undefined when there is nothing to point at, so no empty attribute is set.
 */
export function triggerDescribedBy(
  triggerId: string,
  describedBy: string | undefined,
  required: boolean,
): string | undefined {
  const ids = [...(describedBy?.split(/\s+/) ?? []), required ? requiredDescriptionId(triggerId) : ""].filter(Boolean);
  return ids.length > 0 ? ids.join(" ") : undefined;
}
