(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuotationPdf = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const A5_WIDTH_PT = 419.53;
  const A5_HEIGHT_PT = 595.28;
  const CANVAS_W = 1166;
  const CANVAS_H = 1654;
  const ITEMS_PER_PAGE = 28;

  function wrapLines(ctx, text, maxWidth) {
    const rawLines = String(text || '').split(/\r?\n/);
    const out = [];
    for (const raw of rawLines) {
      const words = raw.split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        out.push('');
        continue;
      }
      let current = words[0];
      for (let i = 1; i < words.length; i += 1) {
        const candidate = `${current} ${words[i]}`;
        if (ctx.measureText(candidate).width <= maxWidth) {
          current = candidate;
        } else {
          out.push(current);
          current = words[i];
        }
      }
      out.push(current);
    }
    return out.length ? out : [''];
  }

  function dataUrlToUint8Array(dataUrl) {
    const base64 = dataUrl.split(',')[1] || '';
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function buildPdfFromJpegPages(pages) {
    const encoder = new TextEncoder();
    const chunks = [];
    let offset = 0;
    const offsets = [0];

    function pushBytes(arr) {
      chunks.push(arr);
      offset += arr.length;
    }

    function pushText(str) {
      pushBytes(encoder.encode(str));
    }

    function startObj(id) {
      offsets[id] = offset;
      pushText(`${id} 0 obj\n`);
    }

    pushText('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    const pageCount = pages.length;
    const pageObjIds = [];
    const contentObjIds = [];
    const imgObjIds = [];
    let nextId = 3;
    for (let i = 0; i < pageCount; i += 1) {
      pageObjIds.push(nextId++);
      contentObjIds.push(nextId++);
      imgObjIds.push(nextId++);
    }

    startObj(1);
    pushText('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    startObj(2);
    pushText(`<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`);

    for (let i = 0; i < pageCount; i += 1) {
      const pId = pageObjIds[i];
      const cId = contentObjIds[i];
      const imId = imgObjIds[i];
      const page = pages[i];

      startObj(pId);
      pushText(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A5_WIDTH_PT.toFixed(2)} ${A5_HEIGHT_PT.toFixed(2)}] ` +
          `/Resources << /XObject << /Im0 ${imId} 0 R >> >> /Contents ${cId} 0 R >>\nendobj\n`
      );

      const contentStream = `q\n${A5_WIDTH_PT.toFixed(2)} 0 0 ${A5_HEIGHT_PT.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
      startObj(cId);
      pushText(`<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

      startObj(imId);
      pushText(
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.bytes.length} >>\nstream\n`
      );
      pushBytes(page.bytes);
      pushText('\nendstream\nendobj\n');
    }

    const xrefStart = offset;
    const totalObjs = nextId;
    pushText(`xref\n0 ${totalObjs}\n`);
    pushText('0000000000 65535 f \n');
    for (let id = 1; id < totalObjs; id += 1) {
      pushText(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
    }
    pushText(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

    return new Blob(chunks, { type: 'application/pdf' });
  }

  function generateQuotationPdfBlob(quotation, Calc) {
    const totals = Calc.computeQuotationTotals(quotation.items || []);
    const filledRows = [];
    let serial = 0;
    (quotation.items || []).forEach((item, idx) => {
      const name = String((item && item.name) || '').trim();
      const linePaise = totals.lineTotalsPaise[idx] || 0;
      if (!name && linePaise === 0) return;
      serial += 1;
      const qty = Calc.parseNonNegative(item && item.qty);
      const pricePaise = Math.round(Calc.parseNonNegative(item && item.price) * 100);
      filledRows.push({
        sr: String(serial),
        name: name || 'Item',
        qty: String(qty),
        price: String(item && item.price !== undefined && String(item.price).trim() !== '' ? item.price : (pricePaise / 100)),
        total: Calc.formatInr(linePaise),
      });
    });

    const pagesRows = [];
    if (filledRows.length === 0) {
      pagesRows.push([]);
    } else {
      for (let i = 0; i < filledRows.length; i += ITEMS_PER_PAGE) {
        pagesRows.push(filledRows.slice(i, i + ITEMS_PER_PAGE));
      }
    }

    const jpegPages = pagesRows.map((chunk, pageIdx) => {
      const canvas = document.createElement('canvas');
      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;
      const ctx = canvas.getContext('2d');

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      const padX = 36;
      const contentW = CANVAS_W - padX * 2;
      let y = 48;

      // Badge
      ctx.fillStyle = '#fffbeb';
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(padX, y, 420, 26, 13);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#92400e';
      ctx.font = '700 14px sans-serif';
      ctx.fillText('QUOTATION / ESTIMATE ONLY · NOT AN OFFICIAL BILL', padX + 14, y + 18);

      // Right meta (Quotation No. + Date)
      ctx.fillStyle = '#475569';
      ctx.font = '700 18px sans-serif';
      ctx.fillText('Quotation No.', CANVAS_W - padX - 280, y + 16);
      ctx.fillText('Date', CANVAS_W - padX - 135, y + 16);

      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#cbd5e1';
      ctx.beginPath();
      ctx.roundRect(CANVAS_W - padX - 280, y + 24, 110, 38, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#1e3a8a';
      ctx.font = '800 24px sans-serif';
      ctx.fillText(String(quotation.quoteNo || '1'), CANVAS_W - padX - 266, y + 51);

      ctx.fillStyle = '#0f172a';
      ctx.font = '600 22px sans-serif';
      const formattedDate =
        Calc && typeof Calc.formatDateDDMMYYYY === 'function'
          ? Calc.formatDateDDMMYYYY(quotation.quoteDate || '')
          : String(quotation.quoteDate || '');
      ctx.fillText(formattedDate, CANVAS_W - padX - 135, y + 48);

      ctx.fillStyle = '#1e3a8a';
      ctx.font = '700 18px sans-serif';
      ctx.fillText(`Page ${pageIdx + 1} of ${pagesRows.length}`, CANVAS_W - padX - 135, y + 70);

      // Shop Name
      ctx.fillStyle = '#1e3a8a';
      ctx.font = '800 32px sans-serif';
      ctx.fillText('Kashish Night Wear', padX, y + 60);

      y += 84;
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(padX, y);
      ctx.lineTo(CANVAS_W - padX, y);
      ctx.stroke();

      // Customer
      y += 22;
      ctx.fillStyle = '#475569';
      ctx.font = '700 18px sans-serif';
      ctx.fillText('Customer Name & Address', padX, y);
      y += 28;
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 26px sans-serif';
      const custLines = wrapLines(ctx, String(quotation.customerDetails || '').trim() || '—', contentW);
      custLines.slice(0, 3).forEach((line) => {
        ctx.fillText(line, padX, y);
        y += 30;
      });
      y += 6;

      // Table columns
      const colSrW = 84;
      const colQtyW = 116;
      const colPriceW = 136;
      const colTotalW = 176;
      const colNameW = contentW - colSrW - colQtyW - colPriceW - colTotalW;

      const xSr = padX;
      const xName = xSr + colSrW;
      const xQty = xName + colNameW;
      const xPrice = xQty + colQtyW;
      const xTotal = xPrice + colPriceW;
      const xEnd = padX + contentW;

      function drawRowBorders(topY, rowH, fillColor) {
        if (fillColor) {
          ctx.fillStyle = fillColor;
          ctx.fillRect(xSr, topY, contentW, rowH);
        }
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(xSr, topY, contentW, rowH);
        [xName, xQty, xPrice, xTotal].forEach((vx) => {
          ctx.beginPath();
          ctx.moveTo(vx, topY);
          ctx.lineTo(vx, topY + rowH);
          ctx.stroke();
        });
      }

      function drawRightAligned(text, rightX, baselineY) {
        const w = ctx.measureText(text).width;
        ctx.fillText(text, rightX - w - 10, baselineY);
      }

      // Header row
      const headH = 40;
      drawRowBorders(y, headH, '#f1f5f9');
      ctx.fillStyle = '#334155';
      ctx.font = '700 24px sans-serif';
      const headBase = y + 28;
      ctx.fillText('Sr. No.', xSr + 8, headBase);
      ctx.fillText('Item Name', xName + 10, headBase);
      drawRightAligned('Quantity', xPrice, headBase);
      drawRightAligned('Price (₹)', xTotal, headBase);
      drawRightAligned('Total (₹)', xEnd, headBase);
      y += headH;

      // Item rows
      ctx.font = '500 25px sans-serif';
      if (chunk.length === 0) {
        const rh = 42;
        drawRowBorders(y, rh, null);
        ctx.fillStyle = '#64748b';
        ctx.fillText('No items entered', xName + 10, y + 29);
        y += rh;
      } else {
        chunk.forEach((row) => {
          const wrappedName = wrapLines(ctx, row.name, colNameW - 20);
          const lineCount = Math.min(2, wrappedName.length);
          const rh = lineCount === 1 ? 37 : 64;
          drawRowBorders(y, rh, null);
          ctx.fillStyle = '#0f172a';
          const srW = ctx.measureText(row.sr).width;
          ctx.fillText(row.sr, xSr + (colSrW - srW) / 2, y + 27);
          wrappedName.slice(0, 2).forEach((ln, li) => {
            ctx.fillText(ln, xName + 10, y + 27 + li * 27);
          });
          drawRightAligned(row.qty, xPrice, y + 27);
          drawRightAligned(row.price, xTotal, y + 27);
          ctx.font = '700 25px sans-serif';
          drawRightAligned(row.total, xEnd, y + 27);
          ctx.font = '500 25px sans-serif';
          y += rh;
        });
      }

      // Grand Total in tfoot on last page (leave ~2 lines gap and render bold)
      const isLast = pageIdx === pagesRows.length - 1;
      if (isLast) {
        y += 38;
        const footH = 44;
        ctx.fillStyle = '#eff6ff';
        ctx.fillRect(xSr, y, contentW, footH);
        ctx.strokeStyle = '#1e3a8a';
        ctx.lineWidth = 2;
        ctx.strokeRect(xSr, y, contentW, footH);
        [xQty, xPrice, xTotal].forEach((vx) => {
          ctx.beginPath();
          ctx.moveTo(vx, y);
          ctx.lineTo(vx, y + footH);
          ctx.stroke();
        });
        ctx.fillStyle = '#1e3a8a';
        ctx.font = '800 26px sans-serif';
        ctx.fillText('Grand Total', xSr + 10, y + 30);
        drawRightAligned(String(totals.totalQty), xPrice, y + 30);
        drawRightAligned(Calc.formatInr(totals.grandTotalPaise), xEnd, y + 30);
        y += footH + 14;

        const noteText = String(quotation.note || '').trim();
        if (noteText) {
          ctx.fillStyle = '#334155';
          ctx.font = '600 20px sans-serif';
          ctx.fillText(`Note: ${noteText}`, padX, y + 18);
          y += 28;
        }

        ctx.fillStyle = '#fffbeb';
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(padX, y, contentW, 34, 8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#92400e';
        ctx.font = '600 15px sans-serif';
        ctx.fillText(
          'Disclaimer: This document is a Quotation / Rough Estimate only and is NOT an official tax invoice or legal bill.',
          padX + 12,
          y + 22
        );
      } else {
        ctx.fillStyle = '#64748b';
        ctx.font = '600 18px sans-serif';
        ctx.fillText(`Page ${pageIdx + 1} of ${pagesRows.length} (continued...)`, padX, y + 26);
      }

      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      return { width: CANVAS_W, height: CANVAS_H, bytes: dataUrlToUint8Array(dataUrl) };
    });

    return buildPdfFromJpegPages(jpegPages);
  }

  return {
    generateQuotationPdfBlob,
    buildPdfFromJpegPages,
  };
});
