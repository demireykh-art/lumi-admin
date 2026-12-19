// ERP 2-1 테스트용 가짜 Firestore (get/update/set/add/batch 기록)
export function makeFakeDb(docs = {}, { failGet = false } = {}) {
  const log = { updates: [], sets: [], adds: [], commits: 0, batches: 0 };
  let seq = 0;
  const ref = (col, id) => ({
    col, id: id || ('auto' + (++seq)),
    async get() {
      if (failGet) throw new Error('offline');
      const k = col + '/' + this.id;
      return { exists: k in docs, data: () => docs[k] };
    },
    async update(d) { log.updates.push({ col, id: this.id, data: d, direct: true }); },
  });
  const db = {
    collection: (col) => ({
      doc: (id) => ref(col, id),
      async add(d) { log.adds.push({ col, data: d }); return ref(col); },
    }),
    batch() {
      log.batches++;
      const ops = [];
      return {
        update(r, d) { ops.push(['update', r, d]); },
        set(r, d) { ops.push(['set', r, d]); },
        async commit() {
          log.commits++;
          for (const [op, r, d] of ops) (op === 'update' ? log.updates : log.sets).push({ col: r.col, id: r.id, data: d });
        },
      };
    },
  };
  return { db, log };
}
