# Deletes move a snapshot to the Trash

## Status

Accepted, 2026-12-26.

## Context

A deleted Assistant, Flow, Help Desk or knowledge item could not come back. The usual answer is a
`deleted_at` column that every reader filters on. Here the readers are the console, the published
Widget, a second implementation of the Widget routes in Rust, Flow events, retention sweeps, some
150 row policies and `/api/v1`. One that forgets the filter shows, or answers from, something a
person deleted.

## Decision

A delete copies the rows into one `trash_items` row and then deletes them. A restore inserts them
again with the same ids.

1. **No reader changes.** The rows are gone, so cascades, unique keys and policies behave as after
   any delete.
2. **The list of tables is explicit** (`private.trash_manifest`), and a test compares it with the
   foreign keys of the schema, so a new child table has to be kept or named as left out.
3. **A restore leaves out what lost its target** instead of failing, and refuses only when the
   parent of the thing itself is gone.
4. **Conversations are not kept.** Visitor data goes when the person who deletes says so, and a
   legal hold refuses the delete.
5. **Service role only.** The snapshot can hold a sealed credential, so the rows never leave the
   database. The operation layer asks for the Capability and decides who sees an item.
6. **No fallback.** Without the migration a delete refuses, because a hard delete under a message
   that promises 30 days is worse than none.

## Consequences

A column added later is filled with its default on restore. An id is taken again after a restore, so
a published Widget goes live with it, which is why the console asks first. Teammates already had a
soft delete that their Conversations depend on. They keep it, and only their Trash item is new.
