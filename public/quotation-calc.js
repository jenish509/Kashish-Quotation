(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuotationCalc = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function parseNonNegative(val) {
    const num = typeof val === 'number' ? val : Number(String(val ?? '').replace(/,/g, '').trim());
    if (!Number.isFinite(num) || num < 0) return 0;
    return num;
  }

  function computeItemTotalPaise(qty, price) {
    const q = parseNonNegative(qty);
    const p = parseNonNegative(price);
    return Math.round(q * p * 100);
  }

  function computeQuotationTotals(items = []) {
    let totalItems = 0;
    let totalQty = 0;
    let grandTotalPaise = 0;

    const lineTotalsPaise = items.map((item) => {
      const q = parseNonNegative(item && item.qty);
      const p = parseNonNegative(item && item.price);
      const linePaise = Math.round(q * p * 100);
      const hasName = Boolean(item && String(item.name || '').trim());
      if (hasName || linePaise > 0) {
        totalItems += 1;
        totalQty += q;
      }
      grandTotalPaise += linePaise;
      return linePaise;
    });

    return {
      totalItems,
      totalQty: Math.round(totalQty * 100) / 100,
      grandTotalPaise,
      lineTotalsPaise,
    };
  }

  function formatInr(paise) {
    const num = Number(paise || 0) / 100;
    return `₹${num.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  function formatDateDDMMYYYY(dateStr) {
    const raw = String(dateStr || '').trim();
    if (!raw) return '';
    const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) {
      return `${iso[3]}-${iso[2]}-${iso[1]}`;
    }
    return raw;
  }

  function buildWhatsAppQuotationText({
    shopName = 'Kashish Night Wear',
    quoteNo = '',
    quoteDate = '',
    customerDetails = '',
    items = [],
    note = '',
  } = {}) {
    const totals = computeQuotationTotals(items);
    const lines = [
      `*${shopName}*`,
      `*QUOTATION / ESTIMATE* _(Not an Official Bill)_`,
    ];

    if (quoteNo || quoteDate) {
      const formattedDate = formatDateDDMMYYYY(quoteDate);
      const meta = [quoteNo ? `No: ${quoteNo}` : '', formattedDate ? `Date: ${formattedDate}` : '']
        .filter(Boolean)
        .join(' | ');
      lines.push(meta);
    }

    const cust = String(customerDetails || '').trim();
    if (cust) {
      lines.push('', `*Customer:*`, cust);
    }

    lines.push('', `*Items:*`);
    let serial = 0;
    items.forEach((item, idx) => {
      const name = String((item && item.name) || '').trim();
      const q = parseNonNegative(item && item.qty);
      const p = parseNonNegative(item && item.price);
      const linePaise = totals.lineTotalsPaise[idx] || 0;
      if (!name && linePaise === 0) return;
      serial += 1;
      const pricePaise = Math.round(p * 100);
      lines.push(`${serial}. ${name || 'Item'} — ${q} × ${formatInr(pricePaise)} = *${formatInr(linePaise)}*`);
    });

    if (serial === 0) {
      lines.push('(No items entered)');
    }

    lines.push('', `*Grand Total: ${formatInr(totals.grandTotalPaise)}*`);

    const cleanNote = String(note || '').trim();
    if (cleanNote) {
      lines.push(`Note: ${cleanNote}`);
    }
    lines.push('_Quotation only — not an official tax invoice or bill._');

    return lines.join('\n');
  }

  function getNextQuoteNumber(storedCounter) {
    const saved = Number.parseInt(String(storedCounter || '').trim(), 10);
    const base = Number.isFinite(saved) && saved > 0 ? saved : 1;
    return String(base + 1);
  }

  function buildWhatsAppUrl(phone, text) {
    const digits = String(phone || '').replace(/\D/g, '');
    const target = digits ? (digits.length === 10 ? `91${digits}` : digits) : '';
    const encoded = encodeURIComponent(text || '');
    return target ? `https://wa.me/${target}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  }

  function sanitizeItemsForSave(items = []) {
    return (Array.isArray(items) ? items : [])
      .map((item) => ({
        name: String((item && item.name) || '').trim(),
        qty: String((item && item.qty) ?? '').trim(),
        price: String((item && item.price) ?? '').trim(),
      }))
      .filter((item) => item.name || parseNonNegative(item.price) > 0);
  }

  function upsertQuotationHistory(history = [], quotation = {}, maxEntries = 200) {
    const list = Array.isArray(history) ? history.slice() : [];
    const quoteNo = String(quotation.quoteNo || '').trim();
    if (!quoteNo) return list;

    const cleanItems = sanitizeItemsForSave(quotation.items);
    const totals = computeQuotationTotals(cleanItems);
    const entry = {
      quoteNo,
      quoteDate: String(quotation.quoteDate || '').trim(),
      customerDetails: String(quotation.customerDetails || '').trim(),
      customerPhone: String(quotation.customerPhone || '').trim(),
      note: String(quotation.note || '').trim(),
      items: cleanItems,
      totalItems: totals.totalItems,
      totalQty: totals.totalQty,
      grandTotalPaise: totals.grandTotalPaise,
      updatedAt: quotation.updatedAt || new Date().toISOString(),
    };

    const existingIdx = list.findIndex((q) => String(q && q.quoteNo) === quoteNo);
    if (existingIdx >= 0) {
      list[existingIdx] = entry;
    } else {
      list.unshift(entry);
    }

    list.sort((a, b) => {
      const na = Number.parseInt(String((a && a.quoteNo) || '0'), 10);
      const nb = Number.parseInt(String((b && b.quoteNo) || '0'), 10);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
        return nb - na;
      }
      return String((b && b.updatedAt) || '').localeCompare(String((a && a.updatedAt) || ''));
    });

    return list.slice(0, Math.max(1, maxEntries));
  }

  function filterQuotationHistory(history = [], query = '') {
    const q = String(query || '').trim().toLowerCase();
    const list = Array.isArray(history) ? history : [];
    if (!q) return list;
    return list.filter((entry) => {
      if (!entry) return false;
      if (String(entry.quoteNo || '').toLowerCase().includes(q)) return true;
      if (String(entry.quoteDate || '').toLowerCase().includes(q)) return true;
      if (String(entry.customerDetails || '').toLowerCase().includes(q)) return true;
      if (String(entry.customerPhone || '').toLowerCase().includes(q)) return true;
      return Array.isArray(entry.items) && entry.items.some((item) => String((item && item.name) || '').toLowerCase().includes(q));
    });
  }

  function formatCustomerBlock({ name = '', address = '' } = {}) {
    return [String(name || '').trim(), String(address || '').trim()].filter(Boolean).join('\n');
  }

  function parseCustomerBlock(customerDetails = '') {
    const lines = String(customerDetails || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) return { name: '', address: '' };
    return {
      name: lines[0],
      address: lines.slice(1).join('\n'),
    };
  }

  function upsertCustomer(customers = [], customer = {}) {
    const list = Array.isArray(customers) ? customers.slice() : [];
    const name = String(customer.name || '').trim();
    if (!name) return list;
    const address = String(customer.address || '').trim();
    const phone = String(customer.phone || '').trim();
    const normName = name.toLowerCase();

    const existingIdx = list.findIndex((c) => {
      if (!c) return false;
      if (customer.id && c.id === customer.id) return true;
      return String(c.name || '').trim().toLowerCase() === normName;
    });

    const record = {
      id: (existingIdx >= 0 && list[existingIdx].id) || customer.id || `cust_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      address,
      phone,
      updatedAt: customer.updatedAt || new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      list[existingIdx] = record;
    } else {
      list.push(record);
    }

    list.sort((a, b) => String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'en', { sensitivity: 'base' }));
    return list;
  }

  function filterCustomers(customers = [], query = '') {
    const q = String(query || '').trim().toLowerCase();
    const list = Array.isArray(customers) ? customers : [];
    if (!q) return list;
    return list.filter((c) => {
      if (!c) return false;
      return (
        String(c.name || '').toLowerCase().includes(q) ||
        String(c.address || '').toLowerCase().includes(q) ||
        String(c.phone || '').toLowerCase().includes(q)
      );
    });
  }

  function hasWrittenItem(items = []) {
    return Array.isArray(items) && items.some((i) => String((i && i.name) || '').trim().length > 0);
  }

  function deleteAndShiftQuotations(history = [], deletedQuoteNo = '') {
    const target = String(deletedQuoteNo || '').trim();
    const deletedNum = Number.parseInt(target, 10);
    const list = (Array.isArray(history) ? history : [])
      .filter((q) => q && String(q.quoteNo || '').trim() !== target)
      .map((q) => {
        const copy = { ...q };
        const qNum = Number.parseInt(String(copy.quoteNo || '').trim(), 10);
        if (Number.isFinite(deletedNum) && deletedNum > 0 && Number.isFinite(qNum) && qNum > deletedNum) {
          copy.quoteNo = String(qNum - 1);
        }
        return copy;
      });
    list.sort((a, b) => {
      const na = Number.parseInt(String((a && a.quoteNo) || '0'), 10);
      const nb = Number.parseInt(String((b && b.quoteNo) || '0'), 10);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
      return String((b && b.updatedAt) || '').localeCompare(String((a && a.updatedAt) || ''));
    });
    const lastQuoteNo = list.reduce((mx, q) => {
      const n = Number.parseInt(String((q && q.quoteNo) || 0), 10);
      return Number.isFinite(n) && n > mx ? n : mx;
    }, 0);
    return { quotations: list, lastQuoteNo };
  }

  return {
    parseNonNegative,
    computeItemTotalPaise,
    computeQuotationTotals,
    formatInr,
    formatDateDDMMYYYY,
    buildWhatsAppQuotationText,
    buildWhatsAppUrl,
    getNextQuoteNumber,
    sanitizeItemsForSave,
    upsertQuotationHistory,
    filterQuotationHistory,
    formatCustomerBlock,
    parseCustomerBlock,
    upsertCustomer,
    filterCustomers,
    hasWrittenItem,
    deleteAndShiftQuotations,
  };
});
