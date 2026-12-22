type Row = Record<string, unknown>;
type State = Record<string, Row[]>;
type Filter = { type: "eq" | "neq"; column: string; value: unknown };
type SelectOptions = {
  order: { column: string; ascending: boolean } | null;
  limit: number | null;
  filters: Filter[];
  range?: [number, number];
};
type QueryResult = { data: Row[] | null; error: { message: string; code?: string } | null };
type ThenArguments = Parameters<Promise<QueryResult>["then"]>;

export type RpcArgs = {
  target_offer_id?: string;
  target_workspace_id?: string;
  target_connector_id?: string;
  target_network?: string;
  is_checked?: boolean;
  expected_offer?: Row;
  connector?: Row;
  advertisers?: Row[];
  sync_run?: Row;
  coupons?: Row[];
  connector_update?: Row;
};

function clone<T>(value: T) {
  return structuredClone(value);
}

function matchesFilters(row: Row, filters: Filter[]) {
  return filters.every((filter) => {
    if (filter.type === "eq") return row[filter.column] === filter.value;
    if (filter.type === "neq") return row[filter.column] !== filter.value;
    return true;
  });
}

function compareValues(left: unknown, right: unknown, ascending: boolean) {
  if (left === right) return 0;
  if (left == null) return ascending ? -1 : 1;
  if (right == null) return ascending ? 1 : -1;
  return (left as string) > (right as string) ? (ascending ? 1 : -1) : ascending ? -1 : 1;
}

function applyFilters(rows: Row[], filters: Filter[]) {
  if (!filters.length) return rows;
  return rows.filter((row) => matchesFilters(row, filters));
}

function applySelect(state: State, table: string, options: SelectOptions) {
  let rows = applyFilters((state[table] || []).map((row) => clone(row)), options.filters || []);

  if (options.order) {
    const { column, ascending } = options.order;
    rows = rows.sort((left, right) =>
      compareValues(left[column], right[column], ascending)
    );
  }

  if (typeof options.limit === "number") {
    rows = rows.slice(0, options.limit);
  }
  if (options.range) rows = rows.slice(options.range[0], options.range[1] + 1);

  return { data: rows, error: null };
}

function createSelectBuilder(state: State, table: string) {
  const options: SelectOptions = { order: null, limit: null, filters: [] };
  return {
    eq(column: string, value: unknown) {
      options.filters.push({ type: "eq", column, value });
      return this;
    },
    neq(column: string, value: unknown) {
      options.filters.push({ type: "neq", column, value });
      return this;
    },
    order(column: string, { ascending = true } = {}) {
      options.order = { column, ascending };
      return this;
    },
    limit(count: number) {
      options.limit = count;
      return this;
    },
    range(from: number, to: number) {
      options.range = [from, to];
      return this;
    },
    maybeSingle() {
      const result = applySelect(state, table, options);
      return Promise.resolve({
        data: result.data[0] || null,
        error: null,
      });
    },
    then(...[resolve, reject]: ThenArguments) {
      return Promise.resolve(applySelect(state, table, options)).then(resolve, reject);
    },
  };
}

function createDeleteBuilder(state: State, table: string) {
  const filters: Filter[] = [];
  return {
    eq(column: string, value: unknown) {
      filters.push({ type: "eq", column, value });
      state[table] = (state[table] || []).filter((row) => !matchesFilters(row, filters));
      return Promise.resolve({ data: null, error: null });
    },
    neq(column: string, value: unknown) {
      filters.push({ type: "neq", column, value });
      state[table] = (state[table] || []).filter((row) => !matchesFilters(row, filters));
      return Promise.resolve({ data: null, error: null });
    },
  };
}

function createUpdateBuilder(state: State, table: string, payload: Row) {
  const filters: Filter[] = [];

  const run = () => {
    const updatedRows: Row[] = [];
    state[table] = (state[table] || []).map((row) => {
      if (!matchesFilters(row, filters)) return row;
      const updated = { ...row, ...clone(payload) };
      updatedRows.push(updated);
      return updated;
    });

    return updatedRows;
  };

  return {
    eq(column: string, value: unknown) {
      filters.push({ type: "eq", column, value });
      return this;
    },
    select() {
      const updatedRows = run();
      return {
        maybeSingle() {
          return Promise.resolve({ data: updatedRows[0] || null, error: null });
        },
        then(...[resolve, reject]: ThenArguments) {
          return Promise.resolve({ data: updatedRows, error: null }).then(resolve, reject);
        },
      };
    },
    then(...[resolve, reject]: ThenArguments) {
      const updatedRows = run();
      return Promise.resolve({ data: updatedRows, error: null }).then(resolve, reject);
    },
  };
}

function createInsertResult(rows: Row[]) {
  return {
    select() {
      return {
        maybeSingle() {
          return Promise.resolve({ data: rows[0] || null, error: null });
        },
        then(...[resolve, reject]: ThenArguments) {
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
    },
    maybeSingle() {
      return Promise.resolve({ data: rows[0] || null, error: null });
    },
    then(...[resolve, reject]: ThenArguments) {
      return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
    },
  };
}

function createFakeSupabaseClient(initialState: State = {}) {
  const state: State = {
    workspaces: clone(initialState.workspaces || []),
    connectors: clone(initialState.connectors || []),
    advertiser_selections: clone(initialState.advertiser_selections || []),
    sync_runs: clone(initialState.sync_runs || []),
    coupon_snapshots: clone(initialState.coupon_snapshots || []),
  };

  return {
    rpc(name: string, args: RpcArgs): Promise<QueryResult> {
      if (name === "set_offer_checked") {
        const row = state.coupon_snapshots.find((entry) => entry.id === args.target_offer_id && entry.workspace_id === args.target_workspace_id);
        if (!row) return Promise.resolve({ data: [], error: null });
        const fields = ["network", "merchant_id", "merchant_name", "title", "description", "terms", "coupon_code", "destination_url", "starts_at", "ends_at"];
        if (fields.some((field) => (row[field] ?? null) !== (args.expected_offer?.[field] ?? null))) {
          return Promise.resolve({ data: null, error: { code: "40001", message: "link changed" } });
        }
        row.checked = args.is_checked;
        row.checked_at = args.is_checked ? new Date().toISOString() : null;
        return Promise.resolve({ data: [clone(row)], error: null });
      }
      if (name === "save_connector") {
        const connector = clone(args.connector!);
        const advertisers = clone(args.advertisers || []);
        if (new Set(advertisers.map((advertiser) => advertiser.id)).size !== advertisers.length) {
          return Promise.resolve({ data: null, error: { message: "duplicate advertiser id" } });
        }
        const index = state.connectors.findIndex((entry) => entry.id === connector.id);
        if (index >= 0) state.connectors[index] = { ...state.connectors[index], ...connector };
        else state.connectors.push(connector);
        state.advertiser_selections = state.advertiser_selections
          .filter((selection) => selection.connector_id !== connector.id)
          .concat(advertisers.map((advertiser) => ({
            workspace_id: connector.workspace_id,
            connector_id: connector.id,
            network: connector.network,
            advertiser_id: advertiser.id,
            advertiser_name: advertiser.name,
            selected: advertiser.selected,
          })));
        return Promise.resolve({ data: [clone(connector)], error: null });
      }

      if (name === "replace_advertiser_selections") {
        const connector = state.connectors.find((entry) =>
          entry.id === args.target_connector_id &&
          entry.workspace_id === args.target_workspace_id &&
          entry.network === args.target_network
        );
        if (!connector) {
          return Promise.resolve({ data: null, error: { message: "connector does not belong to this workspace" } });
        }
        const advertisers = clone(args.advertisers || []);
        if (new Set(advertisers.map((advertiser) => advertiser.id)).size !== advertisers.length) {
          return Promise.resolve({ data: null, error: { message: "duplicate advertiser id" } });
        }
        state.advertiser_selections = state.advertiser_selections
          .filter((selection) => selection.connector_id !== args.target_connector_id)
          .concat(advertisers.map((advertiser) => ({
            workspace_id: args.target_workspace_id,
            connector_id: args.target_connector_id,
            network: args.target_network,
            advertiser_id: advertiser.id,
            advertiser_name: advertiser.name,
            selected: advertiser.selected,
          })));
        return Promise.resolve({ data: null, error: null });
      }

      if (name === "save_sync_result") {
        const syncRun = clone(args.sync_run!);
        const connectorIndex = state.connectors.findIndex((entry) =>
          entry.id === syncRun.connector_id &&
          entry.workspace_id === syncRun.workspace_id &&
          entry.network === syncRun.network
        );
        if (connectorIndex < 0) {
          return Promise.resolve({ data: null, error: { message: "connector does not belong to this workspace" } });
        }
        for (const coupon of clone(args.coupons || [])) {
          const couponIndex = state.coupon_snapshots.findIndex((entry) =>
            entry.connector_id === coupon.connector_id && entry.logical_key === coupon.logical_key
          );
          const previous = state.coupon_snapshots[couponIndex];
          // SQL behavior is independently tested against PostgreSQL in storage-postgres.sql.
          const unchanged = previous && ["network", "merchant_id", "merchant_name", "title", "description", "terms", "coupon_code", "destination_url", "starts_at", "ends_at"]
            .every((field) => previous[field] === coupon[field]);
          const saved = {
            ...previous, ...coupon,
            checked: unchanged ? previous.checked : false,
            checked_at: unchanged ? previous.checked_at : null,
            created_at: previous?.created_at || coupon.updated_at,
          };
          if (couponIndex >= 0) state.coupon_snapshots[couponIndex] = saved;
          else state.coupon_snapshots.push(saved);
        }
        if (!state.sync_runs.some((entry) => entry.id === syncRun.id)) state.sync_runs.push(syncRun);
        const update = clone(args.connector_update!);
        state.connectors[connectorIndex] = {
          ...state.connectors[connectorIndex],
          status: update.status,
          sync_status: update.sync_status,
          last_sync_at: update.last_sync_at,
          last_successful_sync_at: update.last_successful_sync_at,
          last_error_json: update.last_error_json,
        };
        return Promise.resolve({ data: null, error: null });
      }

      return Promise.resolve({ data: null, error: { message: `Unknown RPC: ${name}` } });
    },
    from(table: string) {
      return {
        select() {
          return createSelectBuilder(state, table);
        },
        delete() {
          return createDeleteBuilder(state, table);
        },
        update(payload: Row) {
          return createUpdateBuilder(state, table, payload);
        },
        insert(rows: Row | Row[]) {
          const nextRows = Array.isArray(rows) ? clone(rows) : [clone(rows)];
          state[table] = (state[table] || []).concat(nextRows);
          return createInsertResult(nextRows);
        },
        upsert(rows: Row | Row[], { onConflict = "id" } = {}) {
          const nextRows = Array.isArray(rows) ? clone(rows) : [clone(rows)];
          const currentRows = state[table] || [];

          for (const row of nextRows) {
            const conflictColumns = onConflict.split(",").map((entry) => entry.trim());
            const index = currentRows.findIndex((existing) =>
              conflictColumns.every((column) => existing[column] === row[column])
            );
            if (index >= 0) {
              currentRows[index] = { ...currentRows[index], ...row };
            } else {
              currentRows.push(row);
            }
          }

          state[table] = currentRows;
          return createInsertResult(nextRows);
        },
      };
    },
    dump() {
      return clone(state);
    },
  };
}

export {
  createFakeSupabaseClient,
};
