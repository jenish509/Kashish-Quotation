'use strict';

(function () {
  const Calc = window.QuotationCalc;
  const STORAGE_KEY = 'kashish_quotation_draft_v2';
  const COUNTER_KEY = 'kashish_quotation_counter_v1';
  const HISTORY_KEY = 'kashish_quotation_history_v1';
  const DELETED_HISTORY_KEY = 'kashish_quotation_deleted_v1';
  const CUSTOMERS_KEY = 'kashish_quotation_customers_v1';
  const DEVICE_LABEL_KEY = 'kashish_device_label_v1';
  const PENDING_QUOTES_KEY = 'kashish_pending_quotes_v1';
  const PENDING_DELETES_KEY = 'kashish_pending_deletes_v1';
  const PENDING_PERM_DELETES_KEY = 'kashish_pending_perm_deletes_v1';
  const PENDING_CUSTOMERS_KEY = 'kashish_pending_customers_v1';
  const RESET_EPOCH_KEY = 'kashish_reset_epoch_v1';
  const CLOUD_FALLBACK_URL = 'https://kashish-quotation.onrender.com';

  const el = (id) => document.getElementById(id);

  let editingHistoryMode = false;
  let stashedDraft = null;
  let activePreviewQuote = null;
  let activePreviewIsDeleted = false;
  let currentView = 'dashboard';
  let lastKnownQuoteNo = 0;
  let syncOnline = false;
  let syncConnecting = false;
  let runtimeApiBaseOverride = '';
  let activeSyncPromise = null;
  let serverMode = 'local-json';
  let eventSource = null;
  let autoSaveTimer = null;
  let autoSaveState = 'idle';
  let activeSavePromise = null;
  let saveDirtyAfterInFlight = false;
  let activeDeletePromise = null;

  function todayDateString() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getSavedCounter() {
    try {
      const n = Number.parseInt(localStorage.getItem(COUNTER_KEY) || '', 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    } catch {
      return 0;
    }
  }

  function setSavedCounter(num) {
    try {
      localStorage.setItem(COUNTER_KEY, String(num));
    } catch {
      // ignore
    }
  }

  function createEmptyItem() {
    return { name: '', qty: '0', price: '' };
  }

  function getDeviceLabel() {
    try {
      const saved = localStorage.getItem(DEVICE_LABEL_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {
      // ignore
    }
    return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '') ? 'Phone' : 'Laptop';
  }

  function setDeviceLabel(label) {
    try {
      localStorage.setItem(DEVICE_LABEL_KEY, String(label || '').trim());
    } catch {
      // ignore
    }
  }

  function createBlankDraftState() {
    return {
      quoteNo: 'Draft',
      quoteDate: todayDateString(),
      customerDetails: '',
      customerPhone: '',
      note: '',
      items: [createEmptyItem(), createEmptyItem(), createEmptyItem()],
    };
  }

  function loadDraft() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0 && hasQuoteContent(parsed)) {
          parsed.quoteNo = String(parsed.quoteNo || 'Draft');
          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
    return createBlankDraftState();
  }

  const state = loadDraft();

  function loadJsonList(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveJsonList(key, list) {
    try {
      localStorage.setItem(key, JSON.stringify(list));
    } catch {
      // ignore storage quota errors
    }
  }

  let historyList = loadJsonList(HISTORY_KEY);
  let deletedList = loadJsonList(DELETED_HISTORY_KEY);
  let customersList = loadJsonList(CUSTOMERS_KEY);
  let selectedDeletedIds = new Set();

  function saveDraft() {
    if (editingHistoryMode) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
  }

  function updateCountsAndStatus(totalFilled = 0, totalQty = 0, formattedGrand = '₹0.00') {
    const histCountEl = el('historyCount');
    if (histCountEl) histCountEl.textContent = String(historyList.length);
    const custCountEl = el('customerCount');
    if (custCountEl) custCountEl.textContent = String(customersList.length);

    const fitBadge = el('a5FitBadge');
    if (fitBadge) {
      if (totalFilled <= 28) {
        fitBadge.textContent = `A5 Page 1: ${totalFilled} / 28 items`;
        fitBadge.className = 'fit-badge fit-ok';
      } else {
        fitBadge.textContent = `Multi-page A5: ${totalFilled} items (28/page)`;
        fitBadge.className = 'fit-badge fit-warn';
      }
    }

    const stripQty = el('stripQty');
    if (stripQty) stripQty.textContent = String(totalQty);
    const stripTotal = el('stripGrandTotal');
    if (stripTotal) stripTotal.textContent = formattedGrand;

    const editBadge = el('editModeBadge');
    const editText = el('editModeText');
    if (editBadge && editText) {
      editBadge.classList.toggle('hidden', !editingHistoryMode);
      if (editingHistoryMode) {
        editText.textContent = `Editing Saved Quotation #${state.quoteNo}`;
      }
    }

    const syncBadge = el('syncStatusBadge');
    const dashSyncBadge = el('dashSyncBadge');
    const syncDot = el('syncDot');
    const modalStatus = el('deviceModalStatus');
    const modalMode = el('deviceStorageMode');
    const pendingQ = loadJsonList(PENDING_QUOTES_KEY);
    const pendingD = loadJsonList(PENDING_DELETES_KEY);
    const pendingC = loadJsonList(PENDING_CUSTOMERS_KEY);
    const pendingCount = pendingQ.length + pendingD.length + pendingC.length;

    if (syncDot) {
      syncDot.classList.toggle('offline', !syncOnline);
    }
    const netAvailable = isDeviceNetworkOnline();
    const badgeText = syncOnline
      ? pendingCount > 0
        ? `🟢 Syncing (${pendingCount})...`
        : '🟢 Multi-Device Synced'
      : syncConnecting && netAvailable
        ? '🟡 Connecting...'
        : !netAvailable
          ? pendingCount > 0
            ? `🔴 No Internet (${pendingCount} queued)`
            : '🔴 No Internet'
          : pendingCount > 0
            ? `🟡 Offline (${pendingCount} queued)`
            : '🟡 Offline (Local)';
    const badgeClass = syncOnline ? 'sync-badge sync-online' : 'sync-badge sync-offline';
    if (syncBadge) {
      syncBadge.textContent = badgeText;
      syncBadge.className = badgeClass;
    }
    if (dashSyncBadge) {
      dashSyncBadge.textContent = badgeText;
      dashSyncBadge.className = badgeClass;
    }
    updateAutoSaveBadge();
    if (modalStatus) {
      modalStatus.textContent = syncOnline ? '🟢 Connected & Synced' : '🟡 Offline (Saves locally and syncs later)';
    }
    if (modalMode) {
      modalMode.textContent = serverMode === 'postgres' ? 'Neon Cloud Postgres (Anywhere)' : 'Shared Shop Wi-Fi Server';
    }

    const effectiveLast = Math.max(
      lastKnownQuoteNo,
      getSavedCounter(),
      historyList.reduce((mx, h) => {
        const n = Number.parseInt(String((h && h.quoteNo) || 0), 10);
        return Number.isFinite(n) && n > mx ? n : mx;
      }, 0)
    );
    const dashNext = el('dashNextQuoteNo');
    if (dashNext) dashNext.textContent = `#${effectiveLast + 1}`;
    const dashQuotes = el('dashTotalQuotes');
    if (dashQuotes) dashQuotes.textContent = String(historyList.length);
    const dashCusts = el('dashTotalCustomers');
    if (dashCusts) dashCusts.textContent = String(customersList.length);
    const delCountEl = el('deletedCount');
    if (delCountEl) delCountEl.textContent = String(deletedList.length);

    const draftBanner = el('dashDraftBanner');
    const draftMeta = el('dashDraftMeta');
    if (draftBanner && draftMeta) {
      const showDraft = !editingHistoryMode && state.quoteNo === 'Draft' && hasQuoteContent(state);
      draftBanner.classList.toggle('hidden', !showDraft);
      if (showDraft) {
        const dt = Calc.computeQuotationTotals(state.items);
        const custLabel = Calc.parseCustomerBlock(state.customerDetails).name || 'No customer name';
        draftMeta.textContent = `${custLabel} · ${dt.totalItems} items · ${Calc.formatInr(dt.grandTotalPaise)}`;
      }
    }
  }

  function refreshCountsFromCurrentState() {
    const totals = Calc.computeQuotationTotals(state.items);
    updateCountsAndStatus(totals.totalItems, totals.totalQty, Calc.formatInr(totals.grandTotalPaise));
  }

  function showToast(msg) {
    const t = el('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  function updateSummaryOnly() {
    const totals = Calc.computeQuotationTotals(state.items);
    const formattedGrand = Calc.formatInr(totals.grandTotalPaise);
    el('tfootQtyCount').textContent = String(totals.totalQty);
    el('tfootGrandTotal').textContent = formattedGrand;

    const rows = el('itemsBody').querySelectorAll('tr');
    let filledCount = 0;
    const totalFilled = state.items.reduce((acc, item, idx) => {
      const linePaise = totals.lineTotalsPaise[idx] || 0;
      const filled = Boolean(String(item.name || '').trim() || linePaise > 0);
      return acc + (filled ? 1 : 0);
    }, 0);

    rows.forEach((tr, idx) => {
      const item = state.items[idx] || {};
      const linePaise = totals.lineTotalsPaise[idx] || 0;
      const isEmpty = !String(item.name || '').trim() && linePaise === 0;
      tr.classList.toggle('empty-row', isEmpty);
      tr.classList.remove('page-break-after-28');
      if (!isEmpty) {
        filledCount += 1;
        if (filledCount === 28 && totalFilled > 28) {
          tr.classList.add('page-break-after-28');
        }
      }
      const srCell = tr.querySelector('.col-sr');
      if (srCell) srCell.textContent = isEmpty ? String(idx + 1) : String(filledCount);
      const nameMirror = tr.querySelector('.print-name-text');
      if (nameMirror) nameMirror.textContent = String(item.name || '');
      const qtyMirror = tr.querySelector('.print-qty-text');
      if (qtyMirror) qtyMirror.textContent = String(item.qty ?? '');
      const priceMirror = tr.querySelector('.print-price-text');
      if (priceMirror) priceMirror.textContent = String(item.price ?? '');
      const span = tr.querySelector('.row-total-text');
      if (span) span.textContent = Calc.formatInr(linePaise);
    });

    updateCountsAndStatus(totalFilled, totals.totalQty, formattedGrand);
    renderPrintPages();
  }

  function renderPrintPages() {
    const root = el('printPagesRoot');
    if (!root) return;
    root.innerHTML = '';

    const totals = Calc.computeQuotationTotals(state.items);
    const filledRows = [];
    let serial = 0;
    state.items.forEach((item, idx) => {
      const name = String((item && item.name) || '').trim();
      const linePaise = totals.lineTotalsPaise[idx] || 0;
      if (!name && linePaise === 0) return;
      serial += 1;
      const qty = Calc.parseNonNegative(item && item.qty);
      const rawPrice = String((item && item.price) ?? '').trim();
      filledRows.push({
        sr: String(serial),
        name: name || 'Item',
        qty: String(qty),
        price: rawPrice || String(Calc.parseNonNegative(item && item.price)),
        total: Calc.formatInr(linePaise),
      });
    });

    const pagesRows = [];
    if (filledRows.length === 0) {
      pagesRows.push([]);
    } else {
      for (let i = 0; i < filledRows.length; i += 28) {
        pagesRows.push(filledRows.slice(i, i + 28));
      }
    }

    const totalPages = pagesRows.length;
    const formattedDate = Calc.formatDateDDMMYYYY(state.quoteDate || todayDateString());
    const customerText = String(state.customerDetails || '').trim() || '—';
    const noteText = String(state.note || '').trim();

    pagesRows.forEach((chunk, pageIdx) => {
      const pageNum = pageIdx + 1;
      const isLastPage = pageNum === totalPages;

      const article = document.createElement('article');
      article.className = 'quote-sheet print-page';

      // Header
      const header = document.createElement('div');
      header.className = 'quote-header';

      const left = document.createElement('div');
      const badge = document.createElement('div');
      badge.className = 'estimate-badge';
      badge.textContent = 'QUOTATION / ESTIMATE ONLY · NOT AN OFFICIAL BILL';
      const title = document.createElement('h2');
      title.className = 'shop-title';
      title.textContent = 'KN';
      left.appendChild(badge);
      left.appendChild(title);

      const meta = document.createElement('div');
      meta.className = 'quote-meta';

      const noField = document.createElement('div');
      noField.className = 'meta-field';
      const noLabel = document.createElement('span');
      noLabel.textContent = 'Quotation No.';
      const noVal = document.createElement('div');
      noVal.className = 'meta-readonly';
      noVal.textContent = String(state.quoteNo || '1');
      noField.appendChild(noLabel);
      noField.appendChild(noVal);

      const dateField = document.createElement('div');
      dateField.className = 'meta-field';
      const dateLabel = document.createElement('span');
      dateLabel.textContent = 'Date';
      const dateVal = document.createElement('div');
      dateVal.className = 'print-date-text';
      dateVal.textContent = formattedDate;
      const pageVal = document.createElement('div');
      pageVal.className = 'print-page-number';
      pageVal.textContent = `Page ${pageNum} of ${totalPages}`;
      dateField.appendChild(dateLabel);
      dateField.appendChild(dateVal);
      dateField.appendChild(pageVal);

      meta.appendChild(noField);
      meta.appendChild(dateField);
      header.appendChild(left);
      header.appendChild(meta);
      article.appendChild(header);

      // Customer on Page 1
      if (pageIdx === 0) {
        const custSection = document.createElement('section');
        custSection.className = 'customer-section';
        const custGrid = document.createElement('div');
        custGrid.className = 'customer-grid';
        const custField = document.createElement('div');
        custField.className = 'field';
        const custSpan = document.createElement('span');
        custSpan.textContent = 'Customer Name & Address';
        const custBody = document.createElement('div');
        custBody.className = 'print-only-block';
        custBody.textContent = customerText;
        custField.appendChild(custSpan);
        custField.appendChild(custBody);
        custGrid.appendChild(custField);
        custSection.appendChild(custGrid);
        article.appendChild(custSection);
      }

      // Items table
      const itemsSection = document.createElement('section');
      itemsSection.className = 'items-section';
      const tableWrap = document.createElement('div');
      tableWrap.className = 'table-wrap';
      const table = document.createElement('table');
      table.className = 'items-table';

      const thead = document.createElement('thead');
      thead.innerHTML = `
        <tr>
          <th class="col-sr">Sr. No.</th>
          <th class="col-name">Item Name</th>
          <th class="col-qty">Quantity</th>
          <th class="col-price">Price (₹)</th>
          <th class="col-total">Total (₹)</th>
        </tr>
      `;
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      if (chunk.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 5;
        td.textContent = 'No items entered';
        tr.appendChild(td);
        tbody.appendChild(tr);
      } else {
        chunk.forEach((row) => {
          const tr = document.createElement('tr');

          const tdSr = document.createElement('td');
          tdSr.className = 'col-sr';
          tdSr.textContent = row.sr;

          const tdName = document.createElement('td');
          tdName.className = 'col-name';
          const sName = document.createElement('span');
          sName.className = 'print-cell-text print-name-text';
          sName.textContent = row.name;
          tdName.appendChild(sName);

          const tdQty = document.createElement('td');
          tdQty.className = 'col-qty';
          const sQty = document.createElement('span');
          sQty.className = 'print-cell-text print-num-text';
          sQty.textContent = row.qty;
          tdQty.appendChild(sQty);

          const tdPrice = document.createElement('td');
          tdPrice.className = 'col-price';
          const sPrice = document.createElement('span');
          sPrice.className = 'print-cell-text print-num-text';
          sPrice.textContent = row.price;
          tdPrice.appendChild(sPrice);

          const tdTotal = document.createElement('td');
          tdTotal.className = 'col-total';
          const sTotal = document.createElement('span');
          sTotal.className = 'row-total-text';
          sTotal.textContent = row.total;
          tdTotal.appendChild(sTotal);

          tr.appendChild(tdSr);
          tr.appendChild(tdName);
          tr.appendChild(tdQty);
          tr.appendChild(tdPrice);
          tr.appendChild(tdTotal);
          tbody.appendChild(tr);
        });
      }
      table.appendChild(tbody);

      // Print Total Quantity & Grand Total ONLY at the very end after a 2-line gap, in bold
      if (isLastPage) {
        const tfoot = document.createElement('tfoot');
        tfoot.className = 'items-tfoot';

        const gapTr = document.createElement('tr');
        gapTr.className = 'grand-total-gap';
        gapTr.setAttribute('aria-hidden', 'true');
        const gapTd = document.createElement('td');
        gapTd.colSpan = 5;
        gapTr.appendChild(gapTd);
        tfoot.appendChild(gapTr);

        const ftr = document.createElement('tr');
        ftr.className = 'grand-total-row';

        const tdLabel = document.createElement('td');
        tdLabel.colSpan = 2;
        tdLabel.className = 'tfoot-label';
        const strongLabel = document.createElement('strong');
        strongLabel.textContent = 'Grand Total';
        tdLabel.appendChild(strongLabel);

        const tdQtyTotal = document.createElement('td');
        tdQtyTotal.className = 'num-cell';
        const strongQty = document.createElement('strong');
        strongQty.textContent = String(totals.totalQty);
        tdQtyTotal.appendChild(strongQty);

        const tdBlank = document.createElement('td');

        const tdGrand = document.createElement('td');
        tdGrand.className = 'col-total';
        const strongGrand = document.createElement('strong');
        strongGrand.textContent = Calc.formatInr(totals.grandTotalPaise);
        tdGrand.appendChild(strongGrand);

        ftr.appendChild(tdLabel);
        ftr.appendChild(tdQtyTotal);
        ftr.appendChild(tdBlank);
        ftr.appendChild(tdGrand);
        tfoot.appendChild(ftr);
        table.appendChild(tfoot);
      }

      tableWrap.appendChild(table);
      itemsSection.appendChild(tableWrap);
      article.appendChild(itemsSection);

      if (isLastPage) {
        const summary = document.createElement('section');
        summary.className = 'summary-section';
        const notesBox = document.createElement('div');
        notesBox.className = 'notes-box';

        if (noteText) {
          const noteWrap = document.createElement('div');
          noteWrap.className = 'field';
          const noteLabel = document.createElement('span');
          noteLabel.textContent = 'Notes / Validity (optional)';
          const noteBody = document.createElement('div');
          noteBody.className = 'print-only-block';
          noteBody.textContent = noteText;
          noteWrap.appendChild(noteLabel);
          noteWrap.appendChild(noteBody);
          notesBox.appendChild(noteWrap);
        }

        const disc = document.createElement('p');
        disc.className = 'disclaimer';
        disc.innerHTML = '<strong>Disclaimer:</strong> This document is a <strong>Quotation / Rough Estimate only</strong> and is <strong>not</strong> an official tax invoice or legal bill.';
        notesBox.appendChild(disc);
        summary.appendChild(notesBox);
        article.appendChild(summary);
      }

      root.appendChild(article);
    });
  }

  function renderItems({ focusIndex = null } = {}) {
    const tbody = el('itemsBody');
    tbody.innerHTML = '';

    state.items.forEach((item, index) => {
      const tr = document.createElement('tr');

      // 1. Serial No.
      const tdSr = document.createElement('td');
      tdSr.className = 'col-sr';
      tdSr.textContent = String(index + 1);

      // 2. Item Name
      const tdName = document.createElement('td');
      tdName.className = 'col-name';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'no-print';
      nameInput.placeholder = 'Enter item name';
      nameInput.value = item.name;
      nameInput.setAttribute('aria-label', `Item ${index + 1} name`);
      nameInput.addEventListener('input', (e) => {
        state.items[index].name = e.target.value;
        markDraftEdited();
        updateSummaryOnly();
      });
      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          qtyInput.focus();
          qtyInput.select();
        }
      });
      const nameMirror = document.createElement('span');
      nameMirror.className = 'print-cell-text print-name-text';
      nameMirror.textContent = String(item.name || '');
      tdName.appendChild(nameInput);
      tdName.appendChild(nameMirror);

      // 3. Quantity
      const tdQty = document.createElement('td');
      tdQty.className = 'col-qty';
      const qtyInput = document.createElement('input');
      qtyInput.type = 'number';
      qtyInput.step = 'any';
      qtyInput.min = '0';
      qtyInput.className = 'num-input no-print';
      qtyInput.placeholder = '0';
      qtyInput.value = item.qty;
      qtyInput.setAttribute('aria-label', `Item ${index + 1} quantity`);
      qtyInput.addEventListener('focus', () => qtyInput.select());
      qtyInput.addEventListener('input', (e) => {
        state.items[index].qty = e.target.value;
        markDraftEdited();
        updateSummaryOnly();
      });
      qtyInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          priceInput.focus();
          priceInput.select();
        }
      });
      const qtyMirror = document.createElement('span');
      qtyMirror.className = 'print-cell-text print-num-text print-qty-text';
      qtyMirror.textContent = String(item.qty ?? '');
      tdQty.appendChild(qtyInput);
      tdQty.appendChild(qtyMirror);

      // 4. Price
      const tdPrice = document.createElement('td');
      tdPrice.className = 'col-price';
      const priceInput = document.createElement('input');
      priceInput.type = 'number';
      priceInput.step = '0.01';
      priceInput.min = '0';
      priceInput.className = 'num-input no-print';
      priceInput.placeholder = '0.00';
      priceInput.value = item.price;
      priceInput.setAttribute('aria-label', `Item ${index + 1} price`);
      priceInput.addEventListener('input', (e) => {
        state.items[index].price = e.target.value;
        markDraftEdited();
        updateSummaryOnly();
      });
      priceInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (index === state.items.length - 1) {
            addItemRow();
          } else {
            const nextName = tbody.querySelectorAll('tr')[index + 1]?.querySelector('.col-name input');
            if (nextName) nextName.focus();
          }
        }
      });
      const priceMirror = document.createElement('span');
      priceMirror.className = 'print-cell-text print-num-text print-price-text';
      priceMirror.textContent = String(item.price ?? '');
      tdPrice.appendChild(priceInput);
      tdPrice.appendChild(priceMirror);

      // 5. Row Total
      const tdTotal = document.createElement('td');
      tdTotal.className = 'col-total';
      const totalSpan = document.createElement('span');
      totalSpan.className = 'row-total-text';
      totalSpan.textContent = Calc.formatInr(Calc.computeItemTotalPaise(item.qty, item.price));
      tdTotal.appendChild(totalSpan);

      // 6. Remove Button
      const tdAction = document.createElement('td');
      tdAction.className = 'col-action no-print';
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-remove';
      removeBtn.textContent = '✕';
      removeBtn.title = 'Remove item';
      removeBtn.setAttribute('aria-label', `Remove item ${index + 1}`);
      removeBtn.addEventListener('click', () => {
        if (state.items.length === 1) {
          state.items[0] = createEmptyItem();
        } else {
          state.items.splice(index, 1);
        }
        markDraftEdited();
        renderItems();
      });
      tdAction.appendChild(removeBtn);

      tr.appendChild(tdSr);
      tr.appendChild(tdName);
      tr.appendChild(tdQty);
      tr.appendChild(tdPrice);
      tr.appendChild(tdTotal);
      tr.appendChild(tdAction);
      tbody.appendChild(tr);

      if (focusIndex === index) {
        setTimeout(() => nameInput.focus(), 20);
      }
    });

    updateSummaryOnly();
  }

  function addItemRow() {
    state.items.push(createEmptyItem());
    saveDraft();
    renderItems({ focusIndex: state.items.length - 1 });
  }

  function syncPrintMirrors() {
    el('datePrintMirror').textContent = Calc.formatDateDDMMYYYY(state.quoteDate || todayDateString());
    el('customerPrintMirror').textContent = state.customerDetails.trim() || '—';
    const noteText = String(state.note || '').trim();
    el('notePrintMirror').textContent = noteText;
    el('noteFieldWrap').classList.toggle('note-empty', !noteText);
    renderPrintPages();
  }

  function hasQuoteContent(q = state) {
    return (
      String(q.customerDetails || '').trim().length > 0 ||
      (Array.isArray(q.items) && q.items.some((i) => String((i && i.name) || '').trim() || Calc.parseNonNegative(i && i.price) > 0))
    );
  }

  function isDeviceNetworkOnline() {
    if (window.AndroidApp && typeof window.AndroidApp.isNetworkAvailable === 'function') {
      try {
        return Boolean(window.AndroidApp.isNetworkAvailable());
      } catch {
        // fall back to navigator.onLine
      }
    }
    return navigator.onLine !== false;
  }

  function getConfiguredApiBase() {
    if (
      window.location.hostname === 'appassets.androidplatform.net' &&
      window.AndroidApp &&
      typeof window.AndroidApp.getServerUrl === 'function'
    ) {
      return String(window.AndroidApp.getServerUrl() || '').replace(/\/+$/, '');
    }
    return '';
  }

  function getApiBase() {
    if (runtimeApiBaseOverride) return runtimeApiBaseOverride;
    return getConfiguredApiBase();
  }

  function isPrivateLanUrl(url) {
    return /^http:\/\/(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|localhost|127\.0\.0\.1)/i.test(String(url || ''));
  }

  async function resolveWorkingApiBase() {
    const configured = getConfiguredApiBase();
    if (!configured || !isPrivateLanUrl(configured)) {
      runtimeApiBaseOverride = '';
      return configured;
    }
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
      try {
        const res = await fetch(`${configured}/api/health`, {
          method: 'GET',
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (res.ok) {
          runtimeApiBaseOverride = '';
          return configured;
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      // LAN server unreachable (e.g. on mobile data or shop PC asleep), fail over to cloud
    }
    const cloudBase =
      window.AndroidApp && typeof window.AndroidApp.getCloudFallbackUrl === 'function'
        ? String(window.AndroidApp.getCloudFallbackUrl() || CLOUD_FALLBACK_URL).replace(/\/+$/, '')
        : CLOUD_FALLBACK_URL;
    runtimeApiBaseOverride = cloudBase;
    return cloudBase;
  }

  async function apiJson(url, options = {}) {
    const { timeoutMs = 20000, ...fetchOpts } = options;
    const fullUrl = url.startsWith('/') ? `${getApiBase()}${url}` : url;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(fullUrl, {
        ...fetchOpts,
        signal: ctrl ? ctrl.signal : fetchOpts.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(fetchOpts.headers || {}),
        },
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const body = await res.json();
          if (body && body.error) msg = body.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      return res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }


  async function syncQuotationToServer(entry) {
    try {
      const payload = { ...entry, deviceLabel: getDeviceLabel() };
      const data = await apiJson('/api/quotations', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      syncOnline = true;
      if (Array.isArray(data.quotations)) {
        historyList = data.quotations;
        saveJsonList(HISTORY_KEY, historyList);
      }
      if (Array.isArray(data.deletedQuotations)) {
        deletedList = data.deletedQuotations;
        saveJsonList(DELETED_HISTORY_KEY, deletedList);
      }
      if (data.lastQuoteNo) {
        setSavedCounter(Math.max(getSavedCounter(), Number(data.lastQuoteNo)));
      }
      refreshCountsFromCurrentState();
      return true;
    } catch {
      syncOnline = false;
      const pending = loadJsonList(PENDING_QUOTES_KEY).filter((p) => String(p.quoteNo) !== String(entry.quoteNo));
      pending.push({ ...entry, deviceLabel: getDeviceLabel() });
      saveJsonList(PENDING_QUOTES_KEY, pending);
      refreshCountsFromCurrentState();
      return false;
    }
  }

  async function syncCustomerToServer(customer) {
    try {
      const data = await apiJson('/api/customers', {
        method: 'POST',
        body: JSON.stringify(customer),
      });
      syncOnline = true;
      if (Array.isArray(data.customers)) {
        customersList = data.customers;
        saveJsonList(CUSTOMERS_KEY, customersList);
      }
      refreshCountsFromCurrentState();
      return true;
    } catch {
      syncOnline = false;
      const pending = loadJsonList(PENDING_CUSTOMERS_KEY);
      pending.push(customer);
      saveJsonList(PENDING_CUSTOMERS_KEY, pending);
      refreshCountsFromCurrentState();
      return false;
    }
  }

  async function flushPendingSyncQueue() {
    const pendingDeletes = loadJsonList(PENDING_DELETES_KEY);
    if (pendingDeletes.length > 0) {
      const remainingDel = [];
      for (const delNo of pendingDeletes) {
        try {
          await apiJson(`/api/quotations/${encodeURIComponent(String(delNo))}`, { method: 'DELETE' });
        } catch {
          remainingDel.push(delNo);
        }
      }
      saveJsonList(PENDING_DELETES_KEY, remainingDel);
    }

    const pendingPermDeletes = loadJsonList(PENDING_PERM_DELETES_KEY);
    if (pendingPermDeletes.length > 0) {
      try {
        await apiJson('/api/deleted-quotations/delete-bulk', {
          method: 'POST',
          body: JSON.stringify({ ids: pendingPermDeletes }),
        });
        saveJsonList(PENDING_PERM_DELETES_KEY, []);
      } catch {
        // retry on next sync
      }
    }

    const pendingQuotes = loadJsonList(PENDING_QUOTES_KEY);
    if (pendingQuotes.length > 0) {
      const remaining = [];
      for (const q of pendingQuotes) {
        try {
          if (q.needsServerQuoteNo || String(q.quoteNo || '').toLowerCase() === 'draft') {
            const payload = { ...q };
            delete payload.needsServerQuoteNo;
            delete payload.quoteNo;
            const res = await apiJson('/api/quotations/create', { method: 'POST', body: JSON.stringify(payload) });
            if (
              res &&
              res.quotation &&
              res.quotation.quoteNo &&
              String(state.quoteNo || '').toLowerCase() === 'draft' &&
              Calc.hasWrittenItem(state.items)
            ) {
              state.quoteNo = String(res.quotation.quoteNo);
              if (el('quoteNoDisplay')) el('quoteNoDisplay').textContent = state.quoteNo;
              autoSaveState = 'saved';
              saveDraft();
              renderPrintPages();
            }
          } else {
            await apiJson('/api/quotations', { method: 'POST', body: JSON.stringify(q) });
          }
        } catch {
          remaining.push(q);
        }
      }
      saveJsonList(PENDING_QUOTES_KEY, remaining);
    }

    const pendingCustomers = loadJsonList(PENDING_CUSTOMERS_KEY);
    if (pendingCustomers.length > 0) {
      const remainingCust = [];
      for (const c of pendingCustomers) {
        try {
          await apiJson('/api/customers', { method: 'POST', body: JSON.stringify(c) });
        } catch {
          remainingCust.push(c);
        }
      }
      saveJsonList(PENDING_CUSTOMERS_KEY, remainingCust);
    }
  }

  async function autoSaveCustomerFromQuotation(customerDetails, customerPhone) {
    const parsed = Calc.parseCustomerBlock(customerDetails);
    const cleanName = String(parsed.name || '').trim();
    if (!cleanName || cleanName.toLowerCase() === 'walk-in customer') return;
    const cleanAddr = String(parsed.address || '').trim();
    const cleanPhone = String(customerPhone || '').trim();

    const existing = customersList.find(
      (c) => String((c && c.name) || '').trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (
      existing &&
      (!cleanAddr || String(existing.address || '').trim() === cleanAddr) &&
      (!cleanPhone || String(existing.phone || '').trim() === cleanPhone)
    ) {
      return;
    }

    const mergedRecord = {
      id: existing && existing.id ? existing.id : undefined,
      name: cleanName,
      address: cleanAddr || (existing ? existing.address : ''),
      phone: cleanPhone || (existing ? existing.phone : ''),
    };
    customersList = Calc.upsertCustomer(customersList, mergedRecord);
    saveJsonList(CUSTOMERS_KEY, customersList);
    const saved = customersList.find(
      (c) =>
        (mergedRecord.id && c.id === mergedRecord.id) ||
        String((c && c.name) || '').trim().toLowerCase() === cleanName.toLowerCase()
    );
    refreshCountsFromCurrentState();
    if (saved) {
      await syncCustomerToServer(saved);
    }
  }

  async function performSingleSave({ showFeedback = false, keepalive = false } = {}) {
    const isNewDraft = !state.quoteNo || String(state.quoteNo).toLowerCase() === 'draft';
    const snapshot = {
      quoteNo: isNewDraft ? 'Draft' : String(state.quoteNo),
      quoteDate: state.quoteDate,
      customerDetails: state.customerDetails,
      customerPhone: state.customerPhone,
      note: state.note,
      items: state.items,
      deviceLabel: getDeviceLabel(),
    };

    autoSaveState = 'saving';
    updateAutoSaveBadge();

    try {
      const endpoint = isNewDraft ? '/api/quotations/create' : '/api/quotations';
      const data = await apiJson(endpoint, {
        method: 'POST',
        keepalive,
        body: JSON.stringify(snapshot),
      });
      syncOnline = true;
      if (data.quotation && data.quotation.quoteNo) {
        state.quoteNo = String(data.quotation.quoteNo);
        el('quoteNoDisplay').textContent = state.quoteNo;
        renderPrintPages();
        saveDraft();
      }
      if (Array.isArray(data.quotations)) {
        historyList = data.quotations;
        saveJsonList(HISTORY_KEY, historyList);
      }
      if (Array.isArray(data.deletedQuotations)) {
        deletedList = data.deletedQuotations;
        saveJsonList(DELETED_HISTORY_KEY, deletedList);
      }
      if (data.lastQuoteNo) {
        lastKnownQuoteNo = Math.max(lastKnownQuoteNo, Number(data.lastQuoteNo));
        setSavedCounter(lastKnownQuoteNo);
      }
      autoSaveState = 'saved';
      refreshCountsFromCurrentState();
      refreshVisibleQuotationLists();
      autoSaveCustomerFromQuotation(snapshot.customerDetails, snapshot.customerPhone).catch(() => {});
      if (showFeedback) showToast(`Saved Quotation #${state.quoteNo}`);
      return true;
    } catch {
      syncOnline = false;
      if (isNewDraft) {
        snapshot.needsServerQuoteNo = true;
      } else {
        historyList = Calc.upsertQuotationHistory(historyList, snapshot);
        saveJsonList(HISTORY_KEY, historyList);
      }
      const pending = loadJsonList(PENDING_QUOTES_KEY).filter((p) => String(p.quoteNo) !== String(snapshot.quoteNo));
      pending.push(snapshot);
      saveJsonList(PENDING_QUOTES_KEY, pending);
      autoSaveState = 'offline';
      refreshCountsFromCurrentState();
      refreshVisibleQuotationLists();
      autoSaveCustomerFromQuotation(snapshot.customerDetails, snapshot.customerPhone).catch(() => {});
      if (showFeedback) {
        showToast(isNewDraft ? 'Offline — queued (Quotation No. will assign on sync)' : `Saved Quotation #${state.quoteNo} offline`);
      }
      return true;
    }
  }

  function updateAutoSaveBadge() {
    const badge = el('autoSaveBadge');
    if (!badge) return;
    const isDraft = !state.quoteNo || String(state.quoteNo).toLowerCase() === 'draft';
    const hasItem = Calc.hasWrittenItem(state.items);

    if (!hasItem) {
      badge.textContent = isDraft ? 'Auto-save: Add 1+ item' : `Saved #${state.quoteNo} (needs 1+ item to update)`;
      badge.className = 'autosave-badge autosave-idle';
      return;
    }
    if (autoSaveState === 'saving' || autoSaveState === 'pending') {
      badge.textContent = '⏳ Auto-saving...';
      badge.className = 'autosave-badge autosave-saving';
      return;
    }
    if (!isDraft && (autoSaveState === 'saved' || autoSaveState === 'idle')) {
      badge.textContent = syncOnline ? `✓ Auto-saved #${state.quoteNo}` : `💾 Auto-saved #${state.quoteNo} (offline)`;
      badge.className = syncOnline ? 'autosave-badge autosave-saved' : 'autosave-badge autosave-offline';
      return;
    }
    if (autoSaveState === 'offline') {
      badge.textContent = '💾 Auto-saved offline (queued)';
      badge.className = 'autosave-badge autosave-offline';
      return;
    }
    badge.textContent = '⏳ Auto-saving...';
    badge.className = 'autosave-badge autosave-saving';
  }

  function scheduleAutoSave() {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    if (!Calc.hasWrittenItem(state.items)) {
      autoSaveState = 'idle';
      updateAutoSaveBadge();
      return;
    }
    autoSaveState = 'pending';
    updateAutoSaveBadge();
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = null;
      saveCurrentToHistory({ showFeedback: false, isAuto: true });
    }, 600);
  }

  function markDraftEdited() {
    saveDraft();
    scheduleAutoSave();
  }

  async function flushPendingAutoSave({ keepalive = false } = {}) {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
      if (Calc.hasWrittenItem(state.items)) {
        return saveCurrentToHistory({ showFeedback: false, isAuto: true, keepalive });
      }
    }
    if (activeSavePromise) {
      return activeSavePromise;
    }
    return true;
  }

  async function saveCurrentToHistory({ showFeedback = false, isAuto = false, keepalive = false } = {}) {
    const canSave = isAuto ? Calc.hasWrittenItem(state.items) : hasQuoteContent(state);
    if (!canSave) {
      if (showFeedback) showToast('Add customer details or at least 1 item before saving');
      return false;
    }

    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }

    if (activeSavePromise) {
      saveDirtyAfterInFlight = true;
      return activeSavePromise;
    }

    activeSavePromise = (async () => {
      let ok = true;
      let feedbackPending = showFeedback;
      do {
        saveDirtyAfterInFlight = false;
        const stillCanSave = isAuto ? Calc.hasWrittenItem(state.items) : hasQuoteContent(state);
        if (!stillCanSave) break;
        ok = await performSingleSave({ showFeedback: feedbackPending, keepalive });
        feedbackPending = false;
      } while (saveDirtyAfterInFlight && Calc.hasWrittenItem(state.items));
      return ok;
    })();

    try {
      return await activeSavePromise;
    } finally {
      activeSavePromise = null;
    }
  }

  function applyStateToForm(targetState, { focusIndex = null } = {}) {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    state.quoteNo = String(targetState.quoteNo || getSavedCounter());
    state.quoteDate = targetState.quoteDate || todayDateString();
    state.customerDetails = targetState.customerDetails || '';
    state.customerPhone = targetState.customerPhone || '';
    state.note = targetState.note || '';
    const items = Array.isArray(targetState.items) && targetState.items.length > 0
      ? targetState.items.map((i) => ({
          name: String((i && i.name) || ''),
          qty: String((i && i.qty) ?? '0'),
          price: String((i && i.price) ?? ''),
        }))
      : [createEmptyItem(), createEmptyItem(), createEmptyItem()];
    state.items = items;
    autoSaveState = state.quoteNo && String(state.quoteNo).toLowerCase() !== 'draft' ? 'saved' : 'idle';

    el('quoteNoDisplay').textContent = state.quoteNo;
    el('quoteDate').value = state.quoteDate;
    el('customerDetails').value = state.customerDetails;
    el('customerPhone').value = state.customerPhone;
    el('quoteNote').value = state.note;
    syncPrintMirrors();
    renderItems({ focusIndex });
    updateAutoSaveBadge();
  }

  function bindHeaderFields() {
    el('quoteNoDisplay').textContent = state.quoteNo;
    el('quoteDate').value = state.quoteDate || todayDateString();
    el('customerDetails').value = state.customerDetails || '';
    el('customerPhone').value = state.customerPhone || '';
    el('quoteNote').value = state.note || '';
    syncPrintMirrors();

    let activeSuggestMatches = [];
    let activeSuggestIndex = -1;

    function hideCustomerSuggestions() {
      const box = el('customerSuggestBox');
      if (!box) return;
      box.classList.add('hidden');
      box.innerHTML = '';
      activeSuggestMatches = [];
      activeSuggestIndex = -1;
    }

    function applySuggestedCustomer(cust) {
      if (!cust) return;
      state.customerDetails = Calc.formatCustomerBlock(cust);
      if (cust.phone) state.customerPhone = cust.phone;
      el('customerDetails').value = state.customerDetails;
      el('customerPhone').value = state.customerPhone;
      syncPrintMirrors();
      markDraftEdited();
      hideCustomerSuggestions();
      showToast(`Filled customer: ${cust.name}`);
    }

    function updateSuggestHighlight() {
      const box = el('customerSuggestBox');
      if (!box) return;
      const buttons = box.querySelectorAll('.suggest-item');
      buttons.forEach((btn, idx) => {
        btn.classList.toggle('active', idx === activeSuggestIndex);
      });
    }

    function renderCustomerSuggestions() {
      const box = el('customerSuggestBox');
      const inputEl = el('customerDetails');
      if (!box || !inputEl) return;
      const rawVal = String(inputEl.value || '');
      const firstNewline = rawVal.indexOf('\n');
      const caret = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : rawVal.length;
      if (firstNewline >= 0 && caret > firstNewline) {
        hideCustomerSuggestions();
        return;
      }
      const query = rawVal.split(/\r?\n/)[0].trim();
      if (!query || customersList.length === 0) {
        hideCustomerSuggestions();
        return;
      }
      const matches = Calc.matchCustomerSuggestions(customersList, query, 6);
      const exactBlock = matches.length === 1 && Calc.formatCustomerBlock(matches[0]) === rawVal.trim();
      if (matches.length === 0 || exactBlock) {
        hideCustomerSuggestions();
        return;
      }
      activeSuggestMatches = matches;
      activeSuggestIndex = 0;
      box.innerHTML = '';
      matches.forEach((cust, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = idx === 0 ? 'suggest-item active' : 'suggest-item';
        const title = document.createElement('strong');
        title.textContent = cust.name;
        const sub = document.createElement('span');
        sub.textContent = [cust.address.replace(/\r?\n/g, ', '), cust.phone].filter(Boolean).join(' · ');
        btn.appendChild(title);
        if (sub.textContent) btn.appendChild(sub);
        btn.addEventListener('mouseenter', () => {
          activeSuggestIndex = idx;
          updateSuggestHighlight();
        });
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          applySuggestedCustomer(cust);
        });
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          applySuggestedCustomer(cust);
        });
        box.appendChild(btn);
      });
      box.classList.remove('hidden');
    }

    el('quoteDate').addEventListener('input', (e) => {
      state.quoteDate = e.target.value;
      syncPrintMirrors();
      markDraftEdited();
    });
    el('customerDetails').addEventListener('input', (e) => {
      state.customerDetails = e.target.value;
      syncPrintMirrors();
      markDraftEdited();
      renderCustomerSuggestions();
    });
    el('customerDetails').addEventListener('keydown', (e) => {
      const box = el('customerSuggestBox');
      const isOpen = box && !box.classList.contains('hidden') && activeSuggestMatches.length > 0;
      if (!isOpen) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeSuggestIndex = (activeSuggestIndex + 1) % activeSuggestMatches.length;
        updateSuggestHighlight();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeSuggestIndex = (activeSuggestIndex - 1 + activeSuggestMatches.length) % activeSuggestMatches.length;
        updateSuggestHighlight();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        const chosen = activeSuggestMatches[activeSuggestIndex >= 0 ? activeSuggestIndex : 0];
        if (chosen) {
          e.preventDefault();
          applySuggestedCustomer(chosen);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        hideCustomerSuggestions();
      }
    });
    el('customerDetails').addEventListener('focus', renderCustomerSuggestions);
    el('customerDetails').addEventListener('blur', () => {
      setTimeout(hideCustomerSuggestions, 180);
    });
    el('customerPhone').addEventListener('input', (e) => {
      state.customerPhone = e.target.value;
      markDraftEdited();
    });
    el('quoteNote').addEventListener('input', (e) => {
      state.note = e.target.value;
      syncPrintMirrors();
      markDraftEdited();
    });

    el('btnAddItem').addEventListener('click', addItemRow);

    function openPreviewModal(sourceQuote = state, { isDeleted = false } = {}) {
      const target = sourceQuote && sourceQuote.items ? sourceQuote : state;
      activePreviewQuote = target;
      activePreviewIsDeleted = Boolean(isDeleted);
      const totals = Calc.computeQuotationTotals(target.items);
      const container = el('previewContent');
      container.innerHTML = '';

      const header = document.createElement('div');
      header.className = 'preview-header';
      const left = document.createElement('div');
      const badge = document.createElement('div');
      badge.className = 'estimate-badge';
      badge.textContent = 'QUOTATION / ESTIMATE ONLY · NOT AN OFFICIAL BILL';
      const title = document.createElement('h2');
      title.className = 'shop-title';
      title.textContent = 'KN';
      left.appendChild(badge);
      left.appendChild(title);

      const right = document.createElement('div');
      right.style.textAlign = 'right';
      const qNoLine = document.createElement('div');
      qNoLine.innerHTML = '<strong>Quotation No:</strong> ';
      qNoLine.appendChild(document.createTextNode(target.quoteNo));
      const qDateLine = document.createElement('div');
      qDateLine.innerHTML = '<strong>Date:</strong> ';
      qDateLine.appendChild(document.createTextNode(Calc.formatDateDDMMYYYY(target.quoteDate || todayDateString())));
      const previewPages = Math.max(1, Math.ceil((totals.totalItems || 0) / 28));
      const qPageLine = document.createElement('div');
      qPageLine.style.fontSize = '0.85rem';
      qPageLine.style.fontWeight = '700';
      qPageLine.style.color = '#1e3a8a';
      qPageLine.textContent = `Page 1 of ${previewPages}`;
      right.appendChild(qNoLine);
      right.appendChild(qDateLine);
      right.appendChild(qPageLine);

      header.appendChild(left);
      header.appendChild(right);
      container.appendChild(header);

      const custText = String(target.customerDetails || '').trim();
      if (custText) {
        const custBox = document.createElement('div');
        custBox.className = 'preview-customer';
        const custLabel = document.createElement('strong');
        custLabel.textContent = 'Customer:\n';
        custBox.appendChild(custLabel);
        custBox.appendChild(document.createTextNode(custText));
        container.appendChild(custBox);
      }

      const table = document.createElement('table');
      table.className = 'preview-table';
      table.innerHTML = `
        <thead>
          <tr>
            <th>Sr. No.</th>
            <th>Item Name</th>
            <th class="num">Qty</th>
            <th class="num">Price (₹)</th>
            <th class="num">Total (₹)</th>
          </tr>
        </thead>
      `;
      const tbody = document.createElement('tbody');
      let serial = 0;
      target.items.forEach((item, idx) => {
        const name = String(item.name || '').trim();
        const linePaise = totals.lineTotalsPaise[idx] || 0;
        if (!name && linePaise === 0) return;
        serial += 1;
        const tr = document.createElement('tr');
        const qty = Calc.parseNonNegative(item.qty);
        const pricePaise = Math.round(Calc.parseNonNegative(item.price) * 100);
        [
          { text: String(serial), cls: '' },
          { text: name || 'Item', cls: '' },
          { text: String(qty), cls: 'num' },
          { text: Calc.formatInr(pricePaise), cls: 'num' },
          { text: Calc.formatInr(linePaise), cls: 'num' },
        ].forEach((cell) => {
          const td = document.createElement('td');
          if (cell.cls) td.className = cell.cls;
          td.textContent = cell.text;
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      if (serial === 0) {
        const emptyTr = document.createElement('tr');
        const emptyTd = document.createElement('td');
        emptyTd.colSpan = 5;
        emptyTd.textContent = 'No items entered yet.';
        emptyTr.appendChild(emptyTd);
        tbody.appendChild(emptyTr);
      }
      table.appendChild(tbody);

      const tfoot = document.createElement('tfoot');
      const footTr = document.createElement('tr');
      const tdLabel = document.createElement('td');
      tdLabel.colSpan = 2;
      tdLabel.textContent = 'Grand Total';
      const tdFootQty = document.createElement('td');
      tdFootQty.className = 'num';
      tdFootQty.textContent = String(totals.totalQty);
      const tdFootBlank = document.createElement('td');
      tdFootBlank.textContent = '';
      const tdFootGrand = document.createElement('td');
      tdFootGrand.className = 'num';
      tdFootGrand.textContent = Calc.formatInr(totals.grandTotalPaise);
      footTr.appendChild(tdLabel);
      footTr.appendChild(tdFootQty);
      footTr.appendChild(tdFootBlank);
      footTr.appendChild(tdFootGrand);
      tfoot.appendChild(footTr);
      table.appendChild(tfoot);

      container.appendChild(table);

      if (target.note && target.note.trim()) {
        const noteP = document.createElement('p');
        noteP.style.margin = '4px 0 10px';
        noteP.textContent = `Note: ${target.note.trim()}`;
        container.appendChild(noteP);
      }

      const disc = document.createElement('p');
      disc.className = 'disclaimer';
      disc.textContent = 'Disclaimer: This document is a Quotation / Rough Estimate only and is NOT an official tax invoice or legal bill.';
      container.appendChild(disc);

      el('previewModal').classList.remove('hidden');
    }

    async function showDashboard() {
      if (currentView === 'editor' && Calc.hasWrittenItem(state.items)) {
        await flushPendingAutoSave();
      }
      currentView = 'dashboard';
      el('dashboardView')?.classList.remove('hidden');
      el('editorView')?.classList.add('hidden');
      el('editorTopActions')?.classList.add('hidden');
      el('btnDashboard')?.classList.add('hidden');
      refreshCountsFromCurrentState();
      refreshVisibleQuotationLists();
    }

    function showEditor({ focusIndex = null, focusCustomer = false } = {}) {
      currentView = 'editor';
      el('dashboardView')?.classList.add('hidden');
      el('editorView')?.classList.remove('hidden');
      el('editorTopActions')?.classList.remove('hidden');
      el('btnDashboard')?.classList.remove('hidden');
      updateAutoSaveBadge();
      if (!window.AndroidApp && typeof window.history?.pushState === 'function') {
        try {
          window.history.pushState({ view: 'editor' }, '');
        } catch {
          // ignore
        }
      }
      if (focusCustomer) {
        setTimeout(() => {
          const custInput = el('customerDetails');
          if (custInput) {
            custInput.focus();
            const len = custInput.value.length;
            try {
              custInput.setSelectionRange(len, len);
            } catch {
              // ignore
            }
          }
        }, 40);
      } else if (focusIndex !== null) {
        setTimeout(() => {
          const inp = el('itemsBody')?.querySelectorAll('tr')[focusIndex]?.querySelector('.col-name input');
          inp?.focus();
        }, 30);
      }
    }

    function askConfirm({ title = 'Confirm', message = '', confirmText = 'Confirm', danger = false } = {}) {
      const modal = el('confirmModal');
      if (!modal) return Promise.resolve(true);
      el('confirmModalTitle').textContent = title;
      el('confirmModalMsg').textContent = message;
      const okBtn = el('btnConfirmOk');
      okBtn.textContent = confirmText;
      okBtn.className = danger ? 'btn btn-danger-solid btn-sm' : 'btn btn-add btn-sm';
      modal.classList.remove('hidden');

      return new Promise((resolve) => {
        function cleanup(result) {
          modal.classList.add('hidden');
          okBtn.removeEventListener('click', onOk);
          el('btnConfirmCancel').removeEventListener('click', onCancel);
          el('btnCloseConfirm').removeEventListener('click', onCancel);
          modal.removeEventListener('click', onBackdrop);
          document.removeEventListener('keydown', onKey);
          resolve(result);
        }
        function onOk() {
          cleanup(true);
        }
        function onCancel() {
          cleanup(false);
        }
        function onBackdrop(e) {
          if (e.target === modal) cleanup(false);
        }
        function onKey(e) {
          if (e.key === 'Escape') cleanup(false);
        }
        okBtn.addEventListener('click', onOk);
        el('btnConfirmCancel').addEventListener('click', onCancel);
        el('btnCloseConfirm').addEventListener('click', onCancel);
        modal.addEventListener('click', onBackdrop);
        document.addEventListener('keydown', onKey);
        setTimeout(() => okBtn.focus(), 20);
      });
    }

    function clearOpenEditorIfDeleted(deletedNo) {
      const deletedStr = String(deletedNo || '').trim();
      const currentStr = String(state.quoteNo || '').trim();
      if (currentStr && currentStr === deletedStr) {
        editingHistoryMode = false;
        stashedDraft = null;
        applyStateToForm(createBlankDraftState());
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {
          // ignore
        }
      }
    }
    window._clearOpenEditorIfDeleted = clearOpenEditorIfDeleted;

    async function startBlankDraftInEditor() {
      if (currentView === 'editor') {
        if (Calc.hasWrittenItem(state.items)) {
          await flushPendingAutoSave();
        } else if (!editingHistoryMode && state.quoteNo === 'Draft' && hasQuoteContent(state)) {
          const confirmed = await askConfirm({
            title: 'Discard Draft?',
            message: 'Clear current unsaved draft and start a fresh quotation?',
            confirmText: 'Clear & Start New',
            danger: true,
          });
          if (!confirmed) return;
        }
      }
      editingHistoryMode = false;
      stashedDraft = null;
      applyStateToForm(createBlankDraftState());
      saveDraft();
      showEditor({ focusCustomer: true });
      showToast('Started new draft (auto-saves once 1+ item is written)');
    }

    function renderQuotationCardsInto(container, query) {
      if (!container) return;
      const filtered = Calc.filterQuotationHistory(historyList, query);
      container.innerHTML = '';

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'modal-empty';
        empty.textContent = historyList.length === 0
          ? 'No saved quotations yet. Click "➕ New Quotation" to create your first quotation.'
          : 'No saved quotations match your search.';
        container.appendChild(empty);
        return;
      }

      filtered.forEach((entry) => {
        const card = document.createElement('div');
        card.className = 'saved-card';

        const top = document.createElement('div');
        top.className = 'saved-card-top';
        const left = document.createElement('div');
        const title = document.createElement('div');
        title.className = 'saved-card-title';
        const custFirstLine = Calc.parseCustomerBlock(entry.customerDetails).name || 'Walk-in Customer';
        title.textContent = `#${entry.quoteNo} — ${custFirstLine}`;
        const meta = document.createElement('div');
        meta.className = 'saved-card-meta';
        const devicePart = entry.deviceLabel ? ` · 📱 ${entry.deviceLabel}` : '';
        meta.textContent = `${Calc.formatDateDDMMYYYY(entry.quoteDate || '')} · ${entry.totalItems || 0} items · Qty ${entry.totalQty || 0}${devicePart}`;
        left.appendChild(title);
        left.appendChild(meta);

        const total = document.createElement('div');
        total.className = 'saved-card-amount';
        total.textContent = Calc.formatInr(entry.grandTotalPaise || 0);

        top.appendChild(left);
        top.appendChild(total);
        card.appendChild(top);

        const actions = document.createElement('div');
        actions.className = 'saved-card-actions';

        const btnView = document.createElement('button');
        btnView.type = 'button';
        btnView.className = 'btn-chip';
        btnView.textContent = '👁 View';
        btnView.addEventListener('click', () => {
          el('historyModal')?.classList.add('hidden');
          openPreviewModal(entry);
        });

        const btnLoadPrint = document.createElement('button');
        btnLoadPrint.type = 'button';
        btnLoadPrint.className = 'btn-chip';
        btnLoadPrint.textContent = '✏️ Edit / Print';
        btnLoadPrint.addEventListener('click', () => {
          if (!editingHistoryMode) {
            stashedDraft = JSON.parse(JSON.stringify(state));
          }
          editingHistoryMode = true;
          applyStateToForm(entry);
          el('historyModal')?.classList.add('hidden');
          showEditor();
          showToast(`Loaded Quotation #${entry.quoteNo}`);
        });

        const btnCopyNew = document.createElement('button');
        btnCopyNew.type = 'button';
        btnCopyNew.className = 'btn-chip btn-chip-accent';
        btnCopyNew.textContent = '📄 Copy as New';
        btnCopyNew.addEventListener('click', () => {
          editingHistoryMode = false;
          stashedDraft = null;
          applyStateToForm(
            {
              quoteNo: 'Draft',
              quoteDate: todayDateString(),
              customerDetails: entry.customerDetails || '',
              customerPhone: entry.customerPhone || '',
              note: entry.note || '',
              items: entry.items && entry.items.length ? entry.items : [createEmptyItem()],
            },
            { focusIndex: 0 }
          );
          saveDraft();
          el('historyModal')?.classList.add('hidden');
          showEditor({ focusIndex: 0 });
          showToast('Copied into new Draft (numbered on Save / Print / WhatsApp)');
        });

        const btnWa = document.createElement('button');
        btnWa.type = 'button';
        btnWa.className = 'btn-chip';
        btnWa.textContent = '💬 WhatsApp';
        btnWa.addEventListener('click', () => {
          shareQuotationPdfViaWhatsApp(entry);
        });

        const btnDel = document.createElement('button');
        btnDel.type = 'button';
        btnDel.className = 'btn-chip btn-chip-danger';
        btnDel.textContent = '🗑 Delete';
        btnDel.addEventListener('click', async () => {
          const deletedNo = String(entry.quoteNo);
          const confirmed = await askConfirm({
            title: `Delete Quotation #${deletedNo}?`,
            message: `Delete saved Quotation #${deletedNo}?`,
            confirmText: '🗑 Delete',
            danger: true,
          });
          if (!confirmed) return;

          if (activeSavePromise) {
            try {
              await activeSavePromise;
            } catch {
              // ignore
            }
          }

          const pendingQ = loadJsonList(PENDING_QUOTES_KEY).filter((p) => String(p.quoteNo) !== deletedNo);
          saveJsonList(PENDING_QUOTES_KEY, pendingQ);

          const deletedEntry = historyList.find((h) => String(h.quoteNo) === deletedNo);
          if (deletedEntry) {
            deletedList = [
              {
                ...deletedEntry,
                id: `del_${deletedNo}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                deletedAt: new Date().toISOString(),
              },
              ...deletedList,
            ].slice(0, 300);
            saveJsonList(DELETED_HISTORY_KEY, deletedList);
          }

          historyList = historyList.filter((h) => String(h.quoteNo) !== deletedNo);
          saveJsonList(HISTORY_KEY, historyList);
          const maxRemaining = historyList.reduce((mx, h) => {
            const n = Number.parseInt(String((h && h.quoteNo) || 0), 10);
            return Number.isFinite(n) && n > mx ? n : mx;
          }, 0);
          lastKnownQuoteNo = maxRemaining;
          setSavedCounter(maxRemaining);
          clearOpenEditorIfDeleted(deletedNo);
          refreshVisibleQuotationLists();
          refreshCountsFromCurrentState();

          const delJob = (async () => {
            try {
              const res = await apiJson(`/api/quotations/${encodeURIComponent(deletedNo)}`, { method: 'DELETE' });
              syncOnline = true;
              if (Array.isArray(res.quotations)) {
                historyList = res.quotations;
                saveJsonList(HISTORY_KEY, historyList);
              }
              if (Array.isArray(res.deletedQuotations)) {
                deletedList = res.deletedQuotations;
                saveJsonList(DELETED_HISTORY_KEY, deletedList);
              }
              if (res.lastQuoteNo !== undefined) {
                lastKnownQuoteNo = Number(res.lastQuoteNo || 0);
                setSavedCounter(lastKnownQuoteNo);
              }
              refreshVisibleQuotationLists();
              refreshCountsFromCurrentState();
            } catch {
              syncOnline = false;
              const pendDel = loadJsonList(PENDING_DELETES_KEY);
              pendDel.push(deletedNo);
              saveJsonList(PENDING_DELETES_KEY, pendDel);
              refreshCountsFromCurrentState();
            }
          })();
          activeDeletePromise = delJob;
          try {
            await delJob;
          } finally {
            activeDeletePromise = null;
          }
          showToast(`Deleted #${deletedNo} — Next Quotation: #${lastKnownQuoteNo + 1}`);
        });

        actions.appendChild(btnView);
        actions.appendChild(btnLoadPrint);
        actions.appendChild(btnCopyNew);
        actions.appendChild(btnWa);
        actions.appendChild(btnDel);
        card.appendChild(actions);
        container.appendChild(card);
      });
    }

    function renderHistoryList() {
      renderQuotationCardsInto(el('historyList'), el('historySearchInput')?.value || '');
      renderQuotationCardsInto(el('dashRecentList'), el('dashHistorySearch')?.value || '');
      renderDeletedList();
    }
    window._refreshQuotationLists = renderHistoryList;

    function updateDeletedToolbarState(visibleItems) {
      const visibleIds = visibleItems.map((d) => String(d.id || '')).filter(Boolean);
      const selectedCount = visibleIds.filter((id) => selectedDeletedIds.has(id)).length;
      const totalSelected = selectedDeletedIds.size;
      const chkAll = el('chkSelectAllDeleted');
      if (chkAll) {
        chkAll.checked = visibleIds.length > 0 && selectedCount === visibleIds.length;
        chkAll.indeterminate = selectedCount > 0 && selectedCount < visibleIds.length;
        chkAll.disabled = visibleIds.length === 0;
      }
      const countSpan = el('deletedSelectedCount');
      if (countSpan) countSpan.textContent = `(${totalSelected} selected)`;
      const delSelBtn = el('btnDeleteSelectedDeleted');
      if (delSelBtn) {
        delSelBtn.disabled = totalSelected === 0;
        delSelBtn.textContent = totalSelected > 0 ? `🗑 Delete Selected (${totalSelected})` : '🗑 Delete Selected';
      }
    }

    async function permanentlyDeleteIds(ids) {
      const cleanIds = (Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean);
      if (cleanIds.length === 0) return;
      const idSet = new Set(cleanIds);
      deletedList = deletedList.filter((d) => !idSet.has(String(d && d.id)));
      cleanIds.forEach((id) => selectedDeletedIds.delete(id));
      saveJsonList(DELETED_HISTORY_KEY, deletedList);
      renderDeletedList();
      refreshCountsFromCurrentState();

      try {
        const res =
          cleanIds.length === 1
            ? await apiJson(`/api/deleted-quotations/${encodeURIComponent(cleanIds[0])}`, { method: 'DELETE' })
            : await apiJson('/api/deleted-quotations/delete-bulk', {
                method: 'POST',
                body: JSON.stringify({ ids: cleanIds }),
              });
        syncOnline = true;
        if (Array.isArray(res.deletedQuotations)) {
          deletedList = res.deletedQuotations;
          saveJsonList(DELETED_HISTORY_KEY, deletedList);
          renderDeletedList();
          refreshCountsFromCurrentState();
        }
      } catch {
        syncOnline = false;
        const pending = loadJsonList(PENDING_PERM_DELETES_KEY);
        const merged = Array.from(new Set(pending.concat(cleanIds)));
        saveJsonList(PENDING_PERM_DELETES_KEY, merged);
        refreshCountsFromCurrentState();
      }
    }

    function renderDeletedList() {
      const container = el('deletedList');
      if (!container) return;
      const query = el('deletedSearchInput')?.value || '';
      const filtered = Calc.filterQuotationHistory(deletedList, query);
      const validIds = new Set(deletedList.map((d) => String(d && d.id)));
      selectedDeletedIds.forEach((id) => {
        if (!validIds.has(id)) selectedDeletedIds.delete(id);
      });
      container.innerHTML = '';

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'modal-empty';
        empty.textContent =
          deletedList.length === 0
            ? 'No deleted quotations.'
            : 'No deleted quotations match your search.';
        container.appendChild(empty);
        updateDeletedToolbarState([]);
        return;
      }

      filtered.forEach((entry) => {
        const entryId = String(entry.id || '');
        const card = document.createElement('div');
        card.className = 'saved-card';

        const top = document.createElement('div');
        top.className = 'saved-card-top';

        const headWrap = document.createElement('div');
        headWrap.className = 'deleted-card-head';

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'deleted-item-checkbox';
        chk.checked = selectedDeletedIds.has(entryId);
        chk.setAttribute('aria-label', `Select deleted Quotation #${entry.quoteNo}`);
        chk.addEventListener('change', () => {
          if (chk.checked) {
            selectedDeletedIds.add(entryId);
          } else {
            selectedDeletedIds.delete(entryId);
          }
          updateDeletedToolbarState(filtered);
        });

        const left = document.createElement('div');
        const title = document.createElement('div');
        title.className = 'saved-card-title';
        const custFirstLine = Calc.parseCustomerBlock(entry.customerDetails).name || 'Walk-in Customer';
        title.textContent = `#${entry.quoteNo} — ${custFirstLine}`;
        const meta = document.createElement('div');
        meta.className = 'saved-card-meta';
        const deletedDateStr = entry.deletedAt ? Calc.formatDateDDMMYYYY(entry.deletedAt.slice(0, 10)) : '';
        const deletedPart = deletedDateStr ? `Deleted ${deletedDateStr} · ` : '';
        meta.textContent = `${deletedPart}${entry.totalItems || 0} items · Qty ${entry.totalQty || 0}`;
        left.appendChild(title);
        left.appendChild(meta);

        headWrap.appendChild(chk);
        headWrap.appendChild(left);

        const total = document.createElement('div');
        total.className = 'saved-card-amount';
        total.textContent = Calc.formatInr(entry.grandTotalPaise || 0);

        top.appendChild(headWrap);
        top.appendChild(total);
        card.appendChild(top);

        const actions = document.createElement('div');
        actions.className = 'saved-card-actions';

        const btnEditRestore = document.createElement('button');
        btnEditRestore.type = 'button';
        btnEditRestore.className = 'btn-chip';
        btnEditRestore.textContent = '✏️ Edit & Restore';
        btnEditRestore.addEventListener('click', async () => {
          el('deletedModal')?.classList.add('hidden');
          await loadQuotationIntoEditorForEdit(entry, { fromDeleted: true });
        });

        const btnView = document.createElement('button');
        btnView.type = 'button';
        btnView.className = 'btn-chip';
        btnView.textContent = '👁 View';
        btnView.addEventListener('click', () => {
          el('deletedModal')?.classList.add('hidden');
          openPreviewModal(entry, { isDeleted: true });
        });

        const btnPermDel = document.createElement('button');
        btnPermDel.type = 'button';
        btnPermDel.className = 'btn-chip btn-chip-danger';
        btnPermDel.textContent = '🗑 Delete Forever';
        btnPermDel.addEventListener('click', async () => {
          const confirmed = await askConfirm({
            title: `Permanently Delete #${entry.quoteNo}?`,
            message: `Permanently delete Quotation #${entry.quoteNo} from Deleted Quotations? This cannot be undone.`,
            confirmText: '🗑 Delete Forever',
            danger: true,
          });
          if (!confirmed) return;
          await permanentlyDeleteIds([entryId]);
          showToast(`Permanently deleted Quotation #${entry.quoteNo}`);
        });

        actions.appendChild(btnEditRestore);
        actions.appendChild(btnView);
        actions.appendChild(btnPermDel);
        card.appendChild(actions);
        container.appendChild(card);
      });

      updateDeletedToolbarState(filtered);
    }

    function resetCustomerForm() {
      el('custFormId').value = '';
      el('custFormName').value = '';
      el('custFormPhone').value = '';
      el('custFormAddress').value = '';
      el('btnSaveCustomerForm').textContent = '💾 Save Customer';
      el('btnCancelCustomerEdit').classList.add('hidden');
    }

    function renderCustomersList() {
      const container = el('customersList');
      if (!container) return;
      const query = el('customerSearchInput')?.value || '';
      const filtered = Calc.filterCustomers(customersList, query);
      container.innerHTML = '';

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'modal-empty';
        empty.textContent = customersList.length === 0
          ? 'No saved customers yet. Add a customer above or click "Save Customer" on the quotation.'
          : 'No saved customers match your search.';
        container.appendChild(empty);
        return;
      }

      filtered.forEach((cust) => {
        const card = document.createElement('div');
        card.className = 'saved-card';

        const top = document.createElement('div');
        top.className = 'saved-card-top';
        const left = document.createElement('div');
        const title = document.createElement('div');
        title.className = 'saved-card-title';
        title.textContent = cust.name;
        const meta = document.createElement('div');
        meta.className = 'saved-card-meta';
        meta.textContent = [cust.address.replace(/\r?\n/g, ', '), cust.phone].filter(Boolean).join(' · ') || 'No address or phone';
        left.appendChild(title);
        left.appendChild(meta);
        top.appendChild(left);
        card.appendChild(top);

        const actions = document.createElement('div');
        actions.className = 'saved-card-actions';

        const btnUse = document.createElement('button');
        btnUse.type = 'button';
        btnUse.className = 'btn-chip btn-chip-accent';
        btnUse.textContent = '✅ Use in Quotation';
        btnUse.addEventListener('click', () => {
          state.customerDetails = Calc.formatCustomerBlock(cust);
          if (cust.phone) state.customerPhone = cust.phone;
          el('customerDetails').value = state.customerDetails;
          el('customerPhone').value = state.customerPhone;
          syncPrintMirrors();
          markDraftEdited();
          el('customersModal').classList.add('hidden');
          showToast(`Filled customer: ${cust.name}`);
        });

        const btnEdit = document.createElement('button');
        btnEdit.type = 'button';
        btnEdit.className = 'btn-chip';
        btnEdit.textContent = '✏️ Edit';
        btnEdit.addEventListener('click', () => {
          el('custFormId').value = cust.id;
          el('custFormName').value = cust.name;
          el('custFormPhone').value = cust.phone || '';
          el('custFormAddress').value = cust.address || '';
          el('btnSaveCustomerForm').textContent = '💾 Update Customer';
          el('btnCancelCustomerEdit').classList.remove('hidden');
          el('custFormName').focus();
        });

        const btnDel = document.createElement('button');
        btnDel.type = 'button';
        btnDel.className = 'btn-chip btn-chip-danger';
        btnDel.textContent = '🗑 Delete';
        btnDel.addEventListener('click', async () => {
          const confirmed = await askConfirm({
            title: 'Remove Customer?',
            message: `Remove customer "${cust.name}" from directory?`,
            confirmText: 'Remove',
            danger: true,
          });
          if (!confirmed) return;
          customersList = customersList.filter((c) => c.id !== cust.id);
          saveJsonList(CUSTOMERS_KEY, customersList);
          renderCustomersList();
          refreshCountsFromCurrentState();
          apiJson(`/api/customers/${encodeURIComponent(cust.id)}`, { method: 'DELETE' }).catch(() => {});
          showToast(`Removed ${cust.name}`);
        });

        actions.appendChild(btnUse);
        actions.appendChild(btnEdit);
        actions.appendChild(btnDel);
        card.appendChild(actions);
        container.appendChild(card);
      });
    }

    el('btnHistory').addEventListener('click', async () => {
      if (currentView === 'editor' && Calc.hasWrittenItem(state.items)) {
        await flushPendingAutoSave();
      }
      renderHistoryList();
      el('historyModal').classList.remove('hidden');
      setTimeout(() => el('historySearchInput')?.focus(), 20);
    });
    el('btnCloseHistory').addEventListener('click', () => el('historyModal').classList.add('hidden'));
    el('historyModal').addEventListener('click', (e) => {
      if (e.target === el('historyModal')) el('historyModal').classList.add('hidden');
    });
    el('historySearchInput').addEventListener('input', renderHistoryList);

    el('btnCustomers').addEventListener('click', () => {
      resetCustomerForm();
      renderCustomersList();
      el('customersModal').classList.remove('hidden');
      setTimeout(() => el('customerSearchInput')?.focus(), 20);
    });
    el('btnPickCustomer').addEventListener('click', () => {
      resetCustomerForm();
      renderCustomersList();
      el('customersModal').classList.remove('hidden');
      setTimeout(() => el('customerSearchInput')?.focus(), 20);
    });
    el('btnCloseCustomers').addEventListener('click', () => el('customersModal').classList.add('hidden'));
    el('customersModal').addEventListener('click', (e) => {
      if (e.target === el('customersModal')) el('customersModal').classList.add('hidden');
    });
    el('customerSearchInput').addEventListener('input', renderCustomersList);
    el('btnCancelCustomerEdit').addEventListener('click', resetCustomerForm);

    el('customerForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = String(el('custFormName').value || '').trim();
      if (!name) return;
      const custRecord = {
        id: el('custFormId').value || undefined,
        name,
        address: el('custFormAddress').value,
        phone: el('custFormPhone').value,
      };
      customersList = Calc.upsertCustomer(customersList, custRecord);
      saveJsonList(CUSTOMERS_KEY, customersList);
      const saved = customersList.find(
        (c) => (custRecord.id && c.id === custRecord.id) || c.name.toLowerCase() === name.toLowerCase()
      );
      resetCustomerForm();
      renderCustomersList();
      refreshCountsFromCurrentState();
      if (saved) syncCustomerToServer(saved);
      showToast(`Saved customer: ${name}`);
    });

    el('btnSaveCustomer').addEventListener('click', () => {
      const parsed = Calc.parseCustomerBlock(state.customerDetails);
      if (!parsed.name) {
        resetCustomerForm();
        renderCustomersList();
        el('customersModal').classList.remove('hidden');
        setTimeout(() => el('custFormName')?.focus(), 20);
        showToast('Enter customer details to save');
        return;
      }
      const custRecord = {
        name: parsed.name,
        address: parsed.address,
        phone: state.customerPhone,
      };
      customersList = Calc.upsertCustomer(customersList, custRecord);
      saveJsonList(CUSTOMERS_KEY, customersList);
      const saved = customersList.find((c) => c.name.toLowerCase() === parsed.name.toLowerCase());
      refreshCountsFromCurrentState();
      if (saved) syncCustomerToServer(saved);
      showToast(`Saved "${parsed.name}" to Customer Directory`);
    });

    el('btnSaveQuote').addEventListener('click', async () => {
      await saveCurrentToHistory({ showFeedback: true });
    });

    el('btnReturnLatest').addEventListener('click', () => {
      editingHistoryMode = false;
      const restore = stashedDraft || loadDraft();
      stashedDraft = null;
      applyStateToForm(restore);
      showToast(state.quoteNo === 'Draft' ? 'Returned to Draft' : `Returned to Quotation #${state.quoteNo}`);
    });

    el('btnDashboard')?.addEventListener('click', showDashboard);
    el('btnBackDashboard')?.addEventListener('click', showDashboard);
    el('btnDashNewQuote')?.addEventListener('click', startBlankDraftInEditor);
    el('btnDashCustomers')?.addEventListener('click', () => el('btnCustomers').click());
    el('btnDashDeleted')?.addEventListener('click', () => {
      selectedDeletedIds.clear();
      renderDeletedList();
      el('deletedModal')?.classList.remove('hidden');
      setTimeout(() => el('deletedSearchInput')?.focus(), 20);
    });
    el('btnCloseDeleted')?.addEventListener('click', () => el('deletedModal')?.classList.add('hidden'));
    el('deletedModal')?.addEventListener('click', (e) => {
      if (e.target === el('deletedModal')) el('deletedModal').classList.add('hidden');
    });
    el('deletedSearchInput')?.addEventListener('input', renderDeletedList);
    el('chkSelectAllDeleted')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target && e.target.checked);
      const filtered = Calc.filterQuotationHistory(deletedList, el('deletedSearchInput')?.value || '');
      filtered.forEach((d) => {
        const id = String(d && d.id);
        if (!id) return;
        if (checked) {
          selectedDeletedIds.add(id);
        } else {
          selectedDeletedIds.delete(id);
        }
      });
      renderDeletedList();
    });
    el('btnDeleteSelectedDeleted')?.addEventListener('click', async () => {
      const ids = Array.from(selectedDeletedIds);
      if (ids.length === 0) return;
      const confirmed = await askConfirm({
        title: 'Permanently Delete Selected?',
        message: `Permanently delete ${ids.length} selected quotation(s)? This cannot be undone.`,
        confirmText: `🗑 Delete (${ids.length})`,
        danger: true,
      });
      if (!confirmed) return;
      await permanentlyDeleteIds(ids);
      showToast(`Permanently deleted ${ids.length} quotation(s)`);
    });
    el('dashHistorySearch')?.addEventListener('input', renderHistoryList);
    el('btnResumeDraft')?.addEventListener('click', () => {
      editingHistoryMode = false;
      showEditor();
    });
    el('btnDiscardDraft')?.addEventListener('click', async () => {
      const confirmed = await askConfirm({
        title: 'Discard Draft?',
        message: 'Discard your current unsaved draft?',
        confirmText: 'Discard',
        danger: true,
      });
      if (!confirmed) return;
      editingHistoryMode = false;
      stashedDraft = null;
      applyStateToForm(createBlankDraftState());
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
      refreshCountsFromCurrentState();
      showToast('Draft discarded');
    });

    el('btnPreview').addEventListener('click', async () => {
      if (currentView === 'editor' && Calc.hasWrittenItem(state.items)) {
        await flushPendingAutoSave();
      }
      openPreviewModal(state);
    });
    el('btnClosePreview').addEventListener('click', () => el('previewModal').classList.add('hidden'));
    el('previewModal').addEventListener('click', (e) => {
      if (e.target === el('previewModal')) el('previewModal').classList.add('hidden');
    });
    function triggerPrint() {
      renderPrintPages();
      if (window.AndroidApp && typeof window.AndroidApp.printQuotation === 'function') {
        window.AndroidApp.printQuotation(`KN-Quotation-${state.quoteNo}`);
      } else {
        window.print();
      }
    }

    async function loadQuotationIntoEditorForEdit(entry, { fromDeleted = false, skipShowToast = false } = {}) {
      if (!entry) return;
      if (!editingHistoryMode) {
        stashedDraft = JSON.parse(JSON.stringify(state));
      }
      editingHistoryMode = true;

      if (fromDeleted) {
        const deletedId = String(entry.id || '').trim();
        const originalNo = String(entry.quoteNo || '').trim();
        const isNoTaken =
          !originalNo ||
          historyList.some((h) => h && String(h.quoteNo || '').trim() === originalNo);

        if (deletedId) {
          deletedList = deletedList.filter((d) => String(d && d.id) !== deletedId);
          selectedDeletedIds.delete(deletedId);
          saveJsonList(DELETED_HISTORY_KEY, deletedList);
          refreshCountsFromCurrentState();
          refreshVisibleQuotationLists();
        }

        const restoredEntry = {
          ...entry,
          quoteNo: isNoTaken ? 'Draft' : originalNo,
          quoteDate: todayDateString(),
        };
        applyStateToForm(restoredEntry, { focusCustomer: false });
        showEditor();

        // Remove from deleted_quotations & save restored quotation into Recent Quotations immediately
        try {
          const isNewDraft = !state.quoteNo || String(state.quoteNo).toLowerCase() === 'draft';
          const endpoint = isNewDraft ? '/api/quotations/create' : '/api/quotations';
          const res = await apiJson(endpoint, {
            method: 'POST',
            body: JSON.stringify({
              quoteNo: isNewDraft ? 'Draft' : String(state.quoteNo),
              quoteDate: state.quoteDate,
              customerDetails: state.customerDetails,
              customerPhone: state.customerPhone,
              note: state.note,
              items: state.items,
              deviceLabel: getDeviceLabel(),
              restoredFromDeletedId: deletedId,
            }),
          });
          syncOnline = true;
          if (res.quotation && res.quotation.quoteNo) {
            state.quoteNo = String(res.quotation.quoteNo);
            el('quoteNoDisplay').textContent = state.quoteNo;
            renderPrintPages();
            saveDraft();
          }
          if (Array.isArray(res.quotations)) {
            historyList = res.quotations;
            saveJsonList(HISTORY_KEY, historyList);
          }
          if (Array.isArray(res.deletedQuotations)) {
            deletedList = res.deletedQuotations;
            saveJsonList(DELETED_HISTORY_KEY, deletedList);
          }
          if (res.lastQuoteNo !== undefined) {
            lastKnownQuoteNo = Math.max(lastKnownQuoteNo, Number(res.lastQuoteNo || 0));
            setSavedCounter(lastKnownQuoteNo);
          }
          autoSaveState = 'saved';
          updateAutoSaveBadge();
          refreshCountsFromCurrentState();
          refreshVisibleQuotationLists();
        } catch {
          if (deletedId) {
            permanentlyDeleteIds([deletedId]);
          }
          await saveCurrentToHistory({ showFeedback: false });
        }
        if (!skipShowToast) {
          showToast(`Restored #${state.quoteNo} to today's date — ready to edit`);
        }
        return;
      }

      applyStateToForm(entry);
      showEditor();
      if (!skipShowToast) {
        showToast(`Loaded Quotation #${entry.quoteNo}`);
      }
    }

    el('btnPreviewEdit')?.addEventListener('click', async () => {
      el('previewModal').classList.add('hidden');
      if (activePreviewQuote && activePreviewQuote !== state) {
        const wasDeleted = activePreviewIsDeleted;
        activePreviewIsDeleted = false;
        await loadQuotationIntoEditorForEdit(activePreviewQuote, { fromDeleted: wasDeleted });
      } else {
        showEditor();
      }
    });

    el('btnPreviewPrint').addEventListener('click', async () => {
      if (activePreviewQuote && activePreviewQuote !== state) {
        const wasDeleted = activePreviewIsDeleted;
        activePreviewIsDeleted = false;
        await loadQuotationIntoEditorForEdit(activePreviewQuote, { fromDeleted: wasDeleted, skipShowToast: true });
      } else {
        const ok = await saveCurrentToHistory();
        if (!ok) return;
      }
      el('previewModal').classList.add('hidden');
      triggerPrint();
    });

    el('btnPrint').addEventListener('click', async () => {
      const ok = await saveCurrentToHistory();
      if (!ok) return;
      triggerPrint();
    });

    async function shareQuotationPdfViaWhatsApp(sourceQuote = state) {
      const target = sourceQuote && sourceQuote.items ? sourceQuote : state;
      const totals = Calc.computeQuotationTotals(target.items || []);
      const filledItems = [];
      let serial = 0;
      (target.items || []).forEach((item, idx) => {
        const name = String((item && item.name) || '').trim();
        const linePaise = totals.lineTotalsPaise[idx] || 0;
        if (!name && linePaise === 0) return;
        serial += 1;
        const qty = Calc.parseNonNegative(item && item.qty);
        const rawPrice = String((item && item.price) ?? '').trim();
        filledItems.push({
          sr: String(serial),
          name: name || 'Item',
          qty: String(qty),
          price: rawPrice || String(Calc.parseNonNegative(item && item.price)),
          total: Calc.formatInr(linePaise),
        });
      });

      const payload = {
        quoteNo: String(target.quoteNo || '1'),
        quoteDate: Calc.formatDateDDMMYYYY(target.quoteDate || todayDateString()),
        customerDetails: String(target.customerDetails || '').trim(),
        customerPhone: String(target.customerPhone || '').trim(),
        note: String(target.note || '').trim(),
        totalQty: String(totals.totalQty),
        grandTotal: Calc.formatInr(totals.grandTotalPaise),
        items: filledItems,
      };

      if (window.AndroidApp && typeof window.AndroidApp.shareQuotationPdf === 'function') {
        window.AndroidApp.shareQuotationPdf(JSON.stringify(payload));
        return;
      }

      const filename = `KN-Quotation-${payload.quoteNo}.pdf`;
      const caption = `Quotation #${payload.quoteNo} - KN (Estimate only, not an official bill). Please check the attached PDF.`;
      try {
        const PdfGen = window.QuotationPdf;
        if (!PdfGen || typeof PdfGen.generateQuotationPdfBlob !== 'function') {
          throw new Error('PDF generator unavailable');
        }
        const blob = PdfGen.generateQuotationPdfBlob(target, Calc);
        const file = new File([blob], filename, { type: 'application/pdf' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: filename,
            text: caption,
          });
          return;
        }
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
        showToast(`Downloaded ${filename} — attach it in WhatsApp!`);
        const url = Calc.buildWhatsAppUrl(target.customerPhone, caption);
        window.open(url, '_blank', 'noopener,noreferrer');
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        showToast('Could not generate PDF');
      }
    }

    el('btnWhatsApp').addEventListener('click', async () => {
      const ok = await saveCurrentToHistory();
      if (!ok) return;
      shareQuotationPdfViaWhatsApp(state);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        el('previewModal')?.classList.add('hidden');
        el('deletedModal')?.classList.add('hidden');
        el('historyModal')?.classList.add('hidden');
        el('customersModal')?.classList.add('hidden');
        el('devicesModal')?.classList.add('hidden');
      }
    });

    window.__handleHardwareBack = function () {
      const confirmModal = el('confirmModal');
      if (confirmModal && !confirmModal.classList.contains('hidden')) {
        el('btnConfirmCancel')?.click();
        return true;
      }
      const modals = ['previewModal', 'deletedModal', 'historyModal', 'customersModal', 'devicesModal'];
      for (const mId of modals) {
        const m = el(mId);
        if (m && !m.classList.contains('hidden')) {
          m.classList.add('hidden');
          return true;
        }
      }
      if (currentView === 'editor') {
        showDashboard();
        return true;
      }
      return false;
    };

    if (!window.AndroidApp) {
      window.addEventListener('popstate', () => {
        if (currentView === 'editor') {
          showDashboard();
        }
      });
    }

    async function loadLanUrls() {
      const container = el('lanUrlsList');
      if (!container) return;
      container.innerHTML = '<div class="saved-card-meta">Checking local Wi-Fi IP addresses...</div>';
      try {
        const info = await apiJson('/api/network-info');
        serverMode = info.mode || serverMode;
        refreshCountsFromCurrentState();
        container.innerHTML = '';
        const apiBase = getApiBase();
        const isCloud =
          window.location.hostname.endsWith('.onrender.com') ||
          (apiBase && apiBase.startsWith('https://'));
        const urls = isCloud
          ? [apiBase || window.location.origin]
          : Array.isArray(info.urls) && info.urls.length > 0
            ? info.urls
            : [window.location.origin];
        urls.forEach((url) => {
          const row = document.createElement('div');
          row.className = 'lan-url-row';
          const code = document.createElement('span');
          code.className = 'lan-url-code';
          code.textContent = url;
          const btnCopy = document.createElement('button');
          btnCopy.type = 'button';
          btnCopy.className = 'btn-chip btn-chip-accent';
          btnCopy.textContent = '📋 Copy Link';
          btnCopy.addEventListener('click', () => {
            navigator.clipboard?.writeText(url).then(
              () => showToast(`Copied ${url}`),
              () => showToast(url)
            );
          });
          row.appendChild(code);
          row.appendChild(btnCopy);
          container.appendChild(row);
        });
      } catch {
        container.innerHTML = '<div class="saved-card-meta">Offline — connect to the shop server to view Wi-Fi URLs.</div>';
      }
    }

    el('btnDevices').addEventListener('click', () => {
      el('deviceLabelInput').value = getDeviceLabel();
      const androidCard = el('androidServerCard');
      if (androidCard && window.AndroidApp && typeof window.AndroidApp.getServerUrl === 'function') {
        androidCard.classList.remove('hidden');
        el('androidServerUrlInput').value = window.AndroidApp.getServerUrl();
      }
      refreshCountsFromCurrentState();
      loadLanUrls();
      el('devicesModal').classList.remove('hidden');
    });
    el('androidServerForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = String(el('androidServerUrlInput').value || '').trim();
      if (url && window.AndroidApp && typeof window.AndroidApp.setServerUrl === 'function') {
        window.AndroidApp.setServerUrl(url);
        showToast('Connecting to server...');
        await syncWithServer();
        connectLiveEvents();
        await loadLanUrls();
      }
    });
    el('btnCloseDevices').addEventListener('click', () => el('devicesModal').classList.add('hidden'));
    el('devicesModal').addEventListener('click', (e) => {
      if (e.target === el('devicesModal')) el('devicesModal').classList.add('hidden');
    });
    el('deviceLabelForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = String(el('deviceLabelInput').value || '').trim();
      if (val) {
        setDeviceLabel(val);
        showToast(`Device named "${val}"`);
      }
    });
    el('btnSyncNow').addEventListener('click', async () => {
      await syncWithServer();
      await loadLanUrls();
      showToast(syncOnline ? 'Synced with server' : 'Could not reach server');
    });
    el('btnResetAll')?.addEventListener('click', async () => {
      const confirmed = await askConfirm({
        title: 'Reset Entire App?',
        message: 'Delete ALL saved quotations & customers and reset Quotation No. to #1?',
        confirmText: 'Reset Everything',
        danger: true,
      });
      if (!confirmed) return;
      try {
        const res = await apiJson('/api/reset', { method: 'POST', body: '{}' });
        await applyServerReset(res.resetEpoch || String(Date.now()));
        el('devicesModal')?.classList.add('hidden');
      } catch {
        await applyServerReset(String(Date.now()));
        el('devicesModal')?.classList.add('hidden');
      }
    });

    el('btnRefresh')?.addEventListener('click', async () => {
      const btn = el('btnRefresh');
      if (!isDeviceNetworkOnline()) {
        syncOnline = false;
        syncConnecting = false;
        refreshCountsFromCurrentState();
        showToast('No internet connection on device');
        return;
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ Syncing...';
      }
      try {
        if (currentView === 'editor' && Calc.hasWrittenItem(state.items)) {
          await flushPendingAutoSave();
        }
        if (window.AndroidApp && typeof window.AndroidApp.checkForUpdates === 'function') {
          window.AndroidApp.checkForUpdates();
        }
        const ok = await syncWithServer({ timeoutMs: 10000 });
        if (ok) {
          connectLiveEvents();
          refreshVisibleQuotationLists();
          refreshCountsFromCurrentState();
          if (
            !window.AndroidApp &&
            currentView === 'dashboard' &&
            !(state.quoteNo === 'Draft' && hasQuoteContent(state))
          ) {
            window.location.reload();
            return;
          }
          showToast('Refreshed & synced with server');
        } else if (isDeviceNetworkOnline()) {
          showToast('Server waking up — syncing in background...');
          syncWithServer({ timeoutMs: 45000 }).then((bgOk) => {
            if (bgOk) {
              connectLiveEvents();
              showToast('Connected & synced');
            }
          });
        } else {
          showToast('No internet connection');
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '🔄 Refresh';
        }
      }
    });

    el('btnNewQuote').addEventListener('click', startBlankDraftInEditor);
    showDashboard();
  }

  function refreshVisibleQuotationLists() {
    if (typeof window._refreshQuotationLists === 'function') {
      window._refreshQuotationLists();
    }
  }

  function getLocalResetEpoch() {
    try {
      return localStorage.getItem(RESET_EPOCH_KEY) || '';
    } catch {
      return '';
    }
  }

  function setLocalResetEpoch(epoch) {
    try {
      localStorage.setItem(RESET_EPOCH_KEY, String(epoch || ''));
    } catch {
      // ignore
    }
  }

  async function applyServerReset(newEpoch) {
    setLocalResetEpoch(newEpoch);
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(HISTORY_KEY);
      localStorage.removeItem(DELETED_HISTORY_KEY);
      localStorage.removeItem(CUSTOMERS_KEY);
      localStorage.removeItem(PENDING_QUOTES_KEY);
      localStorage.removeItem(PENDING_DELETES_KEY);
      localStorage.removeItem(PENDING_PERM_DELETES_KEY);
      localStorage.removeItem(PENDING_CUSTOMERS_KEY);
      localStorage.setItem(COUNTER_KEY, '0');
    } catch {
      // ignore
    }
    historyList = [];
    deletedList = [];
    selectedDeletedIds.clear();
    customersList = [];
    lastKnownQuoteNo = 0;
    editingHistoryMode = false;
    stashedDraft = null;
    applyStateToForm(createBlankDraftState());
    el('historyModal')?.classList.add('hidden');
    el('deletedModal')?.classList.add('hidden');
    el('customersModal')?.classList.add('hidden');
    el('dashboardView')?.classList.remove('hidden');
    el('editorView')?.classList.add('hidden');
    el('editorTopActions')?.classList.add('hidden');
    el('btnDashboard')?.classList.add('hidden');
    refreshCountsFromCurrentState();
    refreshVisibleQuotationLists();
    showToast('App reset — ready at Quotation #1');
  }

  function hasPendingQueueItems() {
    return (
      loadJsonList(PENDING_QUOTES_KEY).length > 0 ||
      loadJsonList(PENDING_DELETES_KEY).length > 0 ||
      loadJsonList(PENDING_PERM_DELETES_KEY).length > 0 ||
      loadJsonList(PENDING_CUSTOMERS_KEY).length > 0
    );
  }

  async function syncWithServer({ timeoutMs = 45000 } = {}) {
    if (!isDeviceNetworkOnline()) {
      syncOnline = false;
      syncConnecting = false;
      refreshCountsFromCurrentState();
      return false;
    }
    if (activeSyncPromise) {
      return activeSyncPromise;
    }

    activeSyncPromise = (async () => {
      syncConnecting = true;
      if (!syncOnline) refreshCountsFromCurrentState();
      try {
        const prevOverride = runtimeApiBaseOverride;
        await resolveWorkingApiBase();
        if (runtimeApiBaseOverride !== prevOverride) {
          connectLiveEvents();
        }

        const preSnap = await apiJson('/api/sync', { timeoutMs });
        syncOnline = true;
        syncConnecting = false;
        serverMode = preSnap.mode || serverMode;

        if (preSnap.resetEpoch && preSnap.resetEpoch !== getLocalResetEpoch()) {
          await applyServerReset(preSnap.resetEpoch);
          return true;
        }

        const hadPending = hasPendingQueueItems();
        if (hadPending) {
          await flushPendingSyncQueue();
        }

        const shouldInitialBootstrap =
          !preSnap.resetEpoch &&
          preSnap.lastQuoteNo === 0 &&
          Array.isArray(preSnap.quotations) &&
          preSnap.quotations.length === 0 &&
          (historyList.length > 0 || customersList.length > 0);

        const snap = shouldInitialBootstrap
          ? await apiJson('/api/bootstrap', {
              method: 'POST',
              timeoutMs,
              body: JSON.stringify({
                resetEpoch: getLocalResetEpoch(),
                minCounter: 0,
                quotations: historyList,
                customers: customersList,
              }),
            })
          : hadPending
            ? await apiJson('/api/sync', { timeoutMs })
            : preSnap;

        syncOnline = true;
        syncConnecting = false;
        serverMode = snap.mode || serverMode;
        if (snap.resetEpoch) {
          setLocalResetEpoch(snap.resetEpoch);
        }

        if (Array.isArray(snap.quotations)) {
          historyList = snap.quotations;
          saveJsonList(HISTORY_KEY, historyList);
        }
        if (Array.isArray(snap.deletedQuotations)) {
          deletedList = snap.deletedQuotations;
          saveJsonList(DELETED_HISTORY_KEY, deletedList);
        }
        if (Array.isArray(snap.customers)) {
          customersList = snap.customers;
          saveJsonList(CUSTOMERS_KEY, customersList);
        }
        if (snap.lastQuoteNo !== undefined) {
          lastKnownQuoteNo = Number(snap.lastQuoteNo || 0);
          setSavedCounter(lastKnownQuoteNo);
        }

        refreshVisibleQuotationLists();
        if (!el('customersModal')?.classList.contains('hidden')) {
          el('customerSearchInput')?.dispatchEvent(new Event('input'));
        }
        refreshCountsFromCurrentState();
        if (!editingHistoryMode && state.quoteNo === 'Draft' && Calc.hasWrittenItem(state.items) && !activeSavePromise) {
          saveCurrentToHistory({ showFeedback: false, isAuto: true });
        }
        return true;
      } catch {
        syncOnline = false;
        syncConnecting = false;
        refreshCountsFromCurrentState();
        return false;
      } finally {
        activeSyncPromise = null;
      }
    })();

    return activeSyncPromise;
  }

  function connectLiveEvents() {
    if (typeof EventSource === 'undefined') return;
    if (eventSource) {
      try {
        eventSource.close();
      } catch {
        // ignore
      }
    }
    eventSource = new EventSource(`${getApiBase()}/api/events`);
    eventSource.onopen = () => {
      syncOnline = true;
      syncConnecting = false;
      refreshCountsFromCurrentState();
    };
    eventSource.onerror = () => {
      // Do not mark Offline solely on SSE drop (mobile Wi-Fi/4G switches drop idle SSE streams).
      // Verify reachability with a quick HTTP /api/health probe instead.
      if (!isDeviceNetworkOnline()) {
        syncOnline = false;
        refreshCountsFromCurrentState();
        return;
      }
      apiJson('/api/health', { timeoutMs: 6000 })
        .then(() => {
          syncOnline = true;
          refreshCountsFromCurrentState();
        })
        .catch(() => {
          syncOnline = false;
          refreshCountsFromCurrentState();
        });
    };
    eventSource.addEventListener('quotations_updated', (e) => {
      try {
        const data = JSON.parse(e.data || '{}');
        if (Array.isArray(data.quotations)) {
          historyList = data.quotations;
          saveJsonList(HISTORY_KEY, historyList);
          if (Array.isArray(data.deletedQuotations)) {
            deletedList = data.deletedQuotations;
            saveJsonList(DELETED_HISTORY_KEY, deletedList);
          }
          if (data.lastQuoteNo !== undefined) {
            lastKnownQuoteNo = Number(data.lastQuoteNo || 0);
            setSavedCounter(lastKnownQuoteNo);
          }
          if (data.deletedQuoteNo && typeof window._clearOpenEditorIfDeleted === 'function') {
            window._clearOpenEditorIfDeleted(data.deletedQuoteNo);
          }
          refreshVisibleQuotationLists();
          refreshCountsFromCurrentState();
        }
      } catch {
        // ignore
      }
    });
    eventSource.addEventListener('deleted_quotations_updated', (e) => {
      try {
        const data = JSON.parse(e.data || '{}');
        if (Array.isArray(data.deletedQuotations)) {
          deletedList = data.deletedQuotations;
          saveJsonList(DELETED_HISTORY_KEY, deletedList);
          renderDeletedList();
          refreshCountsFromCurrentState();
        }
      } catch {
        // ignore
      }
    });
    eventSource.addEventListener('counter_updated', (e) => {
      try {
        const data = JSON.parse(e.data || '{}');
        if (data.lastQuoteNo !== undefined) {
          lastKnownQuoteNo = Number(data.lastQuoteNo || 0);
          setSavedCounter(lastKnownQuoteNo);
          refreshCountsFromCurrentState();
        }
      } catch {
        // ignore
      }
    });
    eventSource.addEventListener('customers_updated', (e) => {
      try {
        const data = JSON.parse(e.data || '{}');
        if (Array.isArray(data.customers)) {
          customersList = data.customers;
          saveJsonList(CUSTOMERS_KEY, customersList);
          if (!el('customersModal')?.classList.contains('hidden')) {
            el('customerSearchInput')?.dispatchEvent(new Event('input'));
          }
          refreshCountsFromCurrentState();
        }
      } catch {
        // ignore
      }
    });
    eventSource.addEventListener('app_reset', (e) => {
      try {
        const data = JSON.parse(e.data || '{}');
        if (data.resetEpoch && data.resetEpoch !== getLocalResetEpoch()) {
          applyServerReset(data.resetEpoch);
        }
      } catch {
        // ignore
      }
    });
  }

  bindHeaderFields();
  renderItems();
  syncWithServer();
  connectLiveEvents();

  function initAndroidInAppUpdater() {
    const banner = el('appUpdateBanner');
    const titleEl = el('appUpdateTitle');
    const descEl = el('appUpdateDesc');
    const actionBtn = el('btnAppUpdateAction');
    const dismissBtn = el('btnAppUpdateDismiss');
    if (!banner || !titleEl || !descEl || !actionBtn || !dismissBtn) return;

    let dismissedKey = '';
    let latestStatus = null;

    function renderUpdateStatus(raw) {
      let status = raw;
      if (typeof raw === 'string') {
        try {
          status = JSON.parse(raw);
        } catch {
          return;
        }
      }
      if (!status || typeof status !== 'object') return;
      latestStatus = status;

      const hasApkUpdate =
        status.apkUpdate &&
        Number(status.apkUpdate.versionCode || 0) > Number(status.versionCode || 0);
      const hasWebUpdate = Boolean(status.webUpdateReady);
      const isDownloading = Boolean(status.apkDownloading);
      const apkError = String(status.apkError || '').trim();

      const stateKey = isDownloading
        ? 'downloading'
        : apkError
          ? `err:${apkError}`
          : hasApkUpdate
            ? `apk:${status.apkUpdate.versionCode}`
            : hasWebUpdate
              ? `web:${status.pendingWebVersion || ''}`
              : '';

      if (!stateKey || (!isDownloading && !apkError && dismissedKey === stateKey)) {
        banner.classList.add('hidden');
        return;
      }

      banner.classList.remove('hidden');
      banner.classList.toggle('is-web-ready', hasWebUpdate && !hasApkUpdate && !isDownloading && !apkError);
      dismissBtn.classList.toggle('hidden', isDownloading);

      if (isDownloading) {
        const pct = Number.isFinite(Number(status.apkDownloadProgress))
          ? Math.max(0, Math.min(100, Math.round(Number(status.apkDownloadProgress))))
          : 0;
        titleEl.textContent = '⏳ Downloading App Update...';
        descEl.textContent = pct > 0 ? `${pct}% complete — installer will open automatically` : 'Connecting to server...';
        actionBtn.textContent = `${pct}%`;
        actionBtn.disabled = true;
      } else if (apkError) {
        titleEl.textContent = '⚠️ App Update Failed';
        descEl.textContent = apkError;
        actionBtn.textContent = '↻ Retry Update';
        actionBtn.disabled = false;
      } else if (hasApkUpdate) {
        const notes = String(status.apkUpdate.releaseNotes || '').trim();
        titleEl.textContent = `📲 New App Update v${status.apkUpdate.versionName || ''} Available`;
        descEl.textContent = notes || 'Tap Update Now to download and install the latest app version.';
        actionBtn.textContent = '⬇ Update Now';
        actionBtn.disabled = false;
      } else if (hasWebUpdate) {
        titleEl.textContent = '✨ New Features Ready';
        descEl.textContent = 'Latest app screen update downloaded automatically. Tap Reload to apply now.';
        actionBtn.textContent = '🔄 Reload Now';
        actionBtn.disabled = false;
      }
    }

    window.__onAndroidUpdateStatus = renderUpdateStatus;

    actionBtn.addEventListener('click', () => {
      if (!latestStatus || !window.AndroidApp) return;
      const hasApkUpdate =
        latestStatus.apkUpdate &&
        Number(latestStatus.apkUpdate.versionCode || 0) > Number(latestStatus.versionCode || 0);
      if ((hasApkUpdate || latestStatus.apkError) && typeof window.AndroidApp.startApkUpdate === 'function') {
        const url = (latestStatus.apkUpdate && latestStatus.apkUpdate.apkUrl) || '/download/app.apk';
        window.AndroidApp.startApkUpdate(url);
      } else if (latestStatus.webUpdateReady && typeof window.AndroidApp.reloadLatestApp === 'function') {
        window.AndroidApp.reloadLatestApp();
      }
    });

    dismissBtn.addEventListener('click', () => {
      if (latestStatus) {
        const hasApkUpdate =
          latestStatus.apkUpdate &&
          Number(latestStatus.apkUpdate.versionCode || 0) > Number(latestStatus.versionCode || 0);
        dismissedKey = hasApkUpdate
          ? `apk:${latestStatus.apkUpdate.versionCode}`
          : latestStatus.webUpdateReady
            ? `web:${latestStatus.pendingWebVersion || ''}`
            : '';
      }
      banner.classList.add('hidden');
    });

    if (window.AndroidApp && typeof window.AndroidApp.getAppVersionInfo === 'function') {
      try {
        renderUpdateStatus(window.AndroidApp.getAppVersionInfo());
      } catch {
        // ignore
      }
      if (typeof window.AndroidApp.checkForUpdates === 'function') {
        window.AndroidApp.checkForUpdates();
      }
    }
  }
  initAndroidInAppUpdater();

  window.addEventListener('beforeprint', renderPrintPages);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && currentView === 'editor' && Calc.hasWrittenItem(state.items)) {
      flushPendingAutoSave({ keepalive: true });
    }
  });
  window.addEventListener('pagehide', () => {
    if (currentView === 'editor' && Calc.hasWrittenItem(state.items)) {
      flushPendingAutoSave({ keepalive: true });
    }
  });
  window.addEventListener('online', () => {
    runtimeApiBaseOverride = '';
    if (!activeSavePromise && !activeDeletePromise) {
      syncWithServer({ timeoutMs: 25000 });
    }
  });
  window.addEventListener('offline', () => {
    syncOnline = false;
    syncConnecting = false;
    refreshCountsFromCurrentState();
  });
  window.addEventListener('focus', () => {
    if (!activeSavePromise && !activeDeletePromise && !activeSyncPromise) {
      syncWithServer({ timeoutMs: 25000 });
    }
  });
  setInterval(() => {
    if (
      !syncOnline &&
      isDeviceNetworkOnline() &&
      document.visibilityState === 'visible' &&
      !activeSavePromise &&
      !activeDeletePromise &&
      !activeSyncPromise
    ) {
      syncWithServer({ timeoutMs: 15000 });
    }
  }, 10000);
})();
