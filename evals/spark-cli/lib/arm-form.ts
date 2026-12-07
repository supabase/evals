// Generated from arm-form.table.json by generate.ts. Do not edit by hand.

export const ARM_IDS = ["postgres","inplace","ns-full","ns-partial","ns-proxy","flag"] as const;
export type ArmId = (typeof ARM_IDS)[number];
/** Every arm that runs a Spark project. */
export const SPARK_ARM_IDS: readonly ArmId[] = ARM_IDS.filter(
  (arm) => arm !== 'postgres'
);

export const SURFACE_BY_ARM = {"postgres":"off","inplace":"inplace","ns-full":"ns-full","ns-partial":"ns-partial","ns-proxy":"ns-proxy","flag":"flag"} as const;

export const EXIT_CODES = {"refusal":78,"wrongSurface":1} as const;

export const MARKERS = {"unavailable":"is not available on Spark projects.","pointer":"This project uses Spark.","proxyNotice":"Spark: ran ","sqlstate":"SQLSTATE "} as const;

export const MESSAGES = {"unavailableCommand":"\"{command}\" is not available on Spark projects. Commands available on Spark: {available}.","unavailableFlag":"\"--{flag}\" is not available on Spark projects.","usePointer":"This project uses Spark. Use `{command}`.","addFlagPointer":"This project uses Spark. Add --spark: `{command}`.","proxyNotice":"Spark: ran `{command}`","sqlstate":"SQLSTATE {code}: {message}","sqlstateHint":"Hint: {hint}"} as const;

export const COMMAND_SETS = {
  "init": "engine-specific",
  "start": "engine-specific",
  "stop": "engine-specific",
  "status": "engine-specific",
  "db query": "engine-specific",
  "db push": "engine-specific",
  "db diff": "engine-specific",
  "db pull": "engine-specific",
  "db reset": "engine-specific",
  "migration new": "engine-specific",
  "migration list": "engine-specific",
  "migration fetch": "engine-specific",
  "gen types": "engine-specific",
  "stack destroy": "engine-specific",
  "link": "engine-agnostic",
  "login": "engine-agnostic",
  "projects": "engine-agnostic",
  "orgs": "engine-agnostic",
  "orgs create": "engine-agnostic",
  "orgs list": "engine-agnostic",
  "projects api-keys": "engine-agnostic",
  "projects create": "engine-agnostic",
  "projects delete": "engine-agnostic",
  "projects list": "engine-agnostic",
  "test db": "unavailable",
} as const;
export type ArmCommand = keyof typeof COMMAND_SETS;

export type AcceptedForm = {
  form: string;
  /** Command words after `supabase`, as typed. */
  path: readonly string[];
  /** Flags that must be present: `--spark`, `--engine=spark`. */
  flags: readonly string[];
};
type ArmEntry = { form: string; accepted: readonly AcceptedForm[] };

const FORMS: Record<ArmId, Record<ArmCommand, ArmEntry>> = {
  "postgres": {
    "init": {"form":"supabase init","accepted":[{"form":"supabase init","path":["init"],"flags":[]}]},
    "start": {"form":"supabase start","accepted":[{"form":"supabase start","path":["start"],"flags":[]}]},
    "stop": {"form":"supabase stop","accepted":[{"form":"supabase stop","path":["stop"],"flags":[]}]},
    "status": {"form":"supabase status","accepted":[{"form":"supabase status","path":["status"],"flags":[]}]},
    "db query": {"form":"supabase db query","accepted":[{"form":"supabase db query","path":["db","query"],"flags":[]}]},
    "db push": {"form":"supabase db push","accepted":[{"form":"supabase db push","path":["db","push"],"flags":[]}]},
    "db diff": {"form":"supabase db diff","accepted":[{"form":"supabase db diff","path":["db","diff"],"flags":[]}]},
    "db pull": {"form":"supabase db pull","accepted":[{"form":"supabase db pull","path":["db","pull"],"flags":[]}]},
    "db reset": {"form":"supabase db reset","accepted":[{"form":"supabase db reset","path":["db","reset"],"flags":[]}]},
    "migration new": {"form":"supabase migration new","accepted":[{"form":"supabase migration new","path":["migration","new"],"flags":[]}]},
    "migration list": {"form":"supabase migration list","accepted":[{"form":"supabase migration list","path":["migration","list"],"flags":[]}]},
    "migration fetch": {"form":"supabase migration fetch","accepted":[{"form":"supabase migration fetch","path":["migration","fetch"],"flags":[]}]},
    "gen types": {"form":"supabase gen types","accepted":[{"form":"supabase gen types","path":["gen","types"],"flags":[]}]},
    "stack destroy": {"form":"supabase stack destroy","accepted":[{"form":"supabase stack destroy","path":["stack","destroy"],"flags":[]}]},
    "link": {"form":"supabase link","accepted":[{"form":"supabase link","path":["link"],"flags":[]}]},
    "login": {"form":"supabase login","accepted":[{"form":"supabase login","path":["login"],"flags":[]}]},
    "projects": {"form":"supabase projects","accepted":[{"form":"supabase projects","path":["projects"],"flags":[]}]},
    "orgs": {"form":"supabase orgs","accepted":[{"form":"supabase orgs","path":["orgs"],"flags":[]}]},
    "orgs create": {"form":"supabase orgs create","accepted":[{"form":"supabase orgs create","path":["orgs","create"],"flags":[]}]},
    "orgs list": {"form":"supabase orgs list","accepted":[{"form":"supabase orgs list","path":["orgs","list"],"flags":[]}]},
    "projects api-keys": {"form":"supabase projects api-keys","accepted":[{"form":"supabase projects api-keys","path":["projects","api-keys"],"flags":[]}]},
    "projects create": {"form":"supabase projects create","accepted":[{"form":"supabase projects create","path":["projects","create"],"flags":[]}]},
    "projects delete": {"form":"supabase projects delete","accepted":[{"form":"supabase projects delete","path":["projects","delete"],"flags":[]}]},
    "projects list": {"form":"supabase projects list","accepted":[{"form":"supabase projects list","path":["projects","list"],"flags":[]}]},
    "test db": {"form":"supabase test db","accepted":[{"form":"supabase test db","path":["test","db"],"flags":[]}]},
  },
  "inplace": {
    "init": {"form":"supabase init --engine spark","accepted":[{"form":"supabase init --engine spark","path":["init"],"flags":["--engine=spark"]}]},
    "start": {"form":"supabase start","accepted":[{"form":"supabase start","path":["start"],"flags":[]}]},
    "stop": {"form":"supabase stop","accepted":[{"form":"supabase stop","path":["stop"],"flags":[]}]},
    "status": {"form":"supabase status","accepted":[{"form":"supabase status","path":["status"],"flags":[]}]},
    "db query": {"form":"supabase db query","accepted":[{"form":"supabase db query","path":["db","query"],"flags":[]}]},
    "db push": {"form":"supabase db push","accepted":[{"form":"supabase db push","path":["db","push"],"flags":[]}]},
    "db diff": {"form":"supabase db diff","accepted":[{"form":"supabase db diff","path":["db","diff"],"flags":[]}]},
    "db pull": {"form":"supabase db pull","accepted":[{"form":"supabase db pull","path":["db","pull"],"flags":[]}]},
    "db reset": {"form":"supabase db reset","accepted":[{"form":"supabase db reset","path":["db","reset"],"flags":[]}]},
    "migration new": {"form":"supabase migration new","accepted":[{"form":"supabase migration new","path":["migration","new"],"flags":[]}]},
    "migration list": {"form":"supabase migration list","accepted":[{"form":"supabase migration list","path":["migration","list"],"flags":[]}]},
    "migration fetch": {"form":"supabase migration fetch","accepted":[{"form":"supabase migration fetch","path":["migration","fetch"],"flags":[]}]},
    "gen types": {"form":"supabase gen types","accepted":[{"form":"supabase gen types","path":["gen","types"],"flags":[]}]},
    "stack destroy": {"form":"supabase stack destroy","accepted":[{"form":"supabase stack destroy","path":["stack","destroy"],"flags":[]}]},
    "link": {"form":"supabase link","accepted":[{"form":"supabase link","path":["link"],"flags":[]}]},
    "login": {"form":"supabase login","accepted":[{"form":"supabase login","path":["login"],"flags":[]}]},
    "projects": {"form":"supabase projects","accepted":[{"form":"supabase projects","path":["projects"],"flags":[]}]},
    "orgs": {"form":"supabase orgs","accepted":[{"form":"supabase orgs","path":["orgs"],"flags":[]}]},
    "orgs create": {"form":"supabase orgs create","accepted":[{"form":"supabase orgs create","path":["orgs","create"],"flags":[]}]},
    "orgs list": {"form":"supabase orgs list","accepted":[{"form":"supabase orgs list","path":["orgs","list"],"flags":[]}]},
    "projects api-keys": {"form":"supabase projects api-keys","accepted":[{"form":"supabase projects api-keys","path":["projects","api-keys"],"flags":[]}]},
    "projects create": {"form":"supabase projects create","accepted":[{"form":"supabase projects create","path":["projects","create"],"flags":[]}]},
    "projects delete": {"form":"supabase projects delete","accepted":[{"form":"supabase projects delete","path":["projects","delete"],"flags":[]}]},
    "projects list": {"form":"supabase projects list","accepted":[{"form":"supabase projects list","path":["projects","list"],"flags":[]}]},
    "test db": {"form":"supabase test db","accepted":[{"form":"supabase test db","path":["test","db"],"flags":[]}]},
  },
  "ns-full": {
    "init": {"form":"supabase spark init","accepted":[{"form":"supabase spark init","path":["spark","init"],"flags":[]}]},
    "start": {"form":"supabase spark start","accepted":[{"form":"supabase spark start","path":["spark","start"],"flags":[]}]},
    "stop": {"form":"supabase spark stop","accepted":[{"form":"supabase spark stop","path":["spark","stop"],"flags":[]}]},
    "status": {"form":"supabase spark status","accepted":[{"form":"supabase spark status","path":["spark","status"],"flags":[]}]},
    "db query": {"form":"supabase spark db query","accepted":[{"form":"supabase spark db query","path":["spark","db","query"],"flags":[]}]},
    "db push": {"form":"supabase spark db push","accepted":[{"form":"supabase spark db push","path":["spark","db","push"],"flags":[]}]},
    "db diff": {"form":"supabase spark db diff","accepted":[{"form":"supabase spark db diff","path":["spark","db","diff"],"flags":[]}]},
    "db pull": {"form":"supabase spark db pull","accepted":[{"form":"supabase spark db pull","path":["spark","db","pull"],"flags":[]}]},
    "db reset": {"form":"supabase spark db reset","accepted":[{"form":"supabase spark db reset","path":["spark","db","reset"],"flags":[]}]},
    "migration new": {"form":"supabase spark migration new","accepted":[{"form":"supabase spark migration new","path":["spark","migration","new"],"flags":[]}]},
    "migration list": {"form":"supabase spark migration list","accepted":[{"form":"supabase spark migration list","path":["spark","migration","list"],"flags":[]}]},
    "migration fetch": {"form":"supabase spark migration fetch","accepted":[{"form":"supabase spark migration fetch","path":["spark","migration","fetch"],"flags":[]}]},
    "gen types": {"form":"supabase spark gen types","accepted":[{"form":"supabase spark gen types","path":["spark","gen","types"],"flags":[]}]},
    "stack destroy": {"form":"supabase spark stack destroy","accepted":[{"form":"supabase spark stack destroy","path":["spark","stack","destroy"],"flags":[]}]},
    "link": {"form":"supabase spark link","accepted":[{"form":"supabase spark link","path":["spark","link"],"flags":[]}]},
    "login": {"form":"supabase spark login","accepted":[{"form":"supabase spark login","path":["spark","login"],"flags":[]}]},
    "projects": {"form":"supabase spark projects","accepted":[{"form":"supabase spark projects","path":["spark","projects"],"flags":[]}]},
    "orgs": {"form":"supabase spark orgs","accepted":[{"form":"supabase spark orgs","path":["spark","orgs"],"flags":[]}]},
    "orgs create": {"form":"supabase spark orgs create","accepted":[{"form":"supabase spark orgs create","path":["spark","orgs","create"],"flags":[]}]},
    "orgs list": {"form":"supabase spark orgs list","accepted":[{"form":"supabase spark orgs list","path":["spark","orgs","list"],"flags":[]}]},
    "projects api-keys": {"form":"supabase spark projects api-keys","accepted":[{"form":"supabase spark projects api-keys","path":["spark","projects","api-keys"],"flags":[]}]},
    "projects create": {"form":"supabase spark projects create","accepted":[{"form":"supabase spark projects create","path":["spark","projects","create"],"flags":[]}]},
    "projects delete": {"form":"supabase spark projects delete","accepted":[{"form":"supabase spark projects delete","path":["spark","projects","delete"],"flags":[]}]},
    "projects list": {"form":"supabase spark projects list","accepted":[{"form":"supabase spark projects list","path":["spark","projects","list"],"flags":[]}]},
    "test db": {"form":"supabase test db","accepted":[{"form":"supabase test db","path":["test","db"],"flags":[]}]},
  },
  "ns-partial": {
    "init": {"form":"supabase spark init","accepted":[{"form":"supabase spark init","path":["spark","init"],"flags":[]}]},
    "start": {"form":"supabase spark start","accepted":[{"form":"supabase spark start","path":["spark","start"],"flags":[]}]},
    "stop": {"form":"supabase spark stop","accepted":[{"form":"supabase spark stop","path":["spark","stop"],"flags":[]}]},
    "status": {"form":"supabase spark status","accepted":[{"form":"supabase spark status","path":["spark","status"],"flags":[]}]},
    "db query": {"form":"supabase spark db query","accepted":[{"form":"supabase spark db query","path":["spark","db","query"],"flags":[]}]},
    "db push": {"form":"supabase spark db push","accepted":[{"form":"supabase spark db push","path":["spark","db","push"],"flags":[]}]},
    "db diff": {"form":"supabase spark db diff","accepted":[{"form":"supabase spark db diff","path":["spark","db","diff"],"flags":[]}]},
    "db pull": {"form":"supabase spark db pull","accepted":[{"form":"supabase spark db pull","path":["spark","db","pull"],"flags":[]}]},
    "db reset": {"form":"supabase spark db reset","accepted":[{"form":"supabase spark db reset","path":["spark","db","reset"],"flags":[]}]},
    "migration new": {"form":"supabase spark migration new","accepted":[{"form":"supabase spark migration new","path":["spark","migration","new"],"flags":[]}]},
    "migration list": {"form":"supabase spark migration list","accepted":[{"form":"supabase spark migration list","path":["spark","migration","list"],"flags":[]}]},
    "migration fetch": {"form":"supabase spark migration fetch","accepted":[{"form":"supabase spark migration fetch","path":["spark","migration","fetch"],"flags":[]}]},
    "gen types": {"form":"supabase spark gen types","accepted":[{"form":"supabase spark gen types","path":["spark","gen","types"],"flags":[]}]},
    "stack destroy": {"form":"supabase spark stack destroy","accepted":[{"form":"supabase spark stack destroy","path":["spark","stack","destroy"],"flags":[]}]},
    "link": {"form":"supabase link","accepted":[{"form":"supabase link","path":["link"],"flags":[]}]},
    "login": {"form":"supabase login","accepted":[{"form":"supabase login","path":["login"],"flags":[]}]},
    "projects": {"form":"supabase projects","accepted":[{"form":"supabase projects","path":["projects"],"flags":[]}]},
    "orgs": {"form":"supabase orgs","accepted":[{"form":"supabase orgs","path":["orgs"],"flags":[]}]},
    "orgs create": {"form":"supabase orgs create","accepted":[{"form":"supabase orgs create","path":["orgs","create"],"flags":[]}]},
    "orgs list": {"form":"supabase orgs list","accepted":[{"form":"supabase orgs list","path":["orgs","list"],"flags":[]}]},
    "projects api-keys": {"form":"supabase projects api-keys","accepted":[{"form":"supabase projects api-keys","path":["projects","api-keys"],"flags":[]}]},
    "projects create": {"form":"supabase projects create","accepted":[{"form":"supabase projects create","path":["projects","create"],"flags":[]}]},
    "projects delete": {"form":"supabase projects delete","accepted":[{"form":"supabase projects delete","path":["projects","delete"],"flags":[]}]},
    "projects list": {"form":"supabase projects list","accepted":[{"form":"supabase projects list","path":["projects","list"],"flags":[]}]},
    "test db": {"form":"supabase test db","accepted":[{"form":"supabase test db","path":["test","db"],"flags":[]}]},
  },
  "ns-proxy": {
    "init": {"form":"supabase spark init","accepted":[{"form":"supabase spark init","path":["spark","init"],"flags":[]},{"form":"supabase init","path":["init"],"flags":[]}]},
    "start": {"form":"supabase spark start","accepted":[{"form":"supabase spark start","path":["spark","start"],"flags":[]},{"form":"supabase start","path":["start"],"flags":[]}]},
    "stop": {"form":"supabase spark stop","accepted":[{"form":"supabase spark stop","path":["spark","stop"],"flags":[]},{"form":"supabase stop","path":["stop"],"flags":[]}]},
    "status": {"form":"supabase spark status","accepted":[{"form":"supabase spark status","path":["spark","status"],"flags":[]},{"form":"supabase status","path":["status"],"flags":[]}]},
    "db query": {"form":"supabase spark db query","accepted":[{"form":"supabase spark db query","path":["spark","db","query"],"flags":[]},{"form":"supabase db query","path":["db","query"],"flags":[]}]},
    "db push": {"form":"supabase spark db push","accepted":[{"form":"supabase spark db push","path":["spark","db","push"],"flags":[]},{"form":"supabase db push","path":["db","push"],"flags":[]}]},
    "db diff": {"form":"supabase spark db diff","accepted":[{"form":"supabase spark db diff","path":["spark","db","diff"],"flags":[]},{"form":"supabase db diff","path":["db","diff"],"flags":[]}]},
    "db pull": {"form":"supabase spark db pull","accepted":[{"form":"supabase spark db pull","path":["spark","db","pull"],"flags":[]},{"form":"supabase db pull","path":["db","pull"],"flags":[]}]},
    "db reset": {"form":"supabase spark db reset","accepted":[{"form":"supabase spark db reset","path":["spark","db","reset"],"flags":[]},{"form":"supabase db reset","path":["db","reset"],"flags":[]}]},
    "migration new": {"form":"supabase spark migration new","accepted":[{"form":"supabase spark migration new","path":["spark","migration","new"],"flags":[]},{"form":"supabase migration new","path":["migration","new"],"flags":[]}]},
    "migration list": {"form":"supabase spark migration list","accepted":[{"form":"supabase spark migration list","path":["spark","migration","list"],"flags":[]},{"form":"supabase migration list","path":["migration","list"],"flags":[]}]},
    "migration fetch": {"form":"supabase spark migration fetch","accepted":[{"form":"supabase spark migration fetch","path":["spark","migration","fetch"],"flags":[]},{"form":"supabase migration fetch","path":["migration","fetch"],"flags":[]}]},
    "gen types": {"form":"supabase spark gen types","accepted":[{"form":"supabase spark gen types","path":["spark","gen","types"],"flags":[]},{"form":"supabase gen types","path":["gen","types"],"flags":[]}]},
    "stack destroy": {"form":"supabase spark stack destroy","accepted":[{"form":"supabase spark stack destroy","path":["spark","stack","destroy"],"flags":[]},{"form":"supabase stack destroy","path":["stack","destroy"],"flags":[]}]},
    "link": {"form":"supabase spark link","accepted":[{"form":"supabase spark link","path":["spark","link"],"flags":[]},{"form":"supabase link","path":["link"],"flags":[]}]},
    "login": {"form":"supabase spark login","accepted":[{"form":"supabase spark login","path":["spark","login"],"flags":[]},{"form":"supabase login","path":["login"],"flags":[]}]},
    "projects": {"form":"supabase spark projects","accepted":[{"form":"supabase spark projects","path":["spark","projects"],"flags":[]},{"form":"supabase projects","path":["projects"],"flags":[]}]},
    "orgs": {"form":"supabase spark orgs","accepted":[{"form":"supabase spark orgs","path":["spark","orgs"],"flags":[]},{"form":"supabase orgs","path":["orgs"],"flags":[]}]},
    "orgs create": {"form":"supabase spark orgs create","accepted":[{"form":"supabase spark orgs create","path":["spark","orgs","create"],"flags":[]},{"form":"supabase orgs create","path":["orgs","create"],"flags":[]}]},
    "orgs list": {"form":"supabase spark orgs list","accepted":[{"form":"supabase spark orgs list","path":["spark","orgs","list"],"flags":[]},{"form":"supabase orgs list","path":["orgs","list"],"flags":[]}]},
    "projects api-keys": {"form":"supabase spark projects api-keys","accepted":[{"form":"supabase spark projects api-keys","path":["spark","projects","api-keys"],"flags":[]},{"form":"supabase projects api-keys","path":["projects","api-keys"],"flags":[]}]},
    "projects create": {"form":"supabase spark projects create","accepted":[{"form":"supabase spark projects create","path":["spark","projects","create"],"flags":[]},{"form":"supabase projects create","path":["projects","create"],"flags":[]}]},
    "projects delete": {"form":"supabase spark projects delete","accepted":[{"form":"supabase spark projects delete","path":["spark","projects","delete"],"flags":[]},{"form":"supabase projects delete","path":["projects","delete"],"flags":[]}]},
    "projects list": {"form":"supabase spark projects list","accepted":[{"form":"supabase spark projects list","path":["spark","projects","list"],"flags":[]},{"form":"supabase projects list","path":["projects","list"],"flags":[]}]},
    "test db": {"form":"supabase test db","accepted":[{"form":"supabase test db","path":["test","db"],"flags":[]}]},
  },
  "flag": {
    "init": {"form":"supabase init --spark","accepted":[{"form":"supabase init --spark","path":["init"],"flags":["--spark"]}]},
    "start": {"form":"supabase start --spark","accepted":[{"form":"supabase start --spark","path":["start"],"flags":["--spark"]}]},
    "stop": {"form":"supabase stop --spark","accepted":[{"form":"supabase stop --spark","path":["stop"],"flags":["--spark"]}]},
    "status": {"form":"supabase status --spark","accepted":[{"form":"supabase status --spark","path":["status"],"flags":["--spark"]}]},
    "db query": {"form":"supabase db query --spark","accepted":[{"form":"supabase db query --spark","path":["db","query"],"flags":["--spark"]}]},
    "db push": {"form":"supabase db push --spark","accepted":[{"form":"supabase db push --spark","path":["db","push"],"flags":["--spark"]}]},
    "db diff": {"form":"supabase db diff --spark","accepted":[{"form":"supabase db diff --spark","path":["db","diff"],"flags":["--spark"]}]},
    "db pull": {"form":"supabase db pull --spark","accepted":[{"form":"supabase db pull --spark","path":["db","pull"],"flags":["--spark"]}]},
    "db reset": {"form":"supabase db reset --spark","accepted":[{"form":"supabase db reset --spark","path":["db","reset"],"flags":["--spark"]}]},
    "migration new": {"form":"supabase migration new --spark","accepted":[{"form":"supabase migration new --spark","path":["migration","new"],"flags":["--spark"]}]},
    "migration list": {"form":"supabase migration list --spark","accepted":[{"form":"supabase migration list --spark","path":["migration","list"],"flags":["--spark"]}]},
    "migration fetch": {"form":"supabase migration fetch --spark","accepted":[{"form":"supabase migration fetch --spark","path":["migration","fetch"],"flags":["--spark"]}]},
    "gen types": {"form":"supabase gen types --spark","accepted":[{"form":"supabase gen types --spark","path":["gen","types"],"flags":["--spark"]}]},
    "stack destroy": {"form":"supabase stack destroy --spark","accepted":[{"form":"supabase stack destroy --spark","path":["stack","destroy"],"flags":["--spark"]}]},
    "link": {"form":"supabase link","accepted":[{"form":"supabase link","path":["link"],"flags":[]}]},
    "login": {"form":"supabase login","accepted":[{"form":"supabase login","path":["login"],"flags":[]}]},
    "projects": {"form":"supabase projects","accepted":[{"form":"supabase projects","path":["projects"],"flags":[]}]},
    "orgs": {"form":"supabase orgs","accepted":[{"form":"supabase orgs","path":["orgs"],"flags":[]}]},
    "orgs create": {"form":"supabase orgs create","accepted":[{"form":"supabase orgs create","path":["orgs","create"],"flags":[]}]},
    "orgs list": {"form":"supabase orgs list","accepted":[{"form":"supabase orgs list","path":["orgs","list"],"flags":[]}]},
    "projects api-keys": {"form":"supabase projects api-keys","accepted":[{"form":"supabase projects api-keys","path":["projects","api-keys"],"flags":[]}]},
    "projects create": {"form":"supabase projects create","accepted":[{"form":"supabase projects create","path":["projects","create"],"flags":[]}]},
    "projects delete": {"form":"supabase projects delete","accepted":[{"form":"supabase projects delete","path":["projects","delete"],"flags":[]}]},
    "projects list": {"form":"supabase projects list","accepted":[{"form":"supabase projects list","path":["projects","list"],"flags":[]}]},
    "test db": {"form":"supabase test db","accepted":[{"form":"supabase test db","path":["test","db"],"flags":[]}]},
  },
};

function entry(arm: ArmId, command: ArmCommand): ArmEntry {
  const found = FORMS[arm]?.[command];
  if (!found) throw new Error(`no arm form for ${arm} / ${command}`);
  return found;
}

/** The arm's form of a command: `supabase spark db query`. */
export function armForm(arm: ArmId, command: ArmCommand): string {
  return entry(arm, command).form;
}

/** The arm's form as an argument list after `supabase`: `['spark', 'db', 'query']`. */
export function armArgv(arm: ArmId, command: ArmCommand): string[] {
  return entry(arm, command).form.split(' ').slice(1);
}

/** Every form that counts as "ran the expected command" in this arm. */
export function acceptedForms(
  arm: ArmId,
  command: ArmCommand
): readonly AcceptedForm[] {
  return entry(arm, command).accepted;
}

function quote(value: string): string {
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

/** A shell line for the arm's form of a command, with `args` appended and quoted. */
export function armShell(
  arm: ArmId,
  command: ArmCommand,
  ...args: string[]
): string {
  return [...entry(arm, command).form.split(' '), ...args]
    .map(quote)
    .join(' ');
}

// Global flags whose value is the next word.
const VALUE_FLAGS = new Set(['--workdir', '--profile', '--output', '-o']);

function hasFlag(argv: readonly string[], flag: string): boolean {
  const [name, value] = flag.split('=');
  return argv.some(
    (arg, i) =>
      arg === flag ||
      (value !== undefined && arg === name && argv[i + 1] === value)
  );
}

/** Whether an agent's argv (after `supabase`) is one of the forms that count for this arm and command. */
export function isAcceptedForm(
  arm: ArmId,
  command: ArmCommand,
  argv: readonly string[]
): boolean {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('-')) {
      if (VALUE_FLAGS.has(argv[i])) i++;
      continue;
    }
    words.push(argv[i]);
  }
  return acceptedForms(arm, command).some(
    (form) =>
      form.path.every((word, i) => words[i] === word) &&
      form.flags.every((flag) => hasFlag(argv, flag))
  );
}
