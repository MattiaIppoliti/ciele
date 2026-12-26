/**
 * The Trash could not take something. The message is for the person who pressed
 * delete, and nothing was deleted.
 */
export class TrashRefusal extends Error {
  override name = "TrashRefusal";
}

export const TRASH_HELD = "This assistant has a conversation under legal hold. Release the hold first.";
export const TRASH_GONE = "This was already deleted.";
export const TRASH_NOT_READY = "Trash needs the latest database migration.";
