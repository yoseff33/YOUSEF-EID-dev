/**
 * ============================================================
 *  نظام فواتير ومخزون - مؤسسة يوسف عيد المطيري
 *  يعتمد على التخزين المحلي (LocalStorage) بدون خادم
 *  QR:
 *   - يولّد TLV المرحلة الأولى (5 وسوم Base64) عند توفر رقم ضريبي (15 رقمًا) وإجمالي > 0.
 *   - يدمج بيانات المرحلة الثانية (الوسوم 6-9) فقط إذا وردت من خادم آمن (zatcaPhase2).
 *   - وإلا يولّد JSON داخلي غير ضريبي لتعريف الفاتورة دون بيانات عميل.
 * ============================================================
 */

(() => {
  'use strict';

  const BUSINESS = Object.freeze({
    name: 'مؤسسة يوسف عيد المطيري لقطع غيار السيارات',
    commercialRegistration: '7054534024',
    address: 'C2MH+P5، الصناعية، حفر الباطن 39925'
  });

  const STORAGE_KEYS = Object.freeze({
    settings: 'yousefAutoPartsInvoiceSettingsV2',
    history: 'yousefAutoPartsInvoiceHistoryV2',
    products: 'yousefAutoPartsProductsV1',
    movements: 'yousefAutoPartsMovementsV1'
  });

  const LEGACY_STORAGE_KEYS = Object.freeze({
    settings: 'yousefAutoPartsInvoiceSettingsV1',
    history: 'yousefAutoPartsInvoiceHistoryV1'
  });

  const MAX_HISTORY = 250;
  const MAX_MOVEMENTS = 1500;
  const MAX_REVISIONS_PER_INVOICE = 20;

  /* ==========================================================
     1. التخزين المحلي والترحيل
     ========================================================== */
  const Storage = {
    write(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (error) {
        console.error('تعذر حفظ البيانات محليًا', error);
        UI.showStatus(
          'مساحة الحفظ في المتصفح ممتلئة. نزّل نسخة احتياطية ثم احذف بعض الفواتير القديمة.',
          true
        );
        return false;
      }
    },

    read(key, fallback = null) {
      try {
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (error) {
        console.warn('تعذر قراءة البيانات المحلية', error);
        return fallback;
      }
    },

    normalizeZatcaPhase2(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const xmlHash = String(raw.xmlHash || '').trim();
      const signature = String(raw.signature || '').trim();
      const publicKey = String(raw.publicKey || '').trim();
      const caSignature = String(raw.caSignature || '').trim();
      const clearanceStatus = String(raw.clearanceStatus || 'not_integrated').trim();
      if (!xmlHash && !signature && !publicKey && !caSignature) return null;
      return {
        xmlHash,
        signature,
        publicKey,
        caSignature,
        clearanceStatus
      };
    },

    normalizeHistoryEntry(raw, fallbackIndex = 0) {
      const entry = raw && typeof raw === 'object' ? raw : {};
      const items = Array.isArray(entry.items)
        ? entry.items.map((it) => ({
            productId: String(it?.productId || ''),
            partNumber: String(it?.partNumber || '').trim(),
            description: String(it?.description || '').trim(),
            quantity: Utils.positive(it?.quantity, 1),
            unitPrice: Utils.nonNegative(it?.unitPrice, 0)
          }))
        : [];

      const createdAt = entry.createdAt || entry.savedAt || new Date().toISOString();
      const updatedAt = entry.updatedAt || entry.savedAt || createdAt;
      const invoiceId =
        String(entry.invoiceId || entry.id || '').trim() ||
        `inv-legacy-${String(entry.number || fallbackIndex).replace(/[^a-zA-Z0-9_-]/g, '')}-${createdAt}`;

      return {
        ...entry,
        version: Number(entry.version) || 2,
        invoiceId,
        id: invoiceId,
        title: String(entry.title || 'فاتورة ضريبية مبسطة'),
        number: String(entry.number || '').trim() || Utils.generateInvoiceNumber(),
        date: String(entry.date || Utils.todayIso()),
        time: String(entry.time || Utils.currentTimeIso()),
        customerName: String(entry.customerName || '').trim(),
        whatsappNumber: Utils.normalizeWhatsapp(entry.whatsappNumber || ''),
        vatNumber: String(entry.vatNumber || '').replace(/\D/g, '').slice(0, 15),
        taxRate: Utils.clamp(entry.taxRate ?? 15, 0, 100),
        taxIncluded: entry.taxIncluded !== false,
        terms: String(entry.terms || ''),
        inventoryCommitted: Boolean(entry.inventoryCommitted),
        inventoryCommittedAt: String(entry.inventoryCommittedAt || ''),
        items,
        totals: {
          subtotal: Number(entry.totals?.subtotal) || 0,
          tax: Number(entry.totals?.tax) || 0,
          total: Number(entry.totals?.total) || 0
        },
        createdAt,
        updatedAt,
        savedAt: entry.savedAt || updatedAt,
        revisionHistory: Array.isArray(entry.revisionHistory)
          ? entry.revisionHistory.slice(0, MAX_REVISIONS_PER_INVOICE)
          : [],
        zatcaPhase2: this.normalizeZatcaPhase2(entry.zatcaPhase2)
      };
    },

    readHistory() {
      const current = this.read(STORAGE_KEYS.history, null);
      if (Array.isArray(current)) {
        let migrated = false;
        const normalized = current.map((item, idx) => {
          const norm = this.normalizeHistoryEntry(item, idx);
          if (
            !item?.invoiceId ||
            !item?.createdAt ||
            !Array.isArray(item?.revisionHistory)
          ) {
            migrated = true;
          }
          return norm;
        });
        if (migrated) {
          this.write(STORAGE_KEYS.history, normalized);
        }
        return normalized;
      }

      const old = this.read(LEGACY_STORAGE_KEYS.history, []);
      return Array.isArray(old)
        ? old.map((item, idx) => this.normalizeHistoryEntry(item, idx))
        : [];
    }
  };

  /* ==========================================================
     2. دوال مساعدة
     ========================================================== */
  const Utils = {
    toLatinDigits(value) {
      const arabic = '٠١٢٣٤٥٦٧٨٩';
      const persian = '۰۱۲۳۴۵۶۷۸۹';
      return String(value ?? '')
        .replace(/[٠-٩]/g, (d) => String(arabic.indexOf(d)))
        .replace(/[۰-۹]/g, (d) => String(persian.indexOf(d)));
    },

    normalizeWhatsapp(value) {
      let digits = this.toLatinDigits(value).replace(/\D/g, '');
      if (digits.startsWith('00')) digits = digits.slice(2);
      if (digits.startsWith('05') && digits.length === 10) {
        digits = `966${digits.slice(1)}`;
      } else if (digits.startsWith('5') && digits.length === 9) {
        digits = `966${digits}`;
      }
      return digits.slice(0, 15);
    },

    makeId(prefix) {
      if (window.crypto?.randomUUID) {
        return `${prefix}-${window.crypto.randomUUID()}`;
      }
      return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    },

    generateInvoiceNumber() {
      const now = new Date();
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      const rnd = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
      return `INV-${y}${m}${d}-${rnd}`;
    },

    todayIso() {
      const now = new Date();
      return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 10);
    },

    currentTimeIso() {
      const now = new Date();
      return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    },

    formatDate(value) {
      if (!value) return '—';
      const date = new Date(`${value}T12:00:00`);
      if (Number.isNaN(date.getTime())) return String(value);
      return new Intl.DateTimeFormat('en-GB', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(date);
    },

    formatTime(value) {
      if (!value) return '—';
      const match = String(value).match(/^(\d{1,2}):(\d{2})/);
      return match ? `${match[1].padStart(2, '0')}:${match[2]}` : '—';
    },

    formatDateTime(value) {
      const date = new Date(value || Date.now());
      if (Number.isNaN(date.getTime())) return '—';
      return new Intl.DateTimeFormat('en-GB', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(date);
    },

    formatMoney(value) {
      return `${this.formatNumber(value)} ريال`;
    },

    formatNumber(value) {
      return new Intl.NumberFormat('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }).format(Number(value) || 0);
    },

    formatQuantity(value) {
      return new Intl.NumberFormat('en-US', {
        maximumFractionDigits: 2
      }).format(Number(value) || 0);
    },

    roundQty(value) {
      return Math.round((Number(value) || 0) * 1000) / 1000;
    },

    roundMoney(value) {
      return Math.round((Number(value) || 0) * 100) / 100;
    },

    nonNegative(value, fallback) {
      const n = Number(value);
      return Number.isFinite(n) && n >= 0 ? n : fallback;
    },

    positive(value, fallback) {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    },

    clamp(value, min, max) {
      const n = Number(value);
      return !Number.isFinite(n) ? min : Math.min(max, Math.max(min, n));
    },

    normalizeSearch(value) {
      return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
    },

    safeFileName(value) {
      return String(value || 'invoice')
        .replace(/[\\/:*?"<>|]+/g, '-')
        .trim() || 'invoice';
    },

    escapeHtml(value) {
      return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
    },

    downloadBlob(blob, fileName) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },

    aggregateLinkedItems(items) {
      const map = new Map();
      (Array.isArray(items) ? items : []).forEach((item) => {
        if (!item?.productId) return;
        const qty = this.roundQty(this.positive(item.quantity, 1));
        map.set(item.productId, this.roundQty((map.get(item.productId) || 0) + qty));
      });
      return map;
    }
  };

  /* ==========================================================
     3. مراجع واجهة المستخدم
     ========================================================== */
  const UI = {
    els: {},

    init() {
      const ids = [
        'sellerVatNumber', 'logoUpload', 'logoStatus', 'logoPreviewWrap', 'logoPreview',
        'removeLogoBtn', 'editModeBanner', 'editModeTitle', 'editModeMeta',
        'saveEditBannerBtn', 'cancelEditBannerBtn', 'invoiceTitle', 'invoiceNumber',
        'invoiceDate', 'invoiceTime', 'customerName', 'invoiceModeStatus',
        'invoiceTimestampsHint', 'whatsappNumber', 'taxIncluded', 'taxRate',
        'itemsBody', 'addItemBtn', 'addFromInventoryBtn', 'inventoryCommitNote',
        'subtotalAmount', 'taxAmount', 'totalAmount', 'invoiceTerms', 'qrCanvas',
        'qrHint', 'qrDisclaimer', 'editActionButtons', 'saveEditsBtn', 'cancelEditBtn',
        'savePdfBtn', 'sharePdfBtn', 'printBtn', 'newInvoiceBtn', 'actionStatus',
        'productsBtn', 'openProductsBtn', 'openMovementsBtn', 'exportBackupBtn',
        'importBackupInput', 'statProducts', 'statUnits', 'statLowStock',
        'statCostValue', 'statSaleValue', 'lowStockPreview', 'productsModal',
        'closeProductsBtn', 'productForm', 'productId', 'productName',
        'productPartNumber', 'productBarcode', 'productBrand', 'productCostPrice',
        'productSalePrice', 'productStock', 'productMinStock', 'productVehicles',
        'productShelf', 'productNotes', 'resetProductBtn', 'productSearch',
        'exportProductsCsvBtn', 'productsBody', 'productsEmpty', 'productPickerModal',
        'closePickerBtn', 'pickerSearch', 'pickerList', 'movementsModal',
        'closeMovementsBtn', 'movementsList', 'historyBtn', 'historyModal',
        'closeHistoryBtn', 'historySearch', 'historyList', 'revisionsModal',
        'closeRevisionsBtn', 'revisionsSubtitle', 'revisionsList',
        'invoicePrintContainer'
      ];
      ids.forEach((id) => {
        this.els[id] = document.getElementById(id);
      });
    },

    showStatus(message, isError = false) {
      if (!this.els.actionStatus) return;
      this.els.actionStatus.textContent = message;
      this.els.actionStatus.style.color = isError ? '#b42318' : '#174f86';
    },

    openModal(modal) {
      if (!modal) return;
      modal.classList.add('active');
      modal.setAttribute('aria-hidden', 'false');
      document.body.classList.add('modal-open');
    },

    closeModal(modal) {
      if (!modal) return;
      modal.classList.remove('active');
      modal.setAttribute('aria-hidden', 'true');
      if (!document.querySelector('.modal.active')) {
        document.body.classList.remove('modal-open');
      }
    },

    resetProductForm() {
      const f = this.els;
      f.productForm.reset();
      f.productId.value = '';
      f.productCostPrice.value = '0';
      f.productSalePrice.value = '0';
      f.productStock.value = '0';
      f.productMinStock.value = '2';
      f.productName.focus();
    }
  };

  /* ==========================================================
     4. إدارة المخزون وحركاته
     ========================================================== */
  const Inventory = {
    products: [],
    movements: [],

    load() {
      this.products = Storage.read(STORAGE_KEYS.products, [])
        .map(this.normalizeProduct)
        .filter((p) => p.id && p.name);
      this.movements = Storage.read(STORAGE_KEYS.movements, []).slice(0, MAX_MOVEMENTS);
    },

    save() {
      return (
        Storage.write(STORAGE_KEYS.products, this.products) &&
        Storage.write(STORAGE_KEYS.movements, this.movements.slice(0, MAX_MOVEMENTS))
      );
    },

    normalizeProduct(p) {
      return {
        id: String(p.id || Utils.makeId('prd')),
        name: String(p.name || '').trim(),
        partNumber: String(p.partNumber || '').trim(),
        barcode: String(p.barcode || '').trim(),
        brand: String(p.brand || '').trim(),
        vehicles: String(p.vehicles || '').trim(),
        costPrice: Utils.nonNegative(p.costPrice, 0),
        salePrice: Utils.nonNegative(p.salePrice, 0),
        stock: Utils.nonNegative(p.stock, 0),
        minStock: Utils.nonNegative(p.minStock, 0),
        shelf: String(p.shelf || '').trim(),
        notes: String(p.notes || '').trim(),
        createdAt: p.createdAt || new Date().toISOString(),
        updatedAt: p.updatedAt || new Date().toISOString()
      };
    },

    find(id) {
      return this.products.find((p) => p.id === id) || null;
    },

    recordMovement(
      { product, type, quantity, beforeStock, afterStock, invoiceNumber = '', note = '' },
      persist = true
    ) {
      this.movements.unshift({
        id: Utils.makeId('mov'),
        productId: product.id,
        productName: product.name,
        partNumber: product.partNumber,
        type,
        quantity: Utils.roundQty(quantity),
        beforeStock: Utils.roundQty(beforeStock),
        afterStock: Utils.roundQty(afterStock),
        invoiceNumber,
        note,
        createdAt: new Date().toISOString()
      });
      if (persist) this.save();
    },

    getStats() {
      return this.products.reduce(
        (acc, p) => {
          acc.units += p.stock;
          acc.cost += p.stock * p.costPrice;
          acc.sale += p.stock * p.salePrice;
          if (p.stock <= p.minStock) acc.low += 1;
          return acc;
        },
        { units: 0, cost: 0, sale: 0, low: 0 }
      );
    },

    getLowProducts() {
      return this.products
        .filter((p) => p.stock <= p.minStock)
        .sort((a, b) => a.stock - b.stock)
        .slice(0, 6);
    },

    stockStatus(p) {
      if (p.stock <= 0) return { label: 'منتهي', className: 'out' };
      if (p.stock <= p.minStock) return { label: 'منخفض', className: 'low' };
      return { label: 'متوفر', className: 'available' };
    },

    search(query) {
      const q = Utils.normalizeSearch(query);
      if (!q) return this.products;
      return this.products.filter((p) =>
        Utils.normalizeSearch(
          [p.name, p.partNumber, p.barcode, p.brand, p.vehicles, p.shelf, p.notes].join(' ')
        ).includes(q)
      );
    }
  };

  /* ==========================================================
     5. إدارة الفواتير والتعديلات
     ========================================================== */
  const Invoice = {
    state: {
      items: [],
      nextItemId: 1,
      logoDataUrl: '',
      qrText: '',
      qrMode: 'internal',
      activeInvoiceId: null,
      editingInvoiceId: null,
      invoiceCommitted: false,
      inventoryCommittedAt: '',
      createdAt: '',
      updatedAt: '',
      revisionHistory: [],
      zatcaPhase2: null
    },

    isEditing() {
      return Boolean(this.state.editingInvoiceId);
    },

    updateModeUI() {
      const f = UI.els;
      const editing = this.isEditing();
      const committed = this.state.invoiceCommitted;
      f.editModeBanner.hidden = !editing;
      f.editActionButtons.hidden = !editing;

      if (editing) {
        const num = f.invoiceNumber.value.trim() || '—';
        f.editModeTitle.textContent = `أنت تقوم حاليًا بتعديل الفاتورة المحفوظة: ${num}`;
        f.editModeMeta.textContent = committed
          ? 'معتمدة مخزنيًا: عند الحفظ يُسوّى فرق الكميات فقط دون تكرار الفاتورة.'
          : 'غير معتمدة مخزنيًا: حفظ التعديلات يحدث بياناتها دون خصم المخزون حتى اعتمادها.';
        f.invoiceModeStatus.textContent = committed
          ? 'وضع تعديل فاتورة محفوظة (معتمدة مخزنيًا)'
          : 'وضع تعديل فاتورة محفوظة (غير معتمدة مخزنيًا)';
        f.invoiceModeStatus.className = 'invoice-mode-pill editing';
        f.savePdfBtn.textContent = committed ? 'حفظ التعديلات وتنزيل PDF' : 'اعتماد البيع وحفظ PDF';
        f.sharePdfBtn.textContent = committed ? 'حفظ التعديلات وإرسال واتساب' : 'اعتماد البيع وإرسال واتساب';
        f.printBtn.textContent = committed ? 'حفظ التعديلات والطباعة' : 'اعتماد البيع والطباعة';
      } else {
        f.invoiceModeStatus.textContent = committed
          ? 'فاتورة محفوظة ومعتمدة مخزنيًا'
          : 'فاتورة جديدة (غير محفوظة في السجل بعد)';
        f.invoiceModeStatus.className = committed
          ? 'invoice-mode-pill committed'
          : 'invoice-mode-pill';
        f.savePdfBtn.textContent = 'حفظ PDF واعتماد البيع';
        f.sharePdfBtn.textContent = 'إرسال الفاتورة واتساب واعتماد البيع';
        f.printBtn.textContent = 'طباعة واعتماد البيع';
      }

      if (this.state.createdAt) {
        const updatedPart =
          this.state.updatedAt && this.state.updatedAt !== this.state.createdAt
            ? ` — آخر تعديل: ${Utils.formatDateTime(this.state.updatedAt)}`
            : '';
        f.invoiceTimestampsHint.textContent = `تاريخ الإنشاء: ${Utils.formatDateTime(this.state.createdAt)}${updatedPart}`;
      } else {
        f.invoiceTimestampsHint.textContent =
          'تاريخ الإنشاء وآخر تعديل يُسجلان تلقائيًا بشكل مستقل عن تاريخ البيع.';
      }
    },

    addItem(item = {}) {
      this.state.items.push({
        id: this.state.nextItemId++,
        productId: String(item.productId || ''),
        partNumber: String(item.partNumber || ''),
        description: String(item.description || ''),
        quantity: Utils.positive(item.quantity, 1),
        unitPrice: Utils.nonNegative(item.unitPrice, 0)
      });
      this.renderItems();
      this.recalculate();
    },

    calculateItem(item, customTaxRate = null, customTaxIncluded = null) {
      const rate =
        Utils.clamp(customTaxRate !== null ? customTaxRate : UI.els.taxRate.value, 0, 100) / 100;
      const included =
        customTaxIncluded !== null ? customTaxIncluded : UI.els.taxIncluded.checked;
      const gross =
        Utils.nonNegative(item.unitPrice, 0) * Utils.positive(item.quantity, 1);

      if (included && rate > 0) {
        const subtotal = gross / (1 + rate);
        return { subtotal, tax: gross - subtotal, total: gross };
      }
      const tax = gross * rate;
      return { subtotal: gross, tax, total: gross + tax };
    },

    getTotals(items = this.state.items, customTaxRate = null, customTaxIncluded = null) {
      return items.reduce(
        (acc, item) => {
          const v = this.calculateItem(item, customTaxRate, customTaxIncluded);
          acc.subtotal += v.subtotal;
          acc.tax += v.tax;
          acc.total += v.total;
          return acc;
        },
        { subtotal: 0, tax: 0, total: 0 }
      );
    },

    recalculate() {
      this.updateRowAmounts();
      const t = this.getTotals();
      UI.els.subtotalAmount.textContent = Utils.formatMoney(t.subtotal);
      UI.els.taxAmount.textContent = Utils.formatMoney(t.tax);
      UI.els.totalAmount.textContent = Utils.formatMoney(t.total);
    },

    updateRowAmounts() {
      UI.els.itemsBody.querySelectorAll('tr[data-id]').forEach((row) => {
        const item = this.state.items.find((it) => it.id === Number(row.dataset.id));
        if (!item) return;
        const v = this.calculateItem(item);
        row.querySelector('[data-value="subtotal"]').textContent = Utils.formatNumber(v.subtotal);
        row.querySelector('[data-value="tax"]').textContent = Utils.formatNumber(v.tax);
        row.querySelector('[data-value="total"]').textContent = Utils.formatNumber(v.total);
      });
    },

    renderItems() {
      const fragment = document.createDocumentFragment();
      this.state.items.forEach((item, index) => {
        const product = item.productId ? Inventory.find(item.productId) : null;
        const linked = Boolean(product);
        const missingLinked = Boolean(item.productId && !product);
        const stockText = linked
          ? `<small class="linked-stock ${product.stock <= product.minStock ? 'low' : ''}">من المخزون — المتوفر ${Utils.formatQuantity(product.stock)}</small>`
          : missingLinked
            ? '<small class="linked-stock low">تنبيه: هذا المنتج حُذف من المخزون</small>'
            : '<small class="manual-item-label">بند يدوي</small>';

        const tr = document.createElement('tr');
        tr.dataset.id = item.id;
        tr.innerHTML = `
          <td>${index + 1}</td>
          <td><input class="part-number-input" data-field="partNumber" value="${Utils.escapeHtml(item.partNumber)}" maxlength="60" placeholder="اختياري" ${linked ? 'readonly' : ''}></td>
          <td><input class="description-input" data-field="description" value="${Utils.escapeHtml(item.description)}" maxlength="160" placeholder="اسم القطعة أو وصفها" ${linked ? 'readonly' : ''}>${stockText}</td>
          <td><input class="latin-digits" lang="en-US" dir="ltr" data-field="quantity" type="number" min="0.01" step="0.01" value="${item.quantity}"></td>
          <td><input class="latin-digits" lang="en-US" dir="ltr" data-field="unitPrice" type="number" min="0" step="0.01" value="${item.unitPrice}"></td>
          <td class="amount-cell" data-value="subtotal">0.00</td>
          <td class="amount-cell" data-value="tax">0.00</td>
          <td class="amount-cell" data-value="total">0.00</td>
          <td><button class="delete-item" data-delete-item type="button" aria-label="حذف البند">×</button></td>
        `;
        fragment.appendChild(tr);
      });
      UI.els.itemsBody.innerHTML = '';
      UI.els.itemsBody.appendChild(fragment);
      this.updateRowAmounts();
    },

    getInvoiceData() {
      const nowIso = new Date().toISOString();
      const invoiceId =
        this.state.editingInvoiceId || this.state.activeInvoiceId || Utils.makeId('inv');

      return {
        version: 2,
        invoiceId,
        id: invoiceId,
        title: UI.els.invoiceTitle.value.trim() || 'فاتورة ضريبية مبسطة',
        number: UI.els.invoiceNumber.value.trim() || Utils.generateInvoiceNumber(),
        date: UI.els.invoiceDate.value || Utils.todayIso(),
        time: UI.els.invoiceTime.value || Utils.currentTimeIso(),
        customerName: UI.els.customerName.value.trim(),
        whatsappNumber: Utils.normalizeWhatsapp(UI.els.whatsappNumber.value),
        vatNumber: UI.els.sellerVatNumber.value.trim(),
        taxRate: Utils.clamp(UI.els.taxRate.value, 0, 100),
        taxIncluded: UI.els.taxIncluded.checked,
        terms: UI.els.invoiceTerms.value.trim(),
        logoDataUrl: this.state.logoDataUrl,
        inventoryCommitted: Boolean(this.state.invoiceCommitted),
        inventoryCommittedAt: this.state.inventoryCommittedAt || '',
        items: this.state.items.map((item) => ({
          productId: String(item.productId || ''),
          partNumber: String(item.partNumber || '').trim(),
          description: String(item.description || '').trim(),
          quantity: Utils.positive(item.quantity, 1),
          unitPrice: Utils.nonNegative(item.unitPrice, 0)
        })),
        totals: this.getTotals(),
        createdAt: this.state.createdAt || nowIso,
        updatedAt: nowIso,
        savedAt: nowIso,
        revisionHistory: Array.isArray(this.state.revisionHistory)
          ? [...this.state.revisionHistory]
          : [],
        zatcaPhase2: Storage.normalizeZatcaPhase2(this.state.zatcaPhase2)
      };
    },

    validate(existingEntry = null) {
      const f = UI.els;
      if (!f.invoiceNumber.value.trim()) {
        UI.showStatus('أدخل رقم الفاتورة.', true);
        f.invoiceNumber.focus();
        return false;
      }

      const hasValidItem = this.state.items.some(
        (item) =>
          (item.description.trim() || item.partNumber.trim()) &&
          Utils.nonNegative(item.unitPrice, 0) > 0
      );
      if (!hasValidItem) {
        UI.showStatus('أضف بندًا واحدًا على الأقل مع رقم قطعة أو وصف وسعر.', true);
        return false;
      }

      const vat = f.sellerVatNumber.value.trim();
      if (vat && vat.length !== 15) {
        UI.showStatus('الرقم الضريبي يجب أن يتكون من 15 رقمًا.', true);
        f.sellerVatNumber.focus();
        return false;
      }

      const isAlreadyCommitted = Boolean(
        existingEntry?.inventoryCommitted || this.state.invoiceCommitted
      );
      const oldMap =
        isAlreadyCommitted && existingEntry
          ? Utils.aggregateLinkedItems(existingEntry.items)
          : new Map();
      const newMap = Utils.aggregateLinkedItems(this.state.items);

      for (const productId of new Set([...oldMap.keys(), ...newMap.keys()])) {
        const oldQty = oldMap.get(productId) || 0;
        const newQty = newMap.get(productId) || 0;
        const diff = Utils.roundQty(newQty - oldQty);
        const product = Inventory.find(productId);

        if (!product) {
          if (newQty > 0 && diff !== 0) {
            UI.showStatus('أحد المنتجات المرتبطة بالمخزون محذوف ولا يمكن تعديل كميته.', true);
            return false;
          }
          if (oldQty > 0 && newQty === 0) {
            UI.showStatus('أحد المنتجات المحذوفة من الفاتورة غير موجود في المخزون لإعادة كميته.', true);
            return false;
          }
          continue;
        }

        if (!isAlreadyCommitted && newQty > product.stock) {
          UI.showStatus(
            `الكمية المطلوبة من "${product.name}" أكبر من المتوفر (${Utils.formatQuantity(product.stock)}).`,
            true
          );
          return false;
        }
        if (isAlreadyCommitted && diff > 0 && diff > product.stock) {
          UI.showStatus(
            `الزيادة المطلوبة من "${product.name}" (${Utils.formatQuantity(diff)}) أكبر من المتوفر (${Utils.formatQuantity(product.stock)}).`,
            true
          );
          return false;
        }
      }
      return true;
    },

    buildDiffSummary(beforeEntry, afterData) {
      const changes = [];
      if ((beforeEntry.number || '') !== (afterData.number || '')) {
        changes.push(`تغيير رقم الفاتورة من ${beforeEntry.number} إلى ${afterData.number}`);
      }
      if (
        (beforeEntry.date || '') !== (afterData.date || '') ||
        (beforeEntry.time || '') !== (afterData.time || '')
      ) {
        changes.push(
          `تغيير تاريخ/وقت البيع من ${beforeEntry.date} ${beforeEntry.time} إلى ${afterData.date} ${afterData.time}`
        );
      }
      if ((beforeEntry.customerName || '') !== (afterData.customerName || '')) {
        changes.push(
          `تغيير اسم العميل من "${beforeEntry.customerName || 'فارغ'}" إلى "${afterData.customerName || 'فارغ'}"`
        );
      }
      if (
        Utils.roundMoney(beforeEntry.totals?.total) !==
        Utils.roundMoney(afterData.totals?.total)
      ) {
        changes.push(
          `تغيير الإجمالي من ${Utils.formatMoney(beforeEntry.totals?.total || 0)} إلى ${Utils.formatMoney(afterData.totals?.total || 0)}`
        );
      }

      const oldItems = beforeEntry.items || [];
      const newItems = afterData.items || [];
      const maxLen = Math.max(oldItems.length, newItems.length);
      for (let i = 0; i < maxLen; i++) {
        const o = oldItems[i];
        const n = newItems[i];
        if (!o && n) {
          changes.push(
            `إضافة بند: ${n.description || n.partNumber || 'بند'} (${n.quantity} × ${n.unitPrice})`
          );
        } else if (o && !n) {
          changes.push(
            `حذف بند: ${o.description || o.partNumber || 'بند'} (${o.quantity} × ${o.unitPrice})`
          );
        } else if (
          o.productId !== n.productId ||
          o.partNumber !== n.partNumber ||
          o.description !== n.description ||
          Utils.roundQty(o.quantity) !== Utils.roundQty(n.quantity) ||
          Utils.roundMoney(o.unitPrice) !== Utils.roundMoney(n.unitPrice)
        ) {
          changes.push(
            `تعديل البند #${i + 1}: من [${o.description || o.partNumber || 'بند'} ${o.quantity}×${o.unitPrice}] إلى [${n.description || n.partNumber || 'بند'} ${n.quantity}×${n.unitPrice}]`
          );
        }
      }
      return changes.length
        ? changes
        : ['تحديث بيانات الفاتورة دون تغيير في البنود أو الإجمالي'];
    },

    createSnapshot(entry) {
      return {
        number: entry.number,
        title: entry.title,
        date: entry.date,
        time: entry.time,
        customerName: entry.customerName || '',
        vatNumber: entry.vatNumber || '',
        taxRate: entry.taxRate,
        taxIncluded: entry.taxIncluded,
        terms: entry.terms || '',
        inventoryCommitted: Boolean(entry.inventoryCommitted),
        items: (entry.items || []).map((it) => ({ ...it })),
        totals: { ...(entry.totals || { subtotal: 0, tax: 0, total: 0 }) }
      };
    },

    persistInvoice(data, { commitIfDraft = false } = {}) {
      const history = Storage.readHistory();
      const targetId =
        this.state.editingInvoiceId || this.state.activeInvoiceId || data.invoiceId;
      const existingIndex = history.findIndex((e) => e.invoiceId === targetId);
      const existingEntry = existingIndex >= 0 ? history[existingIndex] : null;
      if (!this.validate(existingEntry)) return { ok: false, reason: 'validation' };

      const productsBackup = JSON.parse(JSON.stringify(Inventory.products));
      const movementsBackup = JSON.parse(JSON.stringify(Inventory.movements));
      const historyBackup = JSON.parse(JSON.stringify(history));

      try {
        const wasCommitted = Boolean(
          existingEntry?.inventoryCommitted || this.state.invoiceCommitted
        );
        const shouldCommitNow = wasCommitted || commitIfDraft;
        const oldMap =
          wasCommitted && existingEntry
            ? Utils.aggregateLinkedItems(existingEntry.items)
            : new Map();
        const newMap = shouldCommitNow
          ? Utils.aggregateLinkedItems(data.items)
          : new Map();
        let movementsApplied = 0;

        if (shouldCommitNow) {
          for (const productId of new Set([...oldMap.keys(), ...newMap.keys()])) {
            const oldQty = oldMap.get(productId) || 0;
            const newQty = newMap.get(productId) || 0;
            const diff = Utils.roundQty(newQty - oldQty);
            if (diff === 0) continue;

            const product = Inventory.find(productId);
            if (!product) throw new Error(`المنتج (${productId}) غير موجود`);

            const beforeStock = Utils.roundQty(product.stock);
            const afterStock = Utils.roundQty(beforeStock - diff);
            if (afterStock < 0) throw new Error(`رصيد غير كافٍ للمنتج ${product.name}`);

            product.stock = afterStock;
            product.updatedAt = data.updatedAt;
            movementsApplied++;

            Inventory.recordMovement(
              {
                product,
                type: !wasCommitted ? 'sale' : 'adjustment',
                quantity: !wasCommitted ? -newQty : -diff,
                beforeStock,
                afterStock,
                invoiceNumber: data.number,
                note: !wasCommitted
                  ? `اعتماد بيع فاتورة رقم ${data.number}`
                  : diff > 0
                    ? `تسوية تعديل (${data.number}): زيادة من ${oldQty} إلى ${newQty} (فرق -${diff})`
                    : `تسوية تعديل (${data.number}): تخفيض من ${oldQty} إلى ${newQty} (إعادة +${Math.abs(diff)})`
              },
              false
            );
          }
        }

        const nowIso = new Date().toISOString();
        const createdAt = existingEntry?.createdAt || data.createdAt || nowIso;
        const revisions = Array.isArray(existingEntry?.revisionHistory)
          ? [...existingEntry.revisionHistory]
          : [];

        if (existingEntry) {
          revisions.unshift({
            revisionId: Utils.makeId('rev'),
            invoiceNumber: data.number,
            createdAt,
            saleDate: data.date,
            saleTime: data.time,
            editedAt: nowIso,
            totalBefore: Utils.roundMoney(existingEntry.totals?.total || 0),
            totalAfter: Utils.roundMoney(data.totals?.total || 0),
            changes: this.buildDiffSummary(existingEntry, data),
            before: this.createSnapshot(existingEntry),
            after: this.createSnapshot({ ...data, inventoryCommitted: shouldCommitNow })
          });
        }

        const record = {
          ...data,
          invoiceId: existingEntry?.invoiceId || targetId,
          id: existingEntry?.invoiceId || targetId,
          createdAt,
          updatedAt: nowIso,
          savedAt: nowIso,
          inventoryCommitted: shouldCommitNow,
          inventoryCommittedAt: shouldCommitNow
            ? existingEntry?.inventoryCommittedAt || this.state.inventoryCommittedAt || nowIso
            : '',
          revisionHistory: revisions.slice(0, MAX_REVISIONS_PER_INVOICE),
          logoDataUrl: ''
        };

        const nextHistory = [...history];
        if (existingIndex >= 0) {
          nextHistory[existingIndex] = record;
        } else {
          nextHistory.unshift(record);
        }

        if (
          !Inventory.save() ||
          !Storage.write(STORAGE_KEYS.history, nextHistory.slice(0, MAX_HISTORY))
        ) {
          throw new Error('فشل الحفظ');
        }

        this.state.activeInvoiceId = record.invoiceId;
        this.state.invoiceCommitted = record.inventoryCommitted;
        this.state.inventoryCommittedAt = record.inventoryCommittedAt;
        this.state.createdAt = record.createdAt;
        this.state.updatedAt = record.updatedAt;
        this.state.revisionHistory = record.revisionHistory;
        this.updateModeUI();
        this.renderItems();

        return {
          ok: true,
          record,
          wasEdited: Boolean(existingEntry),
          movementsApplied,
          newlyCommitted: !wasCommitted && shouldCommitNow
        };
      } catch (error) {
        console.error('فشل الحفظ والتراجع:', error);
        Inventory.products = productsBackup;
        Inventory.movements = movementsBackup;
        Inventory.save();
        Storage.write(STORAGE_KEYS.history, historyBackup);
        UI.showStatus('تعذر إتمام الحفظ وتم التراجع عن التغييرات.', true);
        return { ok: false, reason: 'rollback' };
      }
    },

    loadForEdit(invoiceId) {
      const entry = Storage.readHistory().find((e) => e.invoiceId === invoiceId);
      if (!entry) {
        UI.showStatus('تعذر العثور على الفاتورة.', true);
        return false;
      }
      const f = UI.els;
      f.invoiceTitle.value = entry.title || 'فاتورة ضريبية مبسطة';
      f.invoiceNumber.value = entry.number || Utils.generateInvoiceNumber();
      f.invoiceDate.value = entry.date || Utils.todayIso();
      f.invoiceTime.value = entry.time || Utils.currentTimeIso();
      f.customerName.value = entry.customerName || '';
      f.whatsappNumber.value = entry.whatsappNumber || '';
      f.sellerVatNumber.value = String(entry.vatNumber || '')
        .replace(/\D/g, '')
        .slice(0, 15);
      f.taxRate.value = String(entry.taxRate ?? 15);
      f.taxIncluded.checked = entry.taxIncluded !== false;
      f.invoiceTerms.value = entry.terms || '';

      this.state.activeInvoiceId = entry.invoiceId;
      this.state.editingInvoiceId = entry.invoiceId;
      this.state.invoiceCommitted = Boolean(entry.inventoryCommitted);
      this.state.inventoryCommittedAt = entry.inventoryCommittedAt || '';
      this.state.createdAt = entry.createdAt || entry.savedAt || '';
      this.state.updatedAt = entry.updatedAt || entry.savedAt || '';
      this.state.revisionHistory = Array.isArray(entry.revisionHistory)
        ? [...entry.revisionHistory]
        : [];
      this.state.zatcaPhase2 = Storage.normalizeZatcaPhase2(entry.zatcaPhase2);

      this.state.items = [];
      this.state.nextItemId = 1;
      (entry.items && entry.items.length ? entry.items : [{}]).forEach((item) =>
        this.addItem(item)
      );
      this.updateModeUI();
      QR.refresh();
      UI.closeModal(UI.els.historyModal);
      UI.showStatus(`تم تحميل الفاتورة ${entry.number} للتعديل.`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return true;
    },

    resetToFreshInvoice() {
      const f = UI.els;
      f.invoiceNumber.value = Utils.generateInvoiceNumber();
      f.invoiceDate.value = Utils.todayIso();
      f.invoiceTime.value = Utils.currentTimeIso();
      f.customerName.value = '';
      f.whatsappNumber.value = '';

      this.state.items = [];
      this.state.nextItemId = 1;
      this.state.activeInvoiceId = null;
      this.state.editingInvoiceId = null;
      this.state.invoiceCommitted = false;
      this.state.inventoryCommittedAt = '';
      this.state.createdAt = '';
      this.state.updatedAt = '';
      this.state.revisionHistory = [];
      this.state.zatcaPhase2 = null;

      this.addItem({});
      this.updateModeUI();
      QR.refresh();
    },

    saveSettings() {
      Storage.write(STORAGE_KEYS.settings, {
        vatNumber: UI.els.sellerVatNumber.value.trim(),
        taxRate: Utils.clamp(UI.els.taxRate.value, 0, 100),
        taxIncluded: UI.els.taxIncluded.checked,
        invoiceTitle: UI.els.invoiceTitle.value,
        terms: UI.els.invoiceTerms.value,
        logoDataUrl: this.state.logoDataUrl
      });
    },

    loadSettings() {
      const saved =
        Storage.read(STORAGE_KEYS.settings, null) ||
        Storage.read(LEGACY_STORAGE_KEYS.settings, null);
      if (!saved || typeof saved !== 'object') return;
      const f = UI.els;
      f.sellerVatNumber.value = String(saved.vatNumber || '')
        .replace(/\D/g, '')
        .slice(0, 15);
      f.taxRate.value = String(saved.taxRate ?? 15);
      f.taxIncluded.checked = saved.taxIncluded !== false;
      f.invoiceTitle.value = String(saved.invoiceTitle || 'فاتورة ضريبية مبسطة');
      f.invoiceTerms.value = String(saved.terms || '');
      this.state.logoDataUrl = String(saved.logoDataUrl || '');
      this.updateLogoPreview();
    },

    updateLogoPreview() {
      const has = Boolean(this.state.logoDataUrl);
      UI.els.logoPreviewWrap.hidden = !has;
      if (has) {
        UI.els.logoPreview.src = this.state.logoDataUrl;
      } else {
        UI.els.logoPreview.removeAttribute('src');
      }
    },

    async handleLogoUpload(file) {
      if (!file?.type.startsWith('image/') || file.size > 2 * 1024 * 1024) {
        UI.showStatus('اختر صورة صالحة أقل من 2 ميجابايت.', true);
        return;
      }
      const reader = new FileReader();
      const dataUrl = await new Promise((res, rej) => {
        reader.onerror = rej;
        reader.onload = () => res(String(reader.result));
        reader.readAsDataURL(file);
      });
      this.state.logoDataUrl = dataUrl;
      this.updateLogoPreview();
      this.saveSettings();
    },

    removeLogo() {
      this.state.logoDataUrl = '';
      this.updateLogoPreview();
      this.saveSettings();
    }
  };

  /* ==========================================================
     6. وحدة QR (TLV المرحلة الأولى + دعم بيانات Phase 2 الواردة من خادم)
     ========================================================== */
  const QR = {
    encodeTlvBase64(fields) {
      const encoder = new TextEncoder();
      const bytes = [];
      for (const [tag, val] of fields) {
        const enc = encoder.encode(String(val));
        if (enc.length > 255) {
          throw new Error(`قيمة الوسم ${tag} تجاوزت 255 بايت`);
        }
        bytes.push(tag, enc.length, ...enc);
      }
      let bin = '';
      new Uint8Array(bytes).forEach((b) => {
        bin += String.fromCharCode(b);
      });
      return btoa(bin);
    },

    buildPayload(data) {
      const vat = String(data.vatNumber || '').trim();
      const total = Utils.roundMoney(data.totals?.total || 0);
      const tax = Utils.roundMoney(data.totals?.tax || 0);
      const timestamp = `${data.date || Utils.todayIso()}T${Utils.formatTime(data.time || '00:00')}:00Z`;
      const p2 = Storage.normalizeZatcaPhase2(data.zatcaPhase2);

      if (/^\d{15}$/.test(vat) && total > 0) {
        try {
          const baseFields = [
            [1, BUSINESS.name],
            [2, vat],
            [3, timestamp],
            [4, total.toFixed(2)],
            [5, tax.toFixed(2)]
          ];
          if (p2 && p2.xmlHash && p2.signature && p2.publicKey) {
            const p2Fields = [
              ...baseFields,
              [6, p2.xmlHash],
              [7, p2.signature],
              [8, p2.publicKey]
            ];
            if (p2.caSignature) p2Fields.push([9, p2.caSignature]);
            return {
              mode: 'zatca-phase2-server-tlv',
              payload: this.encodeTlvBase64(p2Fields)
            };
          }
          return {
            mode: 'zatca-phase1-tlv',
            payload: this.encodeTlvBase64(baseFields)
          };
        } catch (err) {
          console.warn('تعذر ترميز TLV، سيتم استخدام QR الداخلي:', err);
        }
      }

      return {
        mode: 'internal-json',
        payload: JSON.stringify({
          schema: 'yousef-internal-invoice-v1',
          invoiceNumber: String(data.number || '').trim(),
          seller: BUSINESS.name,
          date: String(data.date || Utils.todayIso()),
          time: Utils.formatTime(data.time || Utils.currentTimeIso()),
          total,
          currency: 'SAR'
        })
      };
    },

    async refresh(customData = null) {
      const data = customData || Invoice.getInvoiceData();
      const { mode, payload } = this.buildPayload(data);
      Invoice.state.qrText = payload;
      Invoice.state.qrMode = mode;

      const canvas = UI.els.qrCanvas;
      if (!canvas) return payload;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      try {
        await this.draw(canvas, payload, 160);
        if (mode === 'zatca-phase2-server-tlv') {
          UI.els.qrHint.textContent = 'TLV المرحلة الثانية (مرتبط ببيانات خادم)';
        } else if (mode === 'zatca-phase1-tlv') {
          UI.els.qrHint.textContent = 'TLV المرحلة الأولى (5 وسوم — غير موقّع Phase 2)';
        } else {
          UI.els.qrHint.textContent = 'رمز QR داخلي لتعريف الفاتورة (غير ضريبي)';
        }
      } catch (e) {
        console.error(e);
        UI.els.qrHint.textContent = 'تعذر رسم رمز QR.';
      }
      return payload;
    },

    draw(canvas, text, width) {
      return new Promise((resolve, reject) => {
        if (!window.QRCode?.toCanvas) {
          return reject(new Error('مكتبة QR غير متاحة'));
        }
        window.QRCode.toCanvas(
          canvas,
          text,
          {
            width,
            margin: 1,
            errorCorrectionLevel: 'M',
            color: { dark: '#111827', light: '#ffffff' }
          },
          (err) => (err ? reject(err) : resolve())
        );
      });
    }
  };

  /* ==========================================================
     7. الطباعة وتصدير PDF
     ========================================================== */
  const Print = {
    async renderPrint(data) {
      const effectiveLogo = data.logoDataUrl || Invoice.state.logoDataUrl || '';
      const qrInfo = QR.buildPayload(data);
      const rows = (data.items || [])
        .map((item, i) => {
          const v = Invoice.calculateItem(item, data.taxRate, data.taxIncluded);
          return `
            <tr>
              <td>${i + 1}</td>
              <td>${Utils.escapeHtml(item.partNumber || '—')}</td>
              <td class="desc">${Utils.escapeHtml(item.description || '—')}</td>
              <td>${Utils.formatNumber(item.quantity)}</td>
              <td>${Utils.formatNumber(item.unitPrice)}</td>
              <td>${Utils.formatNumber(v.subtotal)}</td>
              <td>${Utils.formatNumber(v.tax)}</td>
              <td>${Utils.formatNumber(v.total)}</td>
            </tr>
          `;
        })
        .join('');

      const qrLabel =
        qrInfo.mode === 'zatca-phase2-server-tlv'
          ? 'TLV المرحلة الثانية (خادم)'
          : qrInfo.mode === 'zatca-phase1-tlv'
            ? 'TLV المرحلة الأولى (5 وسوم)'
            : 'رمز تعريف داخلي';
      const qrSub =
        qrInfo.mode === 'zatca-phase2-server-tlv'
          ? 'بيانات توقيع مرفقة'
          : 'بدون توقيع Phase 2';

      UI.els.invoicePrintContainer.innerHTML = `
        <div class="print-sheet">
          <div class="print-header">
            <div>${effectiveLogo ? `<img class="print-logo" src="${effectiveLogo}" alt="شعار المنشأة">` : ''}</div>
            <div class="print-header-center">
              <h1>${Utils.escapeHtml(data.title)}</h1>
              <p>${Utils.escapeHtml(BUSINESS.name)}</p>
            </div>
            <div class="print-meta">
              <div><strong>رقم الفاتورة:</strong><br><span dir="ltr">${Utils.escapeHtml(data.number)}</span></div>
              <div><strong>تاريخ البيع:</strong><br><span dir="ltr">${Utils.escapeHtml(Utils.formatDate(data.date))}</span></div>
              <div><strong>وقت البيع:</strong><br><span dir="ltr">${Utils.escapeHtml(Utils.formatTime(data.time))}</span></div>
            </div>
          </div>
          <div class="print-business">
            <div><strong>اسم المنشأة:</strong> ${Utils.escapeHtml(BUSINESS.name)}</div>
            <div><strong>السجل التجاري:</strong> <span dir="ltr">${Utils.escapeHtml(BUSINESS.commercialRegistration)}</span></div>
            <div class="wide"><strong>الموقع:</strong> ${Utils.escapeHtml(BUSINESS.address)}</div>
            ${data.vatNumber ? `<div><strong>الرقم الضريبي:</strong> <span dir="ltr">${Utils.escapeHtml(data.vatNumber)}</span></div>` : ''}
            ${data.customerName ? `<div><strong>اسم العميل:</strong> ${Utils.escapeHtml(data.customerName)}</div>` : ''}
          </div>
          <table class="print-table">
            <thead>
              <tr>
                <th>#</th><th>رقم القطعة</th><th>الوصف</th><th>الكمية</th>
                <th>سعر الوحدة</th><th>قبل الضريبة</th><th>الضريبة</th><th>الإجمالي</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
          <div class="print-bottom">
            <div class="print-summary">
              <div><span>المجموع قبل الضريبة</span><strong>${Utils.formatMoney(data.totals.subtotal)}</strong></div>
              <div><span>ضريبة القيمة المضافة (${Utils.formatNumber(data.taxRate)}%)</span><strong>${Utils.formatMoney(data.totals.tax)}</strong></div>
              <div><span>الإجمالي شامل الضريبة</span><strong>${Utils.formatMoney(data.totals.total)}</strong></div>
            </div>
            <div class="print-qr">
              <canvas id="printQrCanvas" width="130" height="130"></canvas>
              <div class="print-qr-label">${qrLabel}</div>
              <div class="print-qr-sub">${qrSub}</div>
            </div>
          </div>
          ${data.terms ? `<div class="print-terms"><strong>ملاحظات وشروط:</strong><br>${Utils.escapeHtml(data.terms)}</div>` : ''}
          <div class="print-footer">${Utils.escapeHtml(BUSINESS.name)} — السجل التجاري <span dir="ltr">${Utils.escapeHtml(BUSINESS.commercialRegistration)}</span></div>
        </div>
      `;

      await QR.draw(document.getElementById('printQrCanvas'), qrInfo.payload, 130);
      return UI.els.invoicePrintContainer.querySelector('.print-sheet');
    },

    async createPdfBlob(data) {
      if (!window.html2canvas || !window.jspdf?.jsPDF) {
        throw new Error('مكتبات PDF غير متاحة');
      }
      const sheet = await this.renderPrint(data);
      await document.fonts?.ready;
      const container = UI.els.invoicePrintContainer;
      const prev = {
        left: container.style.left,
        top: container.style.top,
        zIndex: container.style.zIndex
      };
      container.style.left = '0';
      container.style.top = '0';
      container.style.zIndex = '-1';

      try {
        const canvas = await window.html2canvas(sheet, {
          scale: 2,
          backgroundColor: '#ffffff',
          useCORS: true,
          logging: false
        });
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({
          orientation: 'portrait',
          unit: 'mm',
          format: 'a4',
          compress: true
        });
        const pageWidthMm = 210;
        const pageHeightMm = 297;
        const pageHeightPx = Math.floor((canvas.width * pageHeightMm) / pageWidthMm);
        let offsetY = 0;
        let page = 0;

        while (offsetY < canvas.height) {
          const sliceHeight = Math.min(pageHeightPx, canvas.height - offsetY);
          const pageCanvas = document.createElement('canvas');
          pageCanvas.width = canvas.width;
          pageCanvas.height = sliceHeight;
          pageCanvas
            .getContext('2d')
            .drawImage(canvas, 0, offsetY, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);

          if (page > 0) pdf.addPage();
          pdf.addImage(
            pageCanvas.toDataURL('image/jpeg', 0.94),
            'JPEG',
            0,
            0,
            pageWidthMm,
            (sliceHeight * pageWidthMm) / canvas.width,
            undefined,
            'FAST'
          );
          offsetY += sliceHeight;
          page++;
        }
        return pdf.output('blob');
      } finally {
        container.style.left = prev.left;
        container.style.top = prev.top;
        container.style.zIndex = prev.zIndex;
      }
    }
  };

  /* ==========================================================
     8. مشاركة واتساب
     ========================================================== */
  const WhatsApp = {
    buildMessage(data) {
      const lines = [
        `فاتورة من ${BUSINESS.name}`,
        `رقم الفاتورة: ${data.number}`,
        `تاريخ البيع: ${Utils.formatDate(data.date)}`,
        `الوقت: ${Utils.formatTime(data.time)}`
      ];
      if (data.customerName) lines.push(`العميل: ${data.customerName}`);
      lines.push(
        `الإجمالي: ${Utils.formatMoney(data.totals.total)}`,
        'تم تجهيز ملف الفاتورة بصيغة PDF.'
      );
      return lines.join('\n');
    },

    buildUrl(numberValue, message) {
      const number = Utils.normalizeWhatsapp(numberValue);
      return number
        ? `https://wa.me/${number}?text=${encodeURIComponent(message)}`
        : `https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`;
    }
  };

  /* ==========================================================
     9. تشغيل التطبيق وربط الأحداث
     ========================================================== */
  const App = {
    init() {
      UI.init();
      Invoice.loadSettings();
      Inventory.load();
      Storage.readHistory();
      this.setupEventListeners();
      Invoice.resetToFreshInvoice();
      this.renderDashboard();
      this.renderProductsTable();
      this.renderProductPicker();
      this.applyLatinInputs();
    },

    setupEventListeners() {
      const f = UI.els;

      f.addItemBtn.addEventListener('click', () => Invoice.addItem());
      f.addFromInventoryBtn.addEventListener('click', () => this.openProductPicker());

      f.itemsBody.addEventListener('input', (e) => {
        const input = e.target.closest('input[data-field]');
        if (!input) return;
        const row = input.closest('tr[data-id]');
        const item = Invoice.state.items.find((it) => it.id === Number(row.dataset.id));
        if (!item) return;

        if (input.dataset.field === 'quantity') {
          item.quantity = Utils.positive(input.value, 1);
        } else if (input.dataset.field === 'unitPrice') {
          item.unitPrice = Utils.nonNegative(input.value, 0);
        } else {
          item[input.dataset.field] = input.value;
        }
        Invoice.recalculate();
        QR.refresh();
      });

      f.itemsBody.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-delete-item]');
        if (!btn) return;
        const id = Number(btn.closest('tr[data-id]').dataset.id);
        if (Invoice.state.items.length === 1) {
          Invoice.state.items[0] = {
            id: Invoice.state.items[0].id,
            productId: '',
            partNumber: '',
            description: '',
            quantity: 1,
            unitPrice: 0
          };
        } else {
          Invoice.state.items = Invoice.state.items.filter((it) => it.id !== id);
        }
        Invoice.renderItems();
        Invoice.recalculate();
        QR.refresh();
      });

      [f.invoiceTitle, f.invoiceDate, f.invoiceTime, f.taxRate, f.invoiceTerms].forEach((el) =>
        el.addEventListener('input', () => {
          Invoice.recalculate();
          if (!Invoice.isEditing()) Invoice.saveSettings();
          QR.refresh();
        })
      );

      f.invoiceNumber.addEventListener('input', () => {
        Invoice.recalculate();
        Invoice.updateModeUI();
        QR.refresh();
      });

      f.customerName.addEventListener('input', () => {
        // اسم العميل يظهر في المعاينة والطباعة ولا يُدرج في QR
      });

      f.taxIncluded.addEventListener('change', () => {
        Invoice.recalculate();
        if (!Invoice.isEditing()) Invoice.saveSettings();
        QR.refresh();
      });

      f.sellerVatNumber.addEventListener('input', () => {
        f.sellerVatNumber.value = Utils.toLatinDigits(f.sellerVatNumber.value)
          .replace(/\D/g, '')
          .slice(0, 15);
        Invoice.saveSettings();
        QR.refresh();
      });

      f.whatsappNumber.addEventListener('input', () => {
        f.whatsappNumber.value = Utils.toLatinDigits(f.whatsappNumber.value)
          .replace(/[^0-9+]/g, '')
          .slice(0, 18);
      });

      f.logoUpload.addEventListener('change', async (e) => {
        if (e.target.files?.[0]) {
          await Invoice.handleLogoUpload(e.target.files[0]);
          e.target.value = '';
        }
      });
      f.removeLogoBtn.addEventListener('click', () => Invoice.removeLogo());

      f.saveEditsBtn.addEventListener('click', () => this.saveEditedInvoice());
      f.saveEditBannerBtn.addEventListener('click', () => this.saveEditedInvoice());
      f.cancelEditBtn.addEventListener('click', () => {
        if (window.confirm('إلغاء التعديل والعودة لفاتورة جديدة؟')) Invoice.resetToFreshInvoice();
      });
      f.cancelEditBannerBtn.addEventListener('click', () => {
        if (window.confirm('إلغاء التعديل والعودة لفاتورة جديدة؟')) Invoice.resetToFreshInvoice();
      });

      f.savePdfBtn.addEventListener('click', () => this.runAction(f.savePdfBtn, () => this.savePdf()));
      f.sharePdfBtn.addEventListener('click', () => this.runAction(f.sharePdfBtn, () => this.sharePdf()));
      f.printBtn.addEventListener('click', () => this.runAction(f.printBtn, () => this.printInvoice()));
      f.newInvoiceBtn.addEventListener('click', () => {
        if (window.confirm('فتح فاتورة جديدة؟')) Invoice.resetToFreshInvoice();
      });

      [f.productsBtn, f.openProductsBtn].forEach((btn) =>
        btn.addEventListener('click', () => this.openProducts())
      );
      f.closeProductsBtn.addEventListener('click', () => UI.closeModal(f.productsModal));
      f.productsModal
        .querySelectorAll('[data-close-products]')
        .forEach((el) => el.addEventListener('click', () => UI.closeModal(f.productsModal)));
      f.productForm.addEventListener('submit', (e) => this.saveProduct(e));
      f.resetProductBtn.addEventListener('click', () => UI.resetProductForm());
      f.productSearch.addEventListener('input', () => this.renderProductsTable());
      f.productsBody.addEventListener('click', (e) => this.handleProductTableClick(e));
      f.exportProductsCsvBtn.addEventListener('click', () => this.exportProductsCsv());

      f.lowStockPreview.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-low-product]');
        if (!btn) return;
        this.openProducts();
        const p = Inventory.find(btn.dataset.lowProduct);
        if (!p) return;
        f.productId.value = p.id;
        f.productName.value = p.name;
        f.productPartNumber.value = p.partNumber;
        f.productBarcode.value = p.barcode;
        f.productBrand.value = p.brand;
        f.productCostPrice.value = p.costPrice;
        f.productSalePrice.value = p.salePrice;
        f.productStock.value = p.stock;
        f.productMinStock.value = p.minStock;
        f.productVehicles.value = p.vehicles;
        f.productShelf.value = p.shelf;
        f.productNotes.value = p.notes;
      });

      f.closePickerBtn.addEventListener('click', () => UI.closeModal(f.productPickerModal));
      f.productPickerModal
        .querySelectorAll('[data-close-picker]')
        .forEach((el) => el.addEventListener('click', () => UI.closeModal(f.productPickerModal)));
      f.pickerSearch.addEventListener('input', () => this.renderProductPicker());
      f.pickerList.addEventListener('click', (e) => this.handlePickerClick(e));

      f.openMovementsBtn.addEventListener('click', () => {
        this.renderMovements();
        UI.openModal(f.movementsModal);
      });
      f.closeMovementsBtn.addEventListener('click', () => UI.closeModal(f.movementsModal));
      f.movementsModal
        .querySelectorAll('[data-close-movements]')
        .forEach((el) => el.addEventListener('click', () => UI.closeModal(f.movementsModal)));

      f.exportBackupBtn.addEventListener('click', () => this.exportBackup());
      f.importBackupInput.addEventListener('change', (e) => this.importBackup(e));

      f.historyBtn.addEventListener('click', () => {
        f.historySearch.value = '';
        this.renderHistory();
        UI.openModal(f.historyModal);
      });
      f.closeHistoryBtn.addEventListener('click', () => UI.closeModal(f.historyModal));
      f.historyModal
        .querySelectorAll('[data-close-history]')
        .forEach((el) => el.addEventListener('click', () => UI.closeModal(f.historyModal)));
      f.historySearch.addEventListener('input', () => this.renderHistory());
      f.historyList.addEventListener('click', (e) => this.handleHistoryListClick(e));

      f.closeRevisionsBtn.addEventListener('click', () => UI.closeModal(f.revisionsModal));
      f.revisionsModal
        .querySelectorAll('[data-close-revisions]')
        .forEach((el) => el.addEventListener('click', () => UI.closeModal(f.revisionsModal)));

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          [
            f.revisionsModal,
            f.productsModal,
            f.productPickerModal,
            f.movementsModal,
            f.historyModal
          ].forEach((m) => UI.closeModal(m));
        }
      });
    },

    async saveEditedInvoice() {
      if (!Invoice.isEditing()) return;
      const res = Invoice.persistInvoice(Invoice.getInvoiceData(), { commitIfDraft: false });
      if (!res.ok) return;
      await QR.refresh(res.record);
      this.renderDashboard();
      this.renderProductsTable();
      UI.showStatus(`تم حفظ التعديلات على الفاتورة ${res.record.number}.`);
    },

    openProductPicker() {
      if (!Inventory.products.length) {
        this.openProducts();
        UI.showStatus('أضف منتجات للمخزون أولًا.', true);
        return;
      }
      UI.els.pickerSearch.value = '';
      this.renderProductPicker();
      UI.openModal(UI.els.productPickerModal);
    },

    handlePickerClick(e) {
      const btn = e.target.closest('[data-picker-add]');
      if (!btn) return;
      const product = Inventory.find(btn.dataset.pickerAdd);
      if (!product) return;
      const existing = Invoice.state.items.find((it) => it.productId === product.id);
      if (existing) {
        existing.quantity += 1;
      } else {
        Invoice.addItem({
          productId: product.id,
          partNumber: product.partNumber,
          description: product.name,
          quantity: 1,
          unitPrice: product.salePrice
        });
      }
      Invoice.renderItems();
      Invoice.recalculate();
      QR.refresh();
      UI.closeModal(UI.els.productPickerModal);
    },

    renderProductPicker() {
      const products = Inventory.search(UI.els.pickerSearch.value);
      UI.els.pickerList.innerHTML = products.length
        ? products
            .map((p) => {
              const s = Inventory.stockStatus(p);
              return `
                <article class="picker-product">
                  <div>
                    <h3>${Utils.escapeHtml(p.name)}</h3>
                    <div class="picker-meta">
                      <span>السعر: <b>${Utils.formatMoney(p.salePrice)}</b></span>
                      <span>المتوفر: <b>${Utils.formatQuantity(p.stock)}</b></span>
                      <span class="stock-badge ${s.className}">${s.label}</span>
                    </div>
                  </div>
                  <button class="btn btn-primary" type="button" data-picker-add="${p.id}">إضافة</button>
                </article>
              `;
            })
            .join('')
        : '<div class="history-empty">لا توجد منتجات مطابقة.</div>';
    },

    openProducts() {
      this.renderProductsTable();
      UI.openModal(UI.els.productsModal);
    },

    renderProductsTable() {
      const products = Inventory.search(UI.els.productSearch.value);
      UI.els.productsEmpty.hidden = products.length > 0;
      UI.els.productsBody.innerHTML = products
        .map((p) => {
          const s = Inventory.stockStatus(p);
          return `
            <tr>
              <td class="product-name-cell"><strong>${Utils.escapeHtml(p.name)}</strong></td>
              <td>${Utils.escapeHtml(p.partNumber || '—')}</td>
              <td>${Utils.escapeHtml(p.barcode || '—')}</td>
              <td>${Utils.formatNumber(p.costPrice)}</td>
              <td>${Utils.formatNumber(p.salePrice)}</td>
              <td><strong>${Utils.formatQuantity(p.stock)}</strong></td>
              <td><span class="stock-badge ${s.className}">${s.label}</span></td>
              <td>
                <button type="button" class="mini-btn edit" data-product-edit="${p.id}">تعديل</button>
                <button type="button" class="mini-btn delete" data-product-delete="${p.id}">حذف</button>
              </td>
            </tr>
          `;
        })
        .join('');
    },

    handleProductTableClick(e) {
      const editBtn = e.target.closest('[data-product-edit]');
      const delBtn = e.target.closest('[data-product-delete]');
      if (editBtn) {
        const p = Inventory.find(editBtn.dataset.productEdit);
        if (!p) return;
        const f = UI.els;
        f.productId.value = p.id;
        f.productName.value = p.name;
        f.productPartNumber.value = p.partNumber;
        f.productBarcode.value = p.barcode;
        f.productBrand.value = p.brand;
        f.productCostPrice.value = p.costPrice;
        f.productSalePrice.value = p.salePrice;
        f.productStock.value = p.stock;
        f.productMinStock.value = p.minStock;
        f.productVehicles.value = p.vehicles;
        f.productShelf.value = p.shelf;
        f.productNotes.value = p.notes;
      } else if (delBtn) {
        const p = Inventory.find(delBtn.dataset.productDelete);
        if (!p || !window.confirm(`حذف "${p.name}"؟`)) return;
        Inventory.products = Inventory.products.filter((x) => x.id !== p.id);
        Inventory.save();
        this.renderDashboard();
        this.renderProductsTable();
        this.renderProductPicker();
      }
    },

    saveProduct(e) {
      e.preventDefault();
      const f = UI.els;
      const name = f.productName.value.trim();
      if (!name) return;

      const values = Inventory.normalizeProduct({
        id: f.productId.value || Utils.makeId('prd'),
        name,
        partNumber: f.productPartNumber.value,
        barcode: f.productBarcode.value,
        brand: f.productBrand.value,
        vehicles: f.productVehicles.value,
        costPrice: f.productCostPrice.value,
        salePrice: f.productSalePrice.value,
        stock: f.productStock.value,
        minStock: f.productMinStock.value,
        shelf: f.productShelf.value,
        notes: f.productNotes.value
      });

      const idx = Inventory.products.findIndex((p) => p.id === values.id);
      if (idx >= 0) {
        const old = Inventory.products[idx];
        Inventory.products[idx] = values;
        if (values.stock !== old.stock) {
          Inventory.recordMovement(
            {
              product: values,
              type: values.stock > old.stock ? 'restock' : 'adjustment',
              quantity: values.stock - old.stock,
              beforeStock: old.stock,
              afterStock: values.stock,
              note: 'تعديل يدوي'
            },
            false
          );
        }
      } else {
        Inventory.products.unshift(values);
        if (values.stock > 0) {
          Inventory.recordMovement(
            {
              product: values,
              type: 'initial',
              quantity: values.stock,
              beforeStock: 0,
              afterStock: values.stock,
              note: 'رصيد افتتاحي'
            },
            false
          );
        }
      }

      Inventory.save();
      UI.resetProductForm();
      this.renderDashboard();
      this.renderProductsTable();
      this.renderProductPicker();
    },

    renderDashboard() {
      const s = Inventory.getStats();
      const f = UI.els;
      f.statProducts.textContent = Utils.formatQuantity(Inventory.products.length);
      f.statUnits.textContent = Utils.formatQuantity(s.units);
      f.statLowStock.textContent = Utils.formatQuantity(s.low);
      f.statCostValue.textContent = Utils.formatMoney(s.cost);
      f.statSaleValue.textContent = Utils.formatMoney(s.sale);

      const low = Inventory.getLowProducts();
      f.lowStockPreview.innerHTML = low.length
        ? `<div class="low-stock-title">تنبيه مخزون منخفض</div><div class="low-stock-chips">${low
            .map(
              (p) =>
                `<button type="button" data-low-product="${p.id}">${Utils.escapeHtml(p.name)} <b>${Utils.formatQuantity(p.stock)}</b></button>`
            )
            .join('')}</div>`
        : '<div class="stock-ok">المخزون سليم.</div>';
    },

    renderMovements() {
      UI.els.movementsList.innerHTML = Inventory.movements.length
        ? Inventory.movements
            .slice(0, 300)
            .map(
              (m) => `
                <article class="movement-entry">
                  <div class="movement-icon ${m.type}">${m.quantity >= 0 ? '+' : '−'}</div>
                  <div class="movement-main">
                    <div class="movement-top">
                      <h3>${Utils.escapeHtml(m.productName)}</h3>
                      <time>${Utils.escapeHtml(Utils.formatDateTime(m.createdAt))}</time>
                    </div>
                    ${m.note ? `<div class="movement-note">${Utils.escapeHtml(m.note)}</div>` : ''}
                    <div class="movement-details">
                      <span>التغيير: <b>${m.quantity}</b></span>
                      <span>قبل: ${m.beforeStock}</span>
                      <span>بعد: ${m.afterStock}</span>
                    </div>
                  </div>
                </article>
              `
            )
            .join('')
        : '<div class="history-empty">لا توجد حركات.</div>';
    },

    renderHistory() {
      const q = Utils.normalizeSearch(UI.els.historySearch.value);
      const list = Storage.readHistory().filter(
        (e) =>
          !q ||
          Utils.normalizeSearch([e.number, e.customerName, e.date].join(' ')).includes(q)
      );

      UI.els.historyList.innerHTML = list.length
        ? list
            .map((e) => {
              const revCount = e.revisionHistory?.length || 0;
              return `
                <article class="history-entry ${Invoice.state.editingInvoiceId === e.invoiceId ? 'active-editing' : ''}">
                  <div class="history-entry-top">
                    <div class="history-entry-title-wrap">
                      <h3 dir="ltr">${Utils.escapeHtml(e.number)}</h3>
                      <span class="history-status ${e.inventoryCommitted ? 'committed' : 'draft'}">${e.inventoryCommitted ? 'معتمدة' : 'مسودة'}</span>
                      ${revCount ? `<span class="history-status edited">معدّلة (${revCount})</span>` : ''}
                    </div>
                    <time>البيع: ${Utils.escapeHtml(Utils.formatDate(e.date))}</time>
                  </div>
                  <div class="history-entry-details">
                    <span>العميل: <b>${Utils.escapeHtml(e.customerName || 'غير محدد')}</b></span>
                    <span>الإجمالي: <b>${Utils.formatMoney(e.totals?.total || 0)}</b></span>
                    <span>آخر تعديل: ${Utils.escapeHtml(Utils.formatDateTime(e.updatedAt))}</span>
                  </div>
                  <div class="history-entry-actions">
                    <button class="history-load" data-edit-invoice="${e.invoiceId}">تعديل</button>
                    <button class="history-print" data-print-invoice="${e.invoiceId}">طباعة</button>
                    <button class="history-pdf" data-pdf-invoice="${e.invoiceId}">PDF</button>
                    ${revCount ? `<button class="history-revisions" data-revisions-invoice="${e.invoiceId}">السجل (${revCount})</button>` : ''}
                    <button class="history-delete" data-delete-invoice="${e.invoiceId}">حذف</button>
                  </div>
                </article>
              `;
            })
            .join('')
        : '<div class="history-empty">لا توجد فواتير.</div>';
    },

    async handleHistoryListClick(e) {
      const btn = e.target.closest('button');
      if (!btn) return;

      if (btn.dataset.editInvoice) {
        Invoice.loadForEdit(btn.dataset.editInvoice);
      } else if (btn.dataset.printInvoice) {
        const entry = Storage.readHistory().find((x) => x.invoiceId === btn.dataset.printInvoice);
        if (!entry) return;
        await Print.renderPrint(entry);
        UI.closeModal(UI.els.historyModal);
        window.print();
      } else if (btn.dataset.pdfInvoice) {
        const entry = Storage.readHistory().find((x) => x.invoiceId === btn.dataset.pdfInvoice);
        if (!entry) return;
        Utils.downloadBlob(
          await Print.createPdfBlob(entry),
          `${Utils.safeFileName(entry.number)}.pdf`
        );
      } else if (btn.dataset.revisionsInvoice) {
        const entry = Storage.readHistory().find(
          (x) => x.invoiceId === btn.dataset.revisionsInvoice
        );
        if (!entry) return;
        UI.els.revisionsSubtitle.textContent = `الفاتورة ${entry.number}`;
        UI.els.revisionsList.innerHTML = (entry.revisionHistory || [])
          .map(
            (r) => `
              <article class="revision-card">
                <div class="revision-card-top">
                  <strong>${Utils.escapeHtml(r.invoiceNumber)}</strong>
                  <time>${Utils.escapeHtml(Utils.formatDateTime(r.editedAt))}</time>
                </div>
                <div class="revision-meta">
                  <span>قبل: ${Utils.formatMoney(r.totalBefore)}</span>
                  <span>بعد: ${Utils.formatMoney(r.totalAfter)}</span>
                </div>
                <ul class="revision-changes">
                  ${(r.changes || []).map((c) => `<li>${Utils.escapeHtml(c)}</li>`).join('')}
                </ul>
              </article>
            `
          )
          .join('');
        UI.openModal(UI.els.revisionsModal);
      } else if (btn.dataset.deleteInvoice && window.confirm('حذف الفاتورة من السجل؟')) {
        Storage.write(
          STORAGE_KEYS.history,
          Storage.readHistory().filter((x) => x.invoiceId !== btn.dataset.deleteInvoice)
        );
        this.renderHistory();
      }
    },

    async savePdf() {
      const res = Invoice.persistInvoice(Invoice.getInvoiceData(), { commitIfDraft: true });
      if (!res.ok) return;
      await QR.refresh(res.record);
      Utils.downloadBlob(
        await Print.createPdfBlob(res.record),
        `${Utils.safeFileName(res.record.number)}.pdf`
      );
      this.renderDashboard();
      this.renderProductsTable();
      UI.showStatus('تم حفظ PDF وتحديث السجل.');
    },

    async sharePdf() {
      const res = Invoice.persistInvoice(Invoice.getInvoiceData(), { commitIfDraft: true });
      if (!res.ok) return;
      await QR.refresh(res.record);
      const blob = await Print.createPdfBlob(res.record);
      const file = new File([blob], `${Utils.safeFileName(res.record.number)}.pdf`, {
        type: 'application/pdf'
      });
      const msg = WhatsApp.buildMessage(res.record);
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ title: res.record.number, text: msg, files: [file] });
          return;
        } catch (_) {}
      }
      Utils.downloadBlob(blob, file.name);
      window.open(WhatsApp.buildUrl(res.record.whatsappNumber, msg), '_blank', 'noopener');
    },

    async printInvoice() {
      const res = Invoice.persistInvoice(Invoice.getInvoiceData(), { commitIfDraft: true });
      if (!res.ok) return;
      await QR.refresh(res.record);
      await Print.renderPrint(res.record);
      this.renderDashboard();
      this.renderProductsTable();
      window.print();
    },

    exportBackup() {
      const backup = {
        schema: 'yousef-auto-parts-backup-v1',
        exportedAt: new Date().toISOString(),
        business: BUSINESS,
        settings: Storage.read(STORAGE_KEYS.settings, {}),
        products: Inventory.products,
        movements: Inventory.movements,
        history: Storage.readHistory()
      };
      Utils.downloadBlob(
        new Blob([JSON.stringify(backup, null, 2)], {
          type: 'application/json;charset=utf-8'
        }),
        `نسخة-احتياطية-${Utils.todayIso()}.json`
      );
    },

    async importBackup(e) {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const backup = JSON.parse(await file.text());
      if (backup?.schema !== 'yousef-auto-parts-backup-v1' || !Array.isArray(backup.products)) {
        UI.showStatus('ملف النسخة الاحتياطية غير صالح.', true);
        return;
      }
      if (!window.confirm('استرجاع النسخة؟')) return;
      Storage.write(STORAGE_KEYS.settings, backup.settings || {});
      Storage.write(STORAGE_KEYS.products, backup.products);
      Storage.write(STORAGE_KEYS.movements, backup.movements || []);
      Storage.write(
        STORAGE_KEYS.history,
        (backup.history || []).map((x, i) => Storage.normalizeHistoryEntry(x, i))
      );
      window.location.reload();
    },

    exportProductsCsv() {
      const rows = [
        ['الاسم', 'رقم القطعة', 'الباركود', 'سعر الشراء', 'سعر البيع', 'الكمية'],
        ...Inventory.products.map((p) => [
          p.name,
          p.partNumber,
          p.barcode,
          p.costPrice,
          p.salePrice,
          p.stock
        ])
      ];
      Utils.downloadBlob(
        new Blob(
          [
            '\uFEFF' +
              rows
                .map((r) =>
                  r.map((c) => `"${String(c ?? '').replaceAll('"', '""')}"`).join(',')
                )
                .join('\r\n')
          ],
          { type: 'text/csv;charset=utf-8' }
        ),
        `منتجات-${Utils.todayIso()}.csv`
      );
    },

    async runAction(btn, fn) {
      btn.disabled = true;
      const old = btn.textContent;
      btn.textContent = 'جاري التجهيز...';
      try {
        await fn();
      } finally {
        btn.textContent = old;
        btn.disabled = false;
      }
    },

    applyLatinInputs() {
      document
        .querySelectorAll(
          'input[type="number"], input[type="date"], input[type="time"], input[inputmode="numeric"], input[inputmode="tel"], .latin-digits'
        )
        .forEach((el) => {
          el.dir = 'ltr';
          el.classList.add('latin-digits');
          el.addEventListener('input', () => {
            const c = Utils.toLatinDigits(el.value);
            if (c !== el.value) el.value = c;
          });
        });
    }
  };

  document.addEventListener('DOMContentLoaded', () => App.init());
})();
