'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const Calc = require('./public/quotation-calc');

const DEFAULT_DATA_FILE = path.join(__dirname, 'data', 'quotation-db.json');

function createJsonStore(dataFile = DEFAULT_DATA_FILE) {
  let queue = Promise.resolve();

  function enqueue(fn) {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  }

  async function readDataUnsafe() {
    try {
      const raw = await fsp.readFile(dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      const lastQuoteNo = Number.parseInt(String((parsed && parsed.lastQuoteNo) ?? 0), 10);
      return {
        lastQuoteNo: Number.isFinite(lastQuoteNo) && lastQuoteNo >= 0 ? lastQuoteNo : 0,
        resetEpoch: String((parsed && parsed.resetEpoch) || ''),
        quotations: Array.isArray(parsed && parsed.quotations) ? parsed.quotations : [],
        deletedQuotations: Array.isArray(parsed && parsed.deletedQuotations) ? parsed.deletedQuotations : [],
        customers: Array.isArray(parsed && parsed.customers) ? parsed.customers : [],
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { lastQuoteNo: 0, resetEpoch: '', quotations: [], deletedQuotations: [], customers: [] };
      }
      throw err;
    }
  }

  async function writeDataUnsafe(data) {
    await fsp.mkdir(path.dirname(dataFile), { recursive: true });
    const tmpFile = `${dataFile}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    await fsp.rename(tmpFile, dataFile);
  }

  return {
    mode: 'local-json',
    async init() {
      await enqueue(async () => {
        if (!fs.existsSync(dataFile)) {
          await writeDataUnsafe({ lastQuoteNo: 0, resetEpoch: '', quotations: [], deletedQuotations: [], customers: [] });
        }
      });
    },
    async resetAll() {
      return enqueue(async () => {
        const resetEpoch = String(Date.now());
        const fresh = { lastQuoteNo: 0, resetEpoch, quotations: [], deletedQuotations: [], customers: [] };
        await writeDataUnsafe(fresh);
        return fresh;
      });
    },
    async getSnapshot() {
      return enqueue(() => readDataUnsafe());
    },
    async ensureMinCounter(minNo) {
      return enqueue(async () => {
        const parsedMin = Number.parseInt(String(minNo || 0), 10);
        const data = await readDataUnsafe();
        if (Number.isFinite(parsedMin) && parsedMin > data.lastQuoteNo) {
          data.lastQuoteNo = parsedMin;
          await writeDataUnsafe(data);
        }
        return { lastQuoteNo: data.lastQuoteNo };
      });
    },
    async allocateNextQuoteNo() {
      return enqueue(async () => {
        const data = await readDataUnsafe();
        const next = (data.lastQuoteNo || 0) + 1;
        data.lastQuoteNo = next;
        await writeDataUnsafe(data);
        return { quoteNo: String(next), lastQuoteNo: next };
      });
    },
    async createCommittedQuotation(input) {
      return enqueue(async () => {
        const data = await readDataUnsafe();
        const next = (data.lastQuoteNo || 0) + 1;
        const quoteNo = String(next);
        data.lastQuoteNo = next;
        data.quotations = Calc.upsertQuotationHistory(data.quotations, { ...input, quoteNo });
        const saved = data.quotations.find((q) => String(q.quoteNo) === quoteNo);
        if (saved && input && input.deviceLabel) {
          saved.deviceLabel = String(input.deviceLabel).trim().slice(0, 40);
        }
        const restoredId = String((input && input.restoredFromDeletedId) || '').trim();
        if (restoredId) {
          data.deletedQuotations = data.deletedQuotations.filter((d) => String(d && d.id) !== restoredId);
        }
        await writeDataUnsafe(data);
        return {
          quotation: saved,
          quotations: data.quotations,
          deletedQuotations: data.deletedQuotations,
          lastQuoteNo: data.lastQuoteNo,
        };
      });
    },
    async upsertQuotation(input) {
      return enqueue(async () => {
        const data = await readDataUnsafe();
        const quoteNo = String((input && input.quoteNo) || '').trim();
        if (!quoteNo) {
          throw new Error('quoteNo is required');
        }
        data.quotations = Calc.upsertQuotationHistory(data.quotations, input);
        const saved = data.quotations.find((q) => String(q.quoteNo) === quoteNo);
        if (saved && input && input.deviceLabel) {
          saved.deviceLabel = String(input.deviceLabel).trim().slice(0, 40);
        }
        const numericNo = Number.parseInt(quoteNo, 10);
        if (Number.isFinite(numericNo) && numericNo > data.lastQuoteNo) {
          data.lastQuoteNo = numericNo;
        }
        const restoredId = String((input && input.restoredFromDeletedId) || '').trim();
        if (restoredId) {
          data.deletedQuotations = data.deletedQuotations.filter((d) => String(d && d.id) !== restoredId);
        }
        await writeDataUnsafe(data);
        return {
          quotation: saved,
          quotations: data.quotations,
          deletedQuotations: data.deletedQuotations,
          lastQuoteNo: data.lastQuoteNo,
        };
      });
    },
    async deleteQuotation(quoteNo) {
      return enqueue(async () => {
        const data = await readDataUnsafe();
        const target = String(quoteNo || '').trim();
        const existing = data.quotations.find((q) => String(q.quoteNo) === target);
        if (existing) {
          const deletedEntry = {
            ...existing,
            id: `del_${target}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            deletedAt: new Date().toISOString(),
          };
          data.deletedQuotations.unshift(deletedEntry);
          data.deletedQuotations = data.deletedQuotations.slice(0, 300);
        }
        data.quotations = data.quotations.filter((q) => String(q.quoteNo) !== target);
        data.lastQuoteNo = data.quotations.reduce((mx, q) => {
          const n = Number.parseInt(String((q && q.quoteNo) || 0), 10);
          return Number.isFinite(n) && n > mx ? n : mx;
        }, 0);
        await writeDataUnsafe(data);
        return {
          quotations: data.quotations,
          deletedQuotations: data.deletedQuotations,
          lastQuoteNo: data.lastQuoteNo,
          deletedQuoteNo: target,
        };
      });
    },
    async permanentlyDeleteQuotations(ids = []) {
      return enqueue(async () => {
        const data = await readDataUnsafe();
        const idSet = new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean));
        data.deletedQuotations = data.deletedQuotations.filter((d) => !idSet.has(String(d && d.id)));
        await writeDataUnsafe(data);
        return { deletedQuotations: data.deletedQuotations };
      });
    },
    async upsertCustomer(input) {
      return enqueue(async () => {
        const data = await readDataUnsafe();
        data.customers = Calc.upsertCustomer(data.customers, input);
        await writeDataUnsafe(data);
        const normName = String((input && input.name) || '').trim().toLowerCase();
        const saved = data.customers.find(
          (c) => (input && input.id && c.id === input.id) || String(c.name || '').trim().toLowerCase() === normName
        );
        return { customer: saved, customers: data.customers };
      });
    },
    async deleteCustomer(id) {
      return enqueue(async () => {
        const data = await readDataUnsafe();
        const target = String(id || '').trim();
        data.customers = data.customers.filter((c) => String(c.id) !== target);
        await writeDataUnsafe(data);
        return { customers: data.customers };
      });
    },
    async close() {
      await queue;
    },
  };
}

function createPostgresStore(databaseUrl) {
  const { Pool } = require('pg');
  const isLocal = /localhost|127\.0\.0\.1/i.test(databaseUrl);
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });

  async function listQuotations() {
    const { rows } = await pool.query(`
      SELECT
        quote_no,
        quote_date,
        customer_details,
        customer_phone,
        note,
        items_json,
        total_items,
        total_qty,
        grand_total_paise,
        device_label,
        updated_at
      FROM qtn_quotations
    `);
    const list = rows.map((r) => ({
      quoteNo: String(r.quote_no),
      quoteDate: r.quote_date || '',
      customerDetails: r.customer_details || '',
      customerPhone: r.customer_phone || '',
      note: r.note || '',
      items: Array.isArray(r.items_json) ? r.items_json : [],
      totalItems: Number(r.total_items || 0),
      totalQty: Number(r.total_qty || 0),
      grandTotalPaise: Number(r.grand_total_paise || 0),
      deviceLabel: r.device_label || '',
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
    }));
    list.sort((a, b) => {
      const na = Number.parseInt(a.quoteNo, 10);
      const nb = Number.parseInt(b.quoteNo, 10);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });
    return list;
  }

  async function listDeletedQuotations() {
    const { rows } = await pool.query(`
      SELECT
        id,
        quote_no,
        quote_date,
        customer_details,
        customer_phone,
        note,
        items_json,
        total_items,
        total_qty,
        grand_total_paise,
        device_label,
        updated_at,
        deleted_at
      FROM qtn_deleted_quotations
      ORDER BY deleted_at DESC
      LIMIT 300
    `);
    return rows.map((r) => ({
      id: String(r.id),
      quoteNo: String(r.quote_no),
      quoteDate: r.quote_date || '',
      customerDetails: r.customer_details || '',
      customerPhone: r.customer_phone || '',
      note: r.note || '',
      items: Array.isArray(r.items_json) ? r.items_json : [],
      totalItems: Number(r.total_items || 0),
      totalQty: Number(r.total_qty || 0),
      grandTotalPaise: Number(r.grand_total_paise || 0),
      deviceLabel: r.device_label || '',
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
      deletedAt: r.deleted_at ? new Date(r.deleted_at).toISOString() : '',
    }));
  }

  async function listCustomers() {
    const { rows } = await pool.query(`
      SELECT id, name, address, phone, updated_at
      FROM qtn_customers
      ORDER BY LOWER(name) ASC
    `);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      address: r.address || '',
      phone: r.phone || '',
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
    }));
  }

  async function readMetaValue(key, client = pool) {
    const { rows } = await client.query(`SELECT value FROM qtn_meta WHERE key = $1`, [key]);
    return rows[0] ? String(rows[0].value) : '';
  }

  async function readLastQuoteNo(client = pool) {
    const raw = await readMetaValue('last_quote_no', client);
    const n = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }

  return {
    mode: 'postgres',
    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS qtn_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS qtn_quotations (
          quote_no TEXT PRIMARY KEY,
          quote_date TEXT NOT NULL DEFAULT '',
          customer_details TEXT NOT NULL DEFAULT '',
          customer_phone TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          total_items INTEGER NOT NULL DEFAULT 0,
          total_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
          grand_total_paise BIGINT NOT NULL DEFAULT 0,
          device_label TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS qtn_customers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          address TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS qtn_deleted_quotations (
          id TEXT PRIMARY KEY,
          quote_no TEXT NOT NULL,
          quote_date TEXT NOT NULL DEFAULT '',
          customer_details TEXT NOT NULL DEFAULT '',
          customer_phone TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          total_items INTEGER NOT NULL DEFAULT 0,
          total_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
          grand_total_paise BIGINT NOT NULL DEFAULT 0,
          device_label TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        INSERT INTO qtn_meta (key, value)
        VALUES ('last_quote_no', '0'), ('reset_epoch', '')
        ON CONFLICT (key) DO NOTHING;
      `);
    },
    async getSnapshot() {
      const [lastQuoteNo, resetEpoch, quotations, deletedQuotations, customers] = await Promise.all([
        readLastQuoteNo(),
        readMetaValue('reset_epoch'),
        listQuotations(),
        listDeletedQuotations(),
        listCustomers(),
      ]);
      return { lastQuoteNo, resetEpoch, quotations, deletedQuotations, customers };
    },
    async resetAll() {
      const resetEpoch = String(Date.now());
      await pool.query('TRUNCATE TABLE qtn_quotations, qtn_deleted_quotations, qtn_customers');
      await pool.query(
        `
        INSERT INTO qtn_meta (key, value)
        VALUES ('last_quote_no', '0'), ('reset_epoch', $1)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `,
        [resetEpoch]
      );
      return { lastQuoteNo: 0, resetEpoch, quotations: [], deletedQuotations: [], customers: [] };
    },
    async ensureMinCounter(minNo) {
      const parsedMin = Number.parseInt(String(minNo || 0), 10);
      if (!Number.isFinite(parsedMin) || parsedMin <= 0) {
        return { lastQuoteNo: await readLastQuoteNo() };
      }
      const { rows } = await pool.query(
        `
        INSERT INTO qtn_meta (key, value)
        VALUES ('last_quote_no', $1)
        ON CONFLICT (key) DO UPDATE
        SET value = GREATEST(qtn_meta.value::int, EXCLUDED.value::int)::text
        RETURNING value::int AS last_no
      `,
        [String(parsedMin)]
      );
      return { lastQuoteNo: Number(rows[0].last_no) };
    },
    async allocateNextQuoteNo() {
      const { rows } = await pool.query(`
        INSERT INTO qtn_meta (key, value)
        VALUES ('last_quote_no', '1')
        ON CONFLICT (key) DO UPDATE
        SET value = (qtn_meta.value::int + 1)::text
        RETURNING value::int AS next_no
      `);
      const next = Number(rows[0].next_no);
      return { quoteNo: String(next), lastQuoteNo: next };
    },
    async createCommittedQuotation(input) {
      const client = await pool.connect();
      let quoteNo;
      let nextNo;
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`
          INSERT INTO qtn_meta (key, value)
          VALUES ('last_quote_no', '1')
          ON CONFLICT (key) DO UPDATE
          SET value = (qtn_meta.value::int + 1)::text
          RETURNING value::int AS next_no
        `);
        nextNo = Number(rows[0].next_no);
        quoteNo = String(nextNo);
        const cleanItems = Calc.sanitizeItemsForSave(input && input.items);
        const totals = Calc.computeQuotationTotals(cleanItems);
        const deviceLabel = String((input && input.deviceLabel) || '').trim().slice(0, 40);
        const updatedAt = (input && input.updatedAt) || new Date().toISOString();

        await client.query(
          `
          INSERT INTO qtn_quotations (
            quote_no, quote_date, customer_details, customer_phone, note,
            items_json, total_items, total_qty, grand_total_paise, device_label, updated_at
          )
          VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)
          ON CONFLICT (quote_no) DO UPDATE SET
            quote_date = EXCLUDED.quote_date,
            customer_details = EXCLUDED.customer_details,
            customer_phone = EXCLUDED.customer_phone,
            note = EXCLUDED.note,
            items_json = EXCLUDED.items_json,
            total_items = EXCLUDED.total_items,
            total_qty = EXCLUDED.total_qty,
            grand_total_paise = EXCLUDED.grand_total_paise,
            device_label = EXCLUDED.device_label,
            updated_at = EXCLUDED.updated_at
        `,
          [
            quoteNo,
            String((input && input.quoteDate) || '').trim(),
            String((input && input.customerDetails) || '').trim(),
            String((input && input.customerPhone) || '').trim(),
            String((input && input.note) || '').trim(),
            JSON.stringify(cleanItems),
            totals.totalItems,
            totals.totalQty,
            totals.grandTotalPaise,
            deviceLabel,
            updatedAt,
          ]
        );
        const restoredId = String((input && input.restoredFromDeletedId) || '').trim();
        if (restoredId) {
          await client.query('DELETE FROM qtn_deleted_quotations WHERE id = $1', [restoredId]);
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      const [quotations, deletedQuotations, lastQuoteNo] = await Promise.all([
        listQuotations(),
        listDeletedQuotations(),
        readLastQuoteNo(),
      ]);
      const saved = quotations.find((q) => q.quoteNo === quoteNo);
      return { quotation: saved, quotations, deletedQuotations, lastQuoteNo };
    },
    async upsertQuotation(input) {
      const quoteNo = String((input && input.quoteNo) || '').trim();
      if (!quoteNo) throw new Error('quoteNo is required');
      const cleanItems = Calc.sanitizeItemsForSave(input.items);
      const totals = Calc.computeQuotationTotals(cleanItems);
      const deviceLabel = String((input && input.deviceLabel) || '').trim().slice(0, 40);
      const updatedAt = input.updatedAt || new Date().toISOString();

      await pool.query(
        `
        INSERT INTO qtn_quotations (
          quote_no, quote_date, customer_details, customer_phone, note,
          items_json, total_items, total_qty, grand_total_paise, device_label, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)
        ON CONFLICT (quote_no) DO UPDATE SET
          quote_date = EXCLUDED.quote_date,
          customer_details = EXCLUDED.customer_details,
          customer_phone = EXCLUDED.customer_phone,
          note = EXCLUDED.note,
          items_json = EXCLUDED.items_json,
          total_items = EXCLUDED.total_items,
          total_qty = EXCLUDED.total_qty,
          grand_total_paise = EXCLUDED.grand_total_paise,
          device_label = EXCLUDED.device_label,
          updated_at = EXCLUDED.updated_at
      `,
        [
          quoteNo,
          String(input.quoteDate || '').trim(),
          String(input.customerDetails || '').trim(),
          String(input.customerPhone || '').trim(),
          String(input.note || '').trim(),
          JSON.stringify(cleanItems),
          totals.totalItems,
          totals.totalQty,
          totals.grandTotalPaise,
          deviceLabel,
          updatedAt,
        ]
      );

      const numericNo = Number.parseInt(quoteNo, 10);
      if (Number.isFinite(numericNo) && numericNo > 0) {
        await this.ensureMinCounter(numericNo);
      }

      const restoredId = String((input && input.restoredFromDeletedId) || '').trim();
      if (restoredId) {
        await pool.query('DELETE FROM qtn_deleted_quotations WHERE id = $1', [restoredId]);
      }

      const [quotations, deletedQuotations, lastQuoteNo] = await Promise.all([
        listQuotations(),
        listDeletedQuotations(),
        readLastQuoteNo(),
      ]);
      const saved = quotations.find((q) => q.quoteNo === quoteNo);
      return { quotation: saved, quotations, deletedQuotations, lastQuoteNo };
    },
    async deleteQuotation(quoteNo) {
      const target = String(quoteNo || '').trim();
      const client = await pool.connect();
      let lastQuoteNo = 0;
      try {
        await client.query('BEGIN');
        await client.query(`SELECT value FROM qtn_meta WHERE key = 'last_quote_no' FOR UPDATE`);
        const curRes = await client.query('SELECT * FROM qtn_quotations WHERE quote_no = $1', [target]);
        if (curRes.rows.length > 0) {
          const row = curRes.rows[0];
          const delId = `del_${target}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          await client.query(
            `
            INSERT INTO qtn_deleted_quotations (
              id, quote_no, quote_date, customer_details, customer_phone, note,
              items_json, total_items, total_qty, grand_total_paise, device_label, updated_at, deleted_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, NOW())
          `,
            [
              delId,
              String(row.quote_no),
              row.quote_date || '',
              row.customer_details || '',
              row.customer_phone || '',
              row.note || '',
              JSON.stringify(Array.isArray(row.items_json) ? row.items_json : []),
              Number(row.total_items || 0),
              Number(row.total_qty || 0),
              Number(row.grand_total_paise || 0),
              row.device_label || '',
              row.updated_at || new Date(),
            ]
          );
        }
        await client.query('DELETE FROM qtn_quotations WHERE quote_no = $1', [target]);

        const remRes = await client.query('SELECT quote_no FROM qtn_quotations');
        lastQuoteNo = remRes.rows.reduce((mx, row) => {
          const n = Number.parseInt(String((row && row.quote_no) || 0), 10);
          return Number.isFinite(n) && n > mx ? n : mx;
        }, 0);
        await client.query(
          `
          INSERT INTO qtn_meta (key, value)
          VALUES ('last_quote_no', $1)
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        `,
          [String(lastQuoteNo)]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      const [quotations, deletedQuotations] = await Promise.all([listQuotations(), listDeletedQuotations()]);
      return { quotations, deletedQuotations, lastQuoteNo, deletedQuoteNo: target };
    },
    async permanentlyDeleteQuotations(ids = []) {
      const cleanIds = (Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean);
      if (cleanIds.length > 0) {
        await pool.query('DELETE FROM qtn_deleted_quotations WHERE id = ANY($1::text[])', [cleanIds]);
      }
      return { deletedQuotations: await listDeletedQuotations() };
    },
    async upsertCustomer(input) {
      const existing = await listCustomers();
      const updated = Calc.upsertCustomer(existing, input);
      const normName = String((input && input.name) || '').trim().toLowerCase();
      const saved = updated.find(
        (c) => (input && input.id && c.id === input.id) || String(c.name || '').trim().toLowerCase() === normName
      );
      if (saved) {
        await pool.query(
          `
          INSERT INTO qtn_customers (id, name, address, phone, updated_at)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            address = EXCLUDED.address,
            phone = EXCLUDED.phone,
            updated_at = EXCLUDED.updated_at
        `,
          [saved.id, saved.name, saved.address, saved.phone, saved.updatedAt]
        );
      }
      return { customer: saved, customers: await listCustomers() };
    },
    async deleteCustomer(id) {
      await pool.query('DELETE FROM qtn_customers WHERE id = $1', [String(id || '').trim()]);
      return { customers: await listCustomers() };
    },
    async close() {
      await pool.end();
    },
  };
}

function createStore({ dataFile = process.env.DATA_FILE || DEFAULT_DATA_FILE, databaseUrl = process.env.DATABASE_URL } = {}) {
  if (databaseUrl && String(databaseUrl).trim()) {
    return createPostgresStore(String(databaseUrl).trim());
  }
  return createJsonStore(dataFile);
}

module.exports = {
  createStore,
  DEFAULT_DATA_FILE,
};
