/** Split `/settings` rows into values and "is this secret configured" flags. Secrets read as "". */
export function splitSettings(rows: any[]) {
  const values: Record<string, any> = {};
  const configured: Record<string, boolean> = {};
  for (const row of rows) {
    if (row.type === "secret") {
      configured[row.key] = Boolean(row.configured);
      values[row.key] = "";
    } else {
      values[row.key] = row.value;
    }
  }
  return { values, configured };
}
