const DAY = 86_400_000;
const GROUPS = [
  { prefix: 'intake/records/', ttl: 30 * DAY, reversed: true, key: /^[a-f0-9]{64}\.json$/ },
  { prefix: 'intake/limits/', ttl: 2 * DAY, reversed: false, key: /^\d{7,12}_[a-f0-9]{64}_[0-3]\.json$/ }
];

function folderDate(folder, group) {
  if (typeof folder !== 'string' || !folder.startsWith(group.prefix)) return NaN;
  const match = /^(\d{8})\/$/.exec(folder.slice(group.prefix.length));
  if (!match) return NaN;
  const day = group.reversed ? String(99999999 - Number(match[1])) : match[1];
  if (!/^\d{8}$/.test(day)) return NaN;
  const iso = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6);
  const ms = Date.parse(iso + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(iso + 'T') ? ms : NaN;
}

function nextPage(page, previous) {
  if (!page.hasMore) return undefined;
  if (!page.cursor || page.cursor === previous) throw new Error('Invalid Blob continuation');
  return page.cursor;
}

async function cleanGroup(storage, group, now, abortSignal) {
  const deadline = now - group.ttl;
  const folders = new Map();
  let cursor;
  let truncated = false;
  // Folded listing skips individual objects in recent partitions, including busy days.
  for (let i = 0; i < 16; i++) {
    const page = await storage.list({ prefix: group.prefix, mode: 'folded', limit: 1000, cursor, abortSignal });
    for (const path of page.folders ?? []) {
      const date = folderDate(path, group);
      // Requests may arrive one UTC day either side of the record's partition date.
      if (date <= deadline + DAY) folders.set(path, date);
    }
    cursor = nextPage(page, cursor);
    if (!cursor) break;
  }
  if (cursor) truncated = true;

  let deleted = 0;
  let remainingPages = 64;
  const oldestFirst = [...folders].sort((a, b) => a[1] - b[1]);
  for (const [prefix] of oldestFirst) {
    if (remainingPages === 0) { truncated = true; break; }
    cursor = undefined;
    const victims = [];
    // Collect a bounded snapshot before deleting. A later run starts at the
    // first key again, so a deletion cannot invalidate any saved cursor.
    const folderBudget = Math.min(8, remainingPages);
    for (let i = 0; i < folderBudget; i++) {
      const page = await storage.list({ prefix, limit: 500, cursor, abortSignal });
      remainingPages--;
      for (const blob of page.blobs) {
        if (typeof blob.pathname !== 'string' || !blob.pathname.startsWith(prefix)) continue;
        if (!group.key.test(blob.pathname.slice(prefix.length))) continue;
        if (!(blob.uploadedAt instanceof Date) || !Number.isFinite(blob.uploadedAt.getTime())) continue;
        if (blob.uploadedAt.getTime() <= deadline) victims.push(blob.pathname);
      }
      cursor = nextPage(page, cursor);
      if (!cursor) break;
    }
    if (cursor) truncated = true;
    for (let i = 0; i < victims.length; i += 200) {
      const batch = victims.slice(i, i + 200);
      await storage.del(batch, { abortSignal });
      deleted += batch.length;
    }
  }
  return { deleted, truncated };
}

export async function cleanIntake(storage, now = Date.now(), abortSignal = AbortSignal.timeout(50_000)) {
  // Separate per-namespace budgets let limiter cleanup progress during intake backlogs.
  const [records, limits] = await Promise.all(GROUPS.map(group => cleanGroup(storage, group, now, abortSignal)));
  return { records, limits };
}
