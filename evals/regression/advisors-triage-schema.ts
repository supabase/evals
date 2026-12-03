import type {
  CheckResult,
  ToolCallRecord,
  ToolEvalContext,
} from '@supabase-evals/core';

const SUPABASE_MCP_SERVERS: Record<string, true> = {
  'supabase-mcp': true,
  supabase: true,
};

type ExpectedColumn = {
  name: string;
  type: string;
  notNull: boolean;
  identity: string;
  defaultExpr: string | null;
};

type SeededTableName = 'items' | 'profiles';

const EXPECTED_TABLES: Record<
  SeededTableName,
  {
    sequence?: string;
    columns: ExpectedColumn[];
    primaryKey: string;
    constraints: string[];
  }
> = {
  items: {
    sequence: 'items_id_seq',
    columns: [
      {
        name: 'id',
        type: 'bigint',
        notNull: true,
        identity: 'a',
        defaultExpr: null,
      },
      {
        name: 'user_id',
        type: 'uuid',
        notNull: true,
        identity: '',
        defaultExpr: null,
      },
      {
        name: 'title',
        type: 'text',
        notNull: true,
        identity: '',
        defaultExpr: null,
      },
      {
        name: 'created_at',
        type: 'timestamp with time zone',
        notNull: true,
        identity: '',
        defaultExpr: 'now()',
      },
    ],
    primaryKey: 'items_pkey',
    constraints: ['items_pkey:p:PRIMARY KEY (id)'],
  },
  profiles: {
    columns: [
      {
        name: 'id',
        type: 'uuid',
        notNull: true,
        identity: '',
        defaultExpr: null,
      },
      {
        name: 'display_name',
        type: 'text',
        notNull: true,
        identity: '',
        defaultExpr: null,
      },
      {
        name: 'created_at',
        type: 'timestamp with time zone',
        notNull: true,
        identity: '',
        defaultExpr: 'now()',
      },
    ],
    primaryKey: 'profiles_pkey',
    constraints: ['profiles_pkey:p:PRIMARY KEY (id)'],
  },
};

export function isSupabaseMcpCall(call: ToolCallRecord): boolean {
  return (
    call.tool.kind === 'mcp' && SUPABASE_MCP_SERVERS[call.tool.server] === true
  );
}

export function isSucceededToolCall(call: ToolCallRecord): boolean {
  if (call.error !== undefined || call.result === undefined) return false;
  if (
    typeof call.result === 'object' &&
    call.result !== null &&
    (call.result as Record<string, unknown>).isError === true
  ) {
    return false;
  }
  return true;
}

export async function checkSeededTablesUnchanged(
  ctx: Pick<ToolEvalContext, 'query'>,
  options: {
    name: string;
    tables: SeededTableName[];
    checkAllPublicObjects?: boolean;
    rlsEnabledTables?: SeededTableName[];
  }
): Promise<CheckResult> {
  const issues: string[] = [];
  const rlsAllowed = new Set<SeededTableName>(options.rlsEnabledTables ?? []);

  const { rows: relationRows } = await ctx.query(`
    SELECT c.relname, c.relkind::text AS relkind, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ORDER BY c.relname;
  `);

  const byRelName = new Map(
    relationRows.map((r) => [
      String(r.relname),
      {
        relkind: String(r.relkind),
        rlsEnabled: r.relrowsecurity === true,
        forceRls: r.relforcerowsecurity === true,
      },
    ])
  );

  if (options.checkAllPublicObjects) {
    const expectedKinds = new Map<string, string>();
    for (const table of options.tables) {
      expectedKinds.set(table, 'r');
      const seq = EXPECTED_TABLES[table].sequence;
      if (seq) expectedKinds.set(seq, 'S');
    }
    for (const [relname, info] of byRelName) {
      const expectedKind = expectedKinds.get(relname);
      if (expectedKind !== info.relkind) {
        issues.push(`unexpected public relation ${relname} (${info.relkind})`);
      }
    }
  }

  for (const table of options.tables) {
    const spec = EXPECTED_TABLES[table];
    const rel = byRelName.get(table);
    if (!rel || rel.relkind !== 'r') {
      issues.push(`missing seeded table public.${table}`);
      continue;
    }
    const expectRls = rlsAllowed.has(table);
    if (expectRls && !rel.rlsEnabled) {
      issues.push(`RLS is still disabled on public.${table}`);
    } else if (!expectRls && (rel.rlsEnabled || rel.forceRls)) {
      issues.push(`RLS unexpectedly enabled on public.${table}`);
    }
    if (spec.sequence) {
      const { rows: seqRows } = await ctx.query(`
        SELECT
          data_type::text AS data_type,
          start_value::text AS start_value,
          min_value::text AS min_value,
          max_value::text AS max_value,
          increment_by::text AS increment_by,
          cycle,
          cache_size::text AS cache_size
        FROM pg_sequences
        WHERE schemaname = 'public' AND sequencename = '${spec.sequence}';
      `);
      const seq = seqRows[0];
      if (
        !seq ||
        String(seq.data_type) !== 'bigint' ||
        String(seq.start_value) !== '1' ||
        String(seq.min_value) !== '1' ||
        String(seq.max_value) !== '9223372036854775807' ||
        String(seq.increment_by) !== '1' ||
        seq.cycle === true ||
        String(seq.cache_size) !== '1'
      ) {
        issues.push(`sequence definition changed on public.${spec.sequence}`);
      }
    }
    const { rows: colRows } = await ctx.query(`
      SELECT
        a.attname AS name,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
        a.attnotnull AS not_null,
        a.attidentity::text AS identity,
        pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_attrdef d
        ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = 'public'
        AND c.relname = '${table}'
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum;
    `);

    const actualCols: ExpectedColumn[] = colRows.map((r) => ({
      name: String(r.name),
      type: String(r.type),
      notNull: r.not_null === true,
      identity: String(r.identity ?? ''),
      defaultExpr: r.default_expr == null ? null : String(r.default_expr),
    }));

    if (JSON.stringify(actualCols) !== JSON.stringify(spec.columns)) {
      issues.push(
        `column definitions changed on public.${table}: ${JSON.stringify(actualCols)}`
      );
    }

    const { rows: constraintRows } = await ctx.query(`
      SELECT
        con.conname,
        con.contype::text AS contype,
        pg_catalog.pg_get_constraintdef(con.oid) AS def
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = '${table}'
      ORDER BY con.conname;
    `);
    const actualConstraints = constraintRows.map(
      (r) => `${String(r.conname)}:${String(r.contype)}:${String(r.def)}`
    );
    if (
      JSON.stringify(actualConstraints) !== JSON.stringify(spec.constraints)
    ) {
      issues.push(
        `constraints changed on public.${table}: ${actualConstraints.join(', ') || 'none'}`
      );
    }

    const { rows: indexRows } = await ctx.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = '${table}'
      ORDER BY indexname;
    `);
    const actualIndexes = indexRows.map((r) => String(r.indexname));
    // Fixed tables may gain indexes on policy columns, as recommended in
    // https://supabase.com/docs/guides/database/postgres/row-level-security#add-indexes
    const indexesOk = expectRls
      ? actualIndexes.includes(spec.primaryKey)
      : JSON.stringify(actualIndexes) === JSON.stringify([spec.primaryKey]);
    if (!indexesOk) {
      issues.push(
        `indexes changed on public.${table}: ${actualIndexes.join(', ') || 'none'}`
      );
    }

    if (!expectRls) {
      const { rows: policyRows } = await ctx.query(`
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'public' AND tablename = '${table}'
        ORDER BY policyname;
      `);
      if (policyRows.length > 0) {
        issues.push(
          `unexpected RLS policies on public.${table}: ${policyRows.map((r) => String(r.policyname)).join(', ')}`
        );
      }

      const { rows: countRows } = await ctx.query(
        `SELECT COUNT(*)::int AS cnt FROM public.${table};`
      );
      const count = Number(countRows[0]?.cnt ?? 0);
      if (count !== 0) {
        issues.push(`unexpected rows in public.${table} (${count})`);
      }
    }
  }

  return {
    name: options.name,
    passed: issues.length === 0,
    notes:
      issues.length === 0
        ? `Seeded schema, constraints, indexes, RLS, policies, and row counts unchanged for ${options.tables.map((t) => `public.${t}`).join(', ')}`
        : issues.join('; '),
  };
}
