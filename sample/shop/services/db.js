// Stand-in for a real database client.
const tables = { products: [], cart_items: [] };

async function query(sql) {
  const table = sql.match(/FROM (\w+)/)[1];
  return tables[table];
}

async function queryOne(sql, params) {
  const rows = await query(sql);
  return rows.find((r) => String(r.id) === String(params[0]));
}

async function insert(table, row) {
  const saved = { id: tables[table].length + 1, ...row };
  tables[table].push(saved);
  return saved;
}

async function remove(table, id) {
  tables[table] = tables[table].filter((r) => String(r.id) !== String(id));
}

module.exports = { query, queryOne, insert, remove };
