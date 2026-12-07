create table "public"."labels" (
  "id" integer primary key,
  "project_id" integer not null references "public"."projects" ("id"),
  "name" text not null
);
