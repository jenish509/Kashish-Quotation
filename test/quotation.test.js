'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createQuotationServer } = require('../server');
const { buildPdfFromJpegPages } = require('../public/pdf-export');
const {
  computeItemTotalPaise,
  computeQuotationTotals,
  formatInr,
  formatDateDDMMYYYY,
  buildWhatsAppQuotationText,
  buildWhatsAppUrl,
  getNextQuoteNumber,
  upsertQuotationHistory,
  filterQuotationHistory,
  formatCustomerBlock,
  parseCustomerBlock,
  upsertCustomer,
  filterCustomers,
  matchCustomerSuggestions,
  hasWrittenItem,
} = require('../public/quotation-calc');

test('computes per-item totals and grand total accurately in paise', () => {
  assert.equal(computeItemTotalPaise(3, 450), 135000);
  assert.equal(computeItemTotalPaise(1.5, 199.5), 29925);
  assert.equal(computeItemTotalPaise('', 500), 0);
  assert.equal(computeItemTotalPaise(-2, 500), 0);

  const summary = computeQuotationTotals([
    { name: 'Cotton Nighty', qty: '2', price: '499.50' },
    { name: 'Kurti Set', qty: '3', price: '850' },
    { name: '', qty: '1', price: '' },
  ]);

  assert.equal(summary.totalItems, 2);
  assert.equal(summary.totalQty, 5);
  assert.deepEqual(summary.lineTotalsPaise, [99900, 255000, 0]);
  assert.equal(summary.grandTotalPaise, 354900);
  assert.equal(formatInr(summary.grandTotalPaise), '₹3,549.00');
});

test('formats WhatsApp quotation text marked as Quotation Only (not an official bill)', () => {
  const msg = buildWhatsAppQuotationText({
    shopName: 'KN',
    quoteNo: 'QTN-101',
    quoteDate: '2026-12-25',
    customerDetails: 'Ramesh Bhai\nMain Market, Surat',
    items: [
      { name: 'Night Suit L', qty: 4, price: 350 },
      { name: 'Printed Gown', qty: 2, price: 600 },
    ],
    note: 'Valid for 5 days',
  });

  assert.ok(msg.includes('KN'));
  assert.ok(msg.includes('Date: 25-12-2026'));
  assert.equal(formatDateDDMMYYYY('2026-12-25'), '25-12-2026');
  assert.equal(formatDateDDMMYYYY('25-12-2026'), '25-12-2026');
  assert.ok(msg.includes('QUOTATION / ESTIMATE'));
  assert.ok(msg.includes('Not an Official Bill'));
  assert.ok(msg.includes('1. Night Suit L — 4 × ₹350.00 = *₹1,400.00*'));
  assert.ok(msg.includes('2. Printed Gown — 2 × ₹600.00 = *₹1,200.00*'));
  assert.ok(msg.includes('*Grand Total: ₹2,600.00*'));
  assert.ok(msg.includes('not an official tax invoice or bill'));

  const url10 = buildWhatsAppUrl('9876543210', msg);
  assert.ok(url10.startsWith('https://wa.me/919876543210?text='));
  const urlBlank = buildWhatsAppUrl('', msg);
  assert.ok(urlBlank.startsWith('https://wa.me/?text='));
});

test('increments quotation number sequentially 1 -> 2 -> 3 -> 4', () => {
  assert.equal(getNextQuoteNumber(1), '2');
  assert.equal(getNextQuoteNumber(2), '3');
  assert.equal(getNextQuoteNumber(3), '4');
});

test('static quotation server serves index.html, styles.css, app.js, and quotation-calc.js', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kashish-qtn-static-'));
  const server = createQuotationServer({ dataFile: path.join(tempDir, 'db.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    for (const p of ['/', '/styles.css', '/app.js', '/quotation-calc.js', '/pdf-export.js', '/manifest.json', '/icon.svg']) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
    }
    const pdfBlob = buildPdfFromJpegPages([{ width: 100, height: 140, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) }]);
    assert.equal(pdfBlob.type, 'application/pdf');
    const pdfText = await pdfBlob.text();
    assert.ok(pdfText.startsWith('%PDF-1.4'));
    assert.ok(pdfText.includes('/MediaBox [0 0 419.53 595.28]'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('upserts and filters saved quotation history without losing numeric order', () => {
  let history = [];
  history = upsertQuotationHistory(history, {
    quoteNo: '9',
    quoteDate: '2026-12-24',
    customerDetails: 'Jenish Garments\nRing Road, Surat',
    customerPhone: '9876543210',
    items: [
      { name: 'Heram Nighty', qty: '10', price: '250' },
      { name: '', qty: '1', price: '' },
    ],
  });
  history = upsertQuotationHistory(history, {
    quoteNo: '10',
    quoteDate: '2026-12-25',
    customerDetails: 'Asha Collection\nAhmedabad',
    items: [{ name: 'Cotton Gown', qty: '5', price: '400' }],
  });
  // Update quote 9 with new qty
  history = upsertQuotationHistory(history, {
    quoteNo: '9',
    quoteDate: '2026-12-24',
    customerDetails: 'Jenish Garments\nRing Road, Surat',
    customerPhone: '9876543210',
    items: [{ name: 'Heram Nighty', qty: '12', price: '250' }],
  });

  assert.equal(history.length, 2);
  assert.equal(history[0].quoteNo, '10');
  assert.equal(history[1].quoteNo, '9');
  assert.equal(history[1].items.length, 1);
  assert.equal(history[1].grandTotalPaise, 300000);

  assert.equal(filterQuotationHistory(history, 'jenish').length, 1);
  assert.equal(filterQuotationHistory(history, 'cotton gown')[0].quoteNo, '10');
  assert.equal(filterQuotationHistory(history, '9').length, 1);
});

test('manages customer directory upsert, search, and block formatting', () => {
  let customers = [];
  customers = upsertCustomer(customers, {
    name: 'Ramesh Textile',
    address: 'Shop 12, Surat',
    phone: '9876500001',
  });
  customers = upsertCustomer(customers, {
    name: 'Anand Store',
    address: 'Main Bazaar, Rajkot',
    phone: '9876500002',
  });
  customers = upsertCustomer(customers, {
    name: 'Ramesh Textile',
    address: 'Shop 14, Surat',
    phone: '9876500001',
  });

  assert.equal(customers.length, 2);
  assert.equal(customers[0].name, 'Anand Store');
  assert.equal(customers[1].address, 'Shop 14, Surat');
  assert.equal(filterCustomers(customers, 'rajkot').length, 1);
  assert.equal(filterCustomers(customers, '9876500001')[0].name, 'Ramesh Textile');

  const block = formatCustomerBlock({ name: 'Ramesh Textile', address: 'Shop 14, Surat' });
  assert.equal(block, 'Ramesh Textile\nShop 14, Surat');
  assert.deepEqual(parseCustomerBlock(block), { name: 'Ramesh Textile', address: 'Shop 14, Surat' });
});

test('multi-device API allocates unique sequential quotation numbers and syncs quotations & customers', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kashish-qtn-api-'));
  const server = createQuotationServer({ dataFile: path.join(tempDir, 'db.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    // Bootstrap existing laptop counter at 10
    const bootRes = await fetch(`${base}/api/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minCounter: 10, quotations: [], customers: [] }),
    });
    assert.equal(bootRes.status, 200);
    const bootData = await bootRes.json();
    assert.equal(bootData.lastQuoteNo, 10);

    // 5 devices request new quotation numbers simultaneously
    const allocs = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${base}/api/counter/next`, { method: 'POST', body: '{}' }).then((r) => r.json())
      )
    );
    const allocatedNos = allocs.map((a) => a.quoteNo).sort((a, b) => Number(a) - Number(b));
    assert.deepEqual(allocatedNos, ['11', '12', '13', '14', '15']);

    // Save quotation from Phone 1 & customer from Phone 2
    const saveQ = await fetch(`${base}/api/quotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteNo: '11',
        quoteDate: '2026-12-25',
        customerDetails: 'Jenish Garments\nSurat',
        customerPhone: '9876543210',
        deviceLabel: 'Papa Phone',
        items: [{ name: 'Heram', qty: '10', price: '250' }],
      }),
    }).then((r) => r.json());
    assert.equal(saveQ.quotation.quoteNo, '11');
    assert.equal(saveQ.quotation.deviceLabel, 'Papa Phone');
    assert.equal(saveQ.quotation.grandTotalPaise, 250000);

    const saveC = await fetch(`${base}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Jenish Garments', address: 'Surat', phone: '9876543210' }),
    }).then((r) => r.json());
    assert.equal(saveC.customers.length, 1);

    const syncRes = await fetch(`${base}/api/sync`).then((r) => r.json());
    assert.equal(syncRes.lastQuoteNo, 15);
    assert.equal(syncRes.quotations.length, 1);
    assert.equal(syncRes.customers.length, 1);

    const netInfo = await fetch(`${base}/api/network-info`).then((r) => r.json());
    assert.equal(netInfo.mode, 'local-json');
    assert.ok(Array.isArray(netInfo.urls));

    const resetRes = await fetch(`${base}/api/reset`, { method: 'POST', body: '{}' }).then((r) => r.json());
    assert.equal(resetRes.lastQuoteNo, 0);
    assert.equal(resetRes.quotations.length, 0);
    assert.equal(resetRes.customers.length, 0);
    assert.ok(Boolean(resetRes.resetEpoch));

    // Stale client without matching resetEpoch cannot push minCounter=18 back up
    const staleBoot = await fetch(`${base}/api/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minCounter: 18, quotations: [{ quoteNo: '18', items: [{ name: 'Old', qty: '1', price: '10' }] }] }),
    }).then((r) => r.json());
    assert.equal(staleBoot.resetRequired, true);
    assert.equal(staleBoot.lastQuoteNo, 0);
    assert.equal(staleBoot.quotations.length, 0);

    const nextAfterReset = await fetch(`${base}/api/counter/next`, { method: 'POST', body: '{}' }).then((r) => r.json());
    assert.equal(nextAfterReset.quoteNo, '1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('POST /api/quotations/create and Draft /api/quotations allocate numbers sequentially only on commit', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kashish-qtn-draft-'));
  const server = createQuotationServer({ dataFile: path.join(tempDir, 'db.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    const initialSync = await fetch(`${base}/api/sync`).then((r) => r.json());
    assert.equal(initialSync.lastQuoteNo, 0);
    assert.equal(initialSync.quotations.length, 0);

    // First commit via /api/quotations/create assigns #1
    const firstRes = await fetch(`${base}/api/quotations/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteDate: '2026-12-26',
        customerDetails: 'Asha Wear\nSurat',
        items: [{ name: 'Gown', qty: '5', price: '200' }],
      }),
    }).then((r) => r.json());
    assert.equal(firstRes.quotation.quoteNo, '1');
    assert.equal(firstRes.lastQuoteNo, 1);

    // Commit via /api/quotations with quoteNo: 'Draft' assigns #2
    const secondRes = await fetch(`${base}/api/quotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteNo: 'Draft',
        quoteDate: '2026-12-26',
        customerDetails: 'Meera Tex\nAhmedabad',
        items: [{ name: 'Kurti', qty: '4', price: '300' }],
      }),
    }).then((r) => r.json());
    assert.equal(secondRes.quotation.quoteNo, '2');
    assert.equal(secondRes.lastQuoteNo, 2);

    // Updating existing #1 must not increment lastQuoteNo
    const updateFirst = await fetch(`${base}/api/quotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteNo: '1',
        quoteDate: '2026-12-26',
        customerDetails: 'Asha Wear\nSurat',
        items: [{ name: 'Gown', qty: '6', price: '200' }],
      }),
    }).then((r) => r.json());
    assert.equal(updateFirst.quotation.quoteNo, '1');
    assert.equal(updateFirst.lastQuoteNo, 2);

    // Concurrent creates get unique #3, #4, #5
    const concurrent = await Promise.all(
      [1, 2, 3].map((idx) =>
        fetch(`${base}/api/quotations/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            quoteDate: '2026-12-26',
            customerDetails: `Buyer ${idx}`,
            items: [{ name: 'Item', qty: '1', price: '100' }],
          }),
        }).then((r) => r.json())
      )
    );
    const assigned = concurrent.map((r) => r.quotation.quoteNo).sort((a, b) => Number(a) - Number(b));
    assert.deepEqual(assigned, ['3', '4', '5']);

    const finalSync = await fetch(`${base}/api/sync`).then((r) => r.json());
    assert.equal(finalSync.lastQuoteNo, 5);
    assert.equal(finalSync.quotations.length, 5);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('hasWrittenItem requires at least one item name before auto-save can trigger', () => {
  assert.equal(hasWrittenItem([]), false);
  assert.equal(
    hasWrittenItem([
      { name: '', qty: '0', price: '' },
      { name: '   ', qty: '5', price: '100' },
    ]),
    false
  );
  assert.equal(
    hasWrittenItem([
      { name: '', qty: '0', price: '' },
      { name: 'Cotton Gown', qty: '0', price: '' },
    ]),
    true
  );
});

test('deleting the latest saved quotation rolls back counter while deleting from between keeps remaining numbers unchanged', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kashish-qtn-delete-'));
  const server = createQuotationServer({ dataFile: path.join(tempDir, 'db.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    // Create quotations #1 through #10
    for (let i = 1; i <= 10; i += 1) {
      const res = await fetch(`${base}/api/quotations/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quoteDate: '2026-12-26',
          customerDetails: `Customer ${i}`,
          items: [{ name: `Item ${i}`, qty: '1', price: '100' }],
        }),
      }).then((r) => r.json());
      assert.equal(res.quotation.quoteNo, String(i));
    }

    // Delete #5 from between: #6..#10 keep their original numbers, counter stays at 10,
    // and #5 moves into deletedQuotations
    const del5 = await fetch(`${base}/api/quotations/5`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(del5.lastQuoteNo, 10);
    assert.equal(del5.quotations.length, 9);
    assert.equal(del5.deletedQuotations.length, 1);
    assert.equal(del5.deletedQuotations[0].quoteNo, '5');
    assert.deepEqual(
      del5.quotations.map((q) => q.quoteNo).sort((a, b) => Number(a) - Number(b)),
      ['1', '2', '3', '4', '6', '7', '8', '9', '10']
    );

    // Delete latest (#10): counter rolls back to 9 so next quotation starts from #10
    const del10 = await fetch(`${base}/api/quotations/10`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(del10.lastQuoteNo, 9);
    assert.equal(del10.deletedQuotations.length, 2);

    // Sync includes deletedQuotations
    const syncAfterDel = await fetch(`${base}/api/sync`).then((r) => r.json());
    assert.equal(syncAfterDel.deletedQuotations.length, 2);

    // Permanently delete single deleted entry (#10)
    const del10Id = del10.deletedQuotations.find((d) => d.quoteNo === '10').id;
    const permSingle = await fetch(`${base}/api/deleted-quotations/${encodeURIComponent(del10Id)}`, {
      method: 'DELETE',
    }).then((r) => r.json());
    assert.equal(permSingle.deletedQuotations.length, 1);
    assert.equal(permSingle.deletedQuotations[0].quoteNo, '5');

    // Permanently delete remaining deleted entry via delete-bulk
    const permBulk = await fetch(`${base}/api/deleted-quotations/delete-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: permSingle.deletedQuotations.map((d) => d.id) }),
    }).then((r) => r.json());
    assert.equal(permBulk.deletedQuotations.length, 0);

    const recreate10 = await fetch(`${base}/api/quotations/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteDate: '2026-12-26',
        customerDetails: 'Reuse Deleted 10',
        items: [{ name: 'Gown', qty: '2', price: '250' }],
      }),
    }).then((r) => r.json());
    assert.equal(recreate10.quotation.quoteNo, '10');
    assert.equal(recreate10.lastQuoteNo, 10);

    // Restoring/editing a deleted quotation removes it from deletedQuotations so it never appears in both lists
    const del9 = await fetch(`${base}/api/quotations/9`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(del9.deletedQuotations.length, 1);
    const del9Entry = del9.deletedQuotations[0];
    const restored9 = await fetch(`${base}/api/quotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteNo: '9',
        quoteDate: '2027-01-02',
        customerDetails: del9Entry.customerDetails,
        items: [...del9Entry.items, { name: 'Added Today Item', qty: '3', price: '400' }],
        restoredFromDeletedId: del9Entry.id,
      }),
    }).then((r) => r.json());
    assert.equal(restored9.deletedQuotations.length, 0);
    const active9 = restored9.quotations.find((q) => q.quoteNo === '9');
    assert.ok(active9);
    assert.equal(active9.quoteDate, '2027-01-02');
    assert.equal(active9.items.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('matchCustomerSuggestions prioritizes initial prefix matches for customer autocomplete', () => {
  const customers = [
    { id: '1', name: 'Asha Textiles', address: 'Ramesh Market', phone: '9000000001' },
    { id: '2', name: 'Ramesh Garments', address: 'Ring Road', phone: '9876543210' },
    { id: '3', name: 'Rajkot Fashion', address: 'Station Road', phone: '9111111111' },
  ];
  const matches = matchCustomerSuggestions(customers, 'ram');
  assert.equal(matches.length, 2);
  assert.equal(matches[0].name, 'Ramesh Garments');
  assert.equal(matches[1].name, 'Asha Textiles');
  assert.deepEqual(matchCustomerSuggestions(customers, ''), []);
});

test('GET /api/app-version returns app version metadata and deterministic web bundle hash', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kashish-qtn-ver-'));
  const server = createQuotationServer({ dataFile: path.join(tempDir, 'db.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ver = await fetch(`${base}/api/app-version`).then((r) => r.json());
    assert.ok(Number.isInteger(ver.versionCode) && ver.versionCode >= 1);
    assert.ok(typeof ver.versionName === 'string' && ver.versionName.length > 0);
    assert.match(ver.webVersion, /^[0-9a-f]{16}$/);
    assert.ok(Array.isArray(ver.webFiles) && ver.webFiles.includes('app.js'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
