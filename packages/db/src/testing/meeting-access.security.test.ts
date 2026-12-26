import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Who may read and change a Meeting and its transcript, asked as
 * `authenticated` against the shipping migration: the Project's own rules.
 */

let pg: PGlite;
const org = randomUUID();
const otherOrg = randomUUID();
let editor: string;
let viewer: string;
/** Editor in the Organization, not on the private Project. */
let outsider: string;
let stranger: string;

async function seedUser(name: string, organizationId: string, role: string): Promise<string> {
  const id = randomUUID();
  await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${name}@meetings-test.edu`]);
  await pg.query(
    `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)
     on conflict (organization_id, user_id) do update set role = excluded.role`,
    [organizationId, id, role]
  );
  return id;
}

const ids = async (user: string, table: string) =>
  ((await queryAs(pg, user, `select id from public.${table} order by id`)).rows as { id: string }[]).map((row) => row.id);

const addMeeting = (user: string, id: string, project: string, organizationId = org, author = user) =>
  queryAs(
    pg,
    user,
    `insert into public.project_meetings (id, organization_id, project_id, title, met_on, created_by)
     values ($1, $2, $3, 'New', '2026-12-01', $4)`,
    [id, organizationId, project, author]
  );

const addTranscript = (user: string, id: string, meeting: string, project: string) =>
  queryAs(
    pg,
    user,
    `insert into public.meeting_transcripts (id, organization_id, project_id, meeting_id, body) values ($1, $2, $3, $4, 'words')`,
    [id, org, project, meeting]
  );

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Meetings U'), ($2, 'Elsewhere')`, [org, otherOrg]);
  editor = await seedUser("editor", org, "editor");
  viewer = await seedUser("viewer", org, "viewer");
  outsider = await seedUser("outsider", org, "editor");
  stranger = await seedUser("stranger", otherOrg, "owner");
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
    grant execute on all functions in schema public to authenticated;
  `);
  await pg.query(
    `insert into public.projects (id, organization_id, name, key, visibility, created_by)
     values ('pr-open', $1, 'Open', 'OPN', 'organization', $2), ('pr-secret', $1, 'Secret', 'SEC', 'private', $2)`,
    [org, editor]
  );
  await pg.query(
    `insert into public.project_members (id, organization_id, project_id, user_id) values ('pm-1', $1, 'pr-secret', $2)`,
    [org, editor]
  );
  await pg.query(
    `insert into public.project_meetings (id, organization_id, project_id, title, met_on)
     values ('m-open', $1, 'pr-open', 'Open', '2026-12-01'), ('m-secret', $1, 'pr-secret', 'Secret', '2026-12-01')`,
    [org]
  );
  await pg.query(
    `insert into public.meeting_transcripts (id, organization_id, project_id, meeting_id, body)
     values ('t-open', $1, 'pr-open', 'm-open', 'words'), ('t-secret', $1, 'pr-secret', 'm-secret', 'secret words')`,
    [org]
  );
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("Meetings follow their Project", () => {
  it("shows a Meeting and its transcript to whoever can read the Project", async () => {
    expect(await ids(editor, "project_meetings")).toEqual(["m-open", "m-secret"]);
    expect(await ids(editor, "meeting_transcripts")).toEqual(["t-open", "t-secret"]);
    for (const user of [viewer, outsider]) {
      expect(await ids(user, "project_meetings")).toEqual(["m-open"]);
      expect(await ids(user, "meeting_transcripts")).toEqual(["t-open"]);
    }
    expect(await ids(stranger, "project_meetings")).toEqual([]);
    expect(await ids(stranger, "meeting_transcripts")).toEqual([]);
  });

  it("lets only the Project's writers add, change and delete", async () => {
    await addMeeting(editor, "m-new", "pr-secret");
    await addTranscript(editor, "t-new", "m-new", "pr-secret");
    await expect(addMeeting(viewer, "m-x", "pr-open")).rejects.toThrow(/row-level security/);
    await expect(addMeeting(outsider, "m-x", "pr-secret")).rejects.toThrow(/row-level security/);
    await expect(addMeeting(stranger, "m-x", "pr-open")).rejects.toThrow(/row-level security/);
    // Nobody signs for somebody else.
    await expect(addMeeting(editor, "m-x", "pr-open", org, outsider)).rejects.toThrow(/row-level security/);

    for (const user of [viewer, stranger]) {
      await queryAs(pg, user, `update public.project_meetings set title = 'taken'`);
      await queryAs(pg, user, `update public.meeting_transcripts set body = 'taken'`);
      await queryAs(pg, user, `delete from public.meeting_transcripts`);
      await queryAs(pg, user, `delete from public.project_meetings`);
    }
    const { rows } = await pg.query(
      `select (select count(*)::int from public.project_meetings where title <> 'taken') as meetings,
              (select count(*)::int from public.meeting_transcripts where body <> 'taken') as transcripts`
    );
    expect(rows).toEqual([{ meetings: 3, transcripts: 3 }]);
  });

  it("refuses another Organization's Project, and a transcript under the wrong Project", async () => {
    await expect(addMeeting(stranger, "m-x", "pr-open", otherOrg)).rejects.toThrow();
    // A readable Project must not become the door to a private Meeting's words.
    await pg.query(`delete from public.meeting_transcripts where id = 't-secret'`);
    await expect(addTranscript(outsider, "t-x", "m-secret", "pr-open")).rejects.toThrow(/foreign key/);
  });

  it("keeps the transcript sweep for the service role", async () => {
    const { rows } = await pg.query(
      `select has_function_privilege('service_role', 'public.delete_expired_work_activity(uuid, timestamptz, integer)', 'execute') as service`
    );
    expect(rows).toEqual([{ service: true }]);
  });
});
