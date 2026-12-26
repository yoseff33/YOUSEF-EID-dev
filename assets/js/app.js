/**
 * ============================================================
 *  نظام فواتير ومخزون - مؤسسة يوسف عيد المطيري
 *  الإصدار V3.2
 *  - QR ZATCA Phase 1 (TLV) عند وجود رقم ضريبي
 *  - QR نصي عربي بسيط عند عدم التسجيل الضريبي
 *  - إخفاء حقول الضريبة تلقائيًا عند taxRate = 0
 *  - تعديل حر للفواتير المحفوظة في أي وقت
 *  - سياسة استبدال واسترجاع افتراضية لكل فاتورة جديدة
 * ============================================================
 */

(() => {
  'use strict';

  // ============================================================
  //  الثوابت
  // ============================================================

  const BUSINESS = Object.freeze({
    name: 'مؤسسة يوسف عيد المطيري لقطع غيار السيارات',
    commercialRegistration: '7054534024',
    address: 'C2MH+P5، الصناعية، حفر الباطن 39925'
  });

  // ✅ سياسة الاستبدال والاسترجاع (الافتراضية لكل فاتورة جديدة)
  const DEFAULT_TERMS = `سياسة الاستبدال والاسترجاع:
• يحق للعميل استبدال أو استرجاع القطعة خلال (3) أيام من تاريخ الشراء، بشرط إحضار أصل الفاتورة.
• يشترط أن تكون القطعة بحالتها الأصلية السليمة (جديدة وغير مستخدمة أو مركبة)، وبكامل ملحقاتها وتغليفها الأصلي (الكرتون/الغلاف) دون تلف أو اتساخ أو آثار زيوت وشحوم.
• القطع الكهربائية والإلكترونية لا تُسترجع ولا تُستبدل بعد خروجها من المحل أو فتح غلافها، إلا في حال ثبوت وجود عيب مصنعي.
• في حال وجود عيب مصنعي أو عدم مطابقة القطعة للمركبة بناءً على خطأ البائع، يلتزم المحل بالاستبدال أو إرجاع كامل المبلغ وفق أنظمة وزارة التجارة.`;

  const STORAGE_KEYS = Object.freeze({
    settings: 'yousefAutoPartsInvoiceSettingsV2',
    history: 'yousefAutoPartsInvoiceHistoryV2',
    products: 'yousefAutoPartsProductsV1',
    movements: 'yousefAutoPartsMovementsV1'
  });

  const MAX_HISTORY = 250;
  const MAX_MOVEMENTS = 1500;
  const MAX_REVISIONS_PER_INVOICE = 20;

  // ============================================================
  //  وحدة التخزين
  // ============================================================

  const Storage = {
    write(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (error) {
        console.error('تعذر حفظ البيانات محليًا', error);
        UI.showStatus('مساحة الحفظ في المتصفح ممتلئة. نزّل نسخة احتياطية ثم احذف بعض الفواتير القديمة.', true);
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

    normalizeHistoryEntry(raw, fallbackIndex = 0) {
      const entry = raw && typeof raw === 'object' ? raw : {};
      const items = Array.isArray(entry.items)
        ? entry.items.map(it => ({
            productId: String(it?.productId || ''),
            partNumber: String(it?.partNumber || '').trim(),
            description: String(it?.description || '').trim(),
            quantity: Utils.positive(it?.quantity, 1),
            unitPrice: Utils.nonNegative(it?.unitPrice, 0)
          }))
        : [];

      const createdAt = entry.createdAt || entry.savedAt || new Date().toISOString();
      const updatedAt = entry.updatedAt || entry.savedAt || createdAt;
      const invoiceId = String(entry.invoiceId || entry.id || '').trim() ||
        `inv-legacy-${String(entry.number || fallbackIndex).replace(/[^a-zA-Z0-9_-]/g, '')}-${createdAt}`;

      return {
        ...entry,
        version: Number(entry.version) || 2,
        invoiceId,
        id: invoiceId,
        title: String(entry.title || 'فاتورة مبيعات'),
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
          : []
      };
    },

    readHistory() {
      const current = this.read(STORAGE_KEYS.history, null);
      if (Array.isArray(current)) {
        let migrated = false;
        const normalized = current.map((item, idx) => {
          const norm = this.normalizeHistoryEntry(item, idx);
          if (!item?.invoiceId || !item?.createdAt || !Array.isArray(item?.revisionHistory)) {
            migrated = true;
          }
          return norm;
        });
        if (migrated) {
          this.write(STORAGE_KEYS.history, normalized);
        }
        return normalized;
      }
      const old = this.read('yousefAutoPartsInvoiceHistoryV1', []);
      if (!Array.isArray(old)) return [];
      return old.map((item, idx) => this.normalizeHistoryEntry(item, idx));
    }
  };

  // ============================================================
  //  الأدوات المساعدة
  // ============================================================

  const Utils = {
    toLatinDigits(value) {
      const arabic = '٠١٢٣٤٥٦٧٨٩';
      const persian = '۰۱۲۳۴۵۶۷۸۹';
      return String(value ?? '')
        .replace(/[٠-٩]/g, d => String(arabic.indexOf(d)))
        .replace(/[۰-۹]/g, d => String(persian.indexOf(d)));
    },

    normalizeWhatsapp(value) {
      let digits = this.toLatinDigits(value).replace(/\D/g, '');
      if (digits.startsWith('00')) digits = digits.slice(2);
      if (digits.startsWith('05') && digits.length === 10) digits = `966${digits.slice(1)}`;
      else if (digits.startsWith('5') && digits.length === 9) digits = `966${digits}`;
      return digits.slice(0, 15);
    },

    makeId(prefix) {
      if (window.crypto?.randomUUID) return `${prefix}-${window.crypto.randomUUID()}`;
      return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    },

    generateInvoiceNumber() {
      const now = new Date();
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      const rand = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
      return `INV-${y}${m}${d}-${rand}`;
    },

    todayIso() {
      const now = new Date();
      const offset = now.getTimezoneOffset();
      return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 10);
    },

    currentTimeIso() {
      const now = new Date();
      return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    },

    formatDate(value) {
      if (!value) return '—';
      const date = new Date(`${value}T12:00:00`);
      if (Number.isNaN(date.getTime())) return String(value);
      return new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    },

    formatTime(value) {
      if (!value) return '—';
      const match = String(value).match(/^(\d{1,2}):(\d{2})/);
      if (!match) return '—';
      return `${match[1].padStart(2, '0')}:${match[2]}`;
    },

    formatDateTime(value) {
      const date = new Date(value || Date.now());
      if (Number.isNaN(date.getTime())) return '—';
      return new Intl.DateTimeFormat('en-GB', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).format(date);
    },

    formatMoney(value) {
      return `${this.formatNumber(value)} ريال`;
    },

    formatNumber(value) {
      return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        .format(Number(value) || 0);
    },

    formatQuantity(value) {
      return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
        .format(Number(value) || 0);
    },

    roundQty(value) {
      return Math.round((Number(value) || 0) * 1000) / 1000;
    },

    roundMoney(value) {
      return Math.round((Number(value) || 0) * 100) / 100;
    },

    nonNegative(value, fallback) {
      const num = Number(value);
      return Number.isFinite(num) && num >= 0 ? num : fallback;
    },

    positive(value, fallback) {
      const num = Number(value);
      return Number.isFinite(num) && num > 0 ? num : fallback;
    },

    clamp(value, min, max) {
      const num = Number(value);
      if (!Number.isFinite(num)) return min;
      return Math.min(max, Math.max(min, num));
    },

    normalizeSearch(value) {
      return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
    },

    safeFileName(value) {
      return String(value || 'invoice').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'invoice';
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
      (Array.isArray(items) ? items : []).forEach(item => {
        if (!item?.productId) return;
        const qty = this.roundQty(this.positive(item.quantity, 1));
        map.set(item.productId, this.roundQty((map.get(item.productId) || 0) + qty));
      });
      return map;
    }
  };

  // ============================================================
  //  الواجهة (UI)
  // ============================================================

  const UI = {
    els: {},

    init() {
      this.els = {
        sellerVatNumber: document.getElementById('sellerVatNumber'),
        logoUpload: document.getElementById('logoUpload'),
        logoStatus: document.getElementById('logoStatus'),
        logoPreviewWrap: document.getElementById('logoPreviewWrap'),
        logoPreview: document.getElementById('logoPreview'),
        removeLogoBtn: document.getElementById('removeLogoBtn'),

        editModeBanner: document.getElementById('editModeBanner'),
        editModeTitle: document.getElementById('editModeTitle'),
        editModeMeta: document.getElementById('editModeMeta'),
        saveEditBannerBtn: document.getElementById('saveEditBannerBtn'),
        cancelEditBannerBtn: document.getElementById('cancelEditBannerBtn'),

        invoiceTitle: document.getElementById('invoiceTitle'),
        invoiceNumber: document.getElementById('invoiceNumber'),
        invoiceDate: document.getElementById('invoiceDate'),
        invoiceTime: document.getElementById('invoiceTime'),
        customerName: document.getElementById('customerName'),
        invoiceModeStatus: document.getElementById('invoiceModeStatus'),
        invoiceTimestampsHint: document.getElementById('invoiceTimestampsHint'),
        whatsappNumber: document.getElementById('whatsappNumber'),
        taxIncluded: document.getElementById('taxIncluded'),
        taxRate: document.getElementById('taxRate'),
        itemsBody: document.getElementById('itemsBody'),
        addItemBtn: document.getElementById('addItemBtn'),
        addFromInventoryBtn: document.getElementById('addFromInventoryBtn'),
        inventoryCommitNote: document.getElementById('inventoryCommitNote'),
        subtotalAmount: document.getElementById('subtotalAmount'),
        taxAmount: document.getElementById('taxAmount'),
        totalAmount: document.getElementById('totalAmount'),
        invoiceTerms: document.getElementById('invoiceTerms'),
        qrCanvas: document.getElementById('qrCanvas'),
        qrHint: document.getElementById('qrHint'),

        editActionButtons: document.getElementById('editActionButtons'),
        saveEditsBtn: document.getElementById('saveEditsBtn'),
        cancelEditBtn: document.getElementById('cancelEditBtn'),

        savePdfBtn: document.getElementById('savePdfBtn'),
        sharePdfBtn: document.getElementById('sharePdfBtn'),
        printBtn: document.getElementById('printBtn'),
        newInvoiceBtn: document.getElementById('newInvoiceBtn'),
        actionStatus: document.getElementById('actionStatus'),

        productsBtn: document.getElementById('productsBtn'),
        openProductsBtn: document.getElementById('openProductsBtn'),
        openMovementsBtn: document.getElementById('openMovementsBtn'),
        exportBackupBtn: document.getElementById('exportBackupBtn'),
        importBackupInput: document.getElementById('importBackupInput'),
        statProducts: document.getElementById('statProducts'),
        statUnits: document.getElementById('statUnits'),
        statLowStock: document.getElementById('statLowStock'),
        statCostValue: document.getElementById('statCostValue'),
        statSaleValue: document.getElementById('statSaleValue'),
        lowStockPreview: document.getElementById('lowStockPreview'),

        productsModal: document.getElementById('productsModal'),
        closeProductsBtn: document.getElementById('closeProductsBtn'),
        productForm: document.getElementById('productForm'),
        productId: document.getElementById('productId'),
        productName: document.getElementById('productName'),
        productPartNumber: document.getElementById('productPartNumber'),
        productBarcode: document.getElementById('productBarcode'),
        productBrand: document.getElementById('productBrand'),
        productCostPrice: document.getElementById('productCostPrice'),
        productSalePrice: document.getElementById('productSalePrice'),
        productStock: document.getElementById('productStock'),
        productMinStock: document.getElementById('productMinStock'),
        productVehicles: document.getElementById('productVehicles'),
        productShelf: document.getElementById('productShelf'),
        productNotes: document.getElementById('productNotes'),
        resetProductBtn: document.getElementById('resetProductBtn'),
        productSearch: document.getElementById('productSearch'),
        exportProductsCsvBtn: document.getElementById('exportProductsCsvBtn'),
        productsBody: document.getElementById('productsBody'),
        productsEmpty: document.getElementById('productsEmpty'),

        productPickerModal: document.getElementById('productPickerModal'),
        closePickerBtn: document.getElementById('closePickerBtn'),
        pickerSearch: document.getElementById('pickerSearch'),
        pickerList: document.getElementById('pickerList'),

        movementsModal: document.getElementById('movementsModal'),
        closeMovementsBtn: document.getElementById('closeMovementsBtn'),
        movementsList: document.getElementById('movementsList'),

        historyBtn: document.getElementById('historyBtn'),
        historyModal: document.getElementById('historyModal'),
        closeHistoryBtn: document.getElementById('closeHistoryBtn'),
        historySearch: document.getElementById('historySearch'),
        historyList: document.getElementById('historyList'),

        revisionsModal: document.getElementById('revisionsModal'),
        closeRevisionsBtn: document.getElementById('closeRevisionsBtn'),
        revisionsSubtitle: document.getElementById('revisionsSubtitle'),
        revisionsList: document.getElementById('revisionsList'),

        invoicePrintContainer: document.getElementById('invoicePrintContainer')
      };
    },

    showStatus(message, isError = false) {
      const el = this.els.actionStatus;
      if (!el) return;
      el.textContent = message;
      el.style.color = isError ? '#b42318' : '#174f86';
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

  // ============================================================
  //  المخزون (Inventory)
  // ============================================================

  const Inventory = {
    products: [],
    movements: [],

    load() {
      this.products = Storage.read(STORAGE_KEYS.products, [])
        .map(this.normalizeProduct)
        .filter(p => p.id && p.name);
      this.movements = Storage.read(STORAGE_KEYS.movements, [])
        .slice(0, MAX_MOVEMENTS);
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
      return this.products.find(p => p.id === id) || null;
    },

    recordMovement({ product, type, quantity, beforeStock, afterStock, invoiceNumber = '', note = '' }, persist = true) {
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
      return this.products.reduce((acc, p) => {
        acc.units += p.stock;
        acc.cost += p.stock * p.costPrice;
        acc.sale += p.stock * p.salePrice;
        if (p.stock <= p.minStock) acc.low += 1;
        return acc;
      }, { units: 0, cost: 0, sale: 0, low: 0 });
    },

    getLowProducts() {
      return this.products
        .filter(p => p.stock <= p.minStock)
        .sort((a, b) => a.stock - b.stock)
        .slice(0, 6);
    },

    stockStatus(product) {
      if (product.stock <= 0) return { label: 'منتهي', className: 'out' };
      if (product.stock <= product.minStock) return { label: 'منخفض', className: 'low' };
      return { label: 'متوفر', className: 'available' };
    },

    search(query) {
      const q = Utils.normalizeSearch(query);
      if (!q) return this.products;
      return this.products.filter(p =>
        Utils.normalizeSearch([
          p.name, p.partNumber, p.barcode, p.brand,
          p.vehicles, p.shelf, p.notes
        ].join(' ')).includes(q)
      );
    }
  };

  // ============================================================
  //  QR متوافق مع ZATCA Phase 1
  // ============================================================

  const ZatcaQR = {
    MAX_FIELD_LENGTH: 255,

    buildPhase1(data) {
      const encoder = new TextEncoder();
      const chunks = [];

      const appendField = (tag, value) => {
        const valueStr = String(value ?? '');
        const valueBytes = encoder.encode(valueStr);
        if (valueBytes.length === 0) {
          throw new Error(`حقل TLV رقم ${tag} فارغ — بيانات إلزامية`);
        }
        if (valueBytes.length > this.MAX_FIELD_LENGTH) {
          throw new Error(`حقل TLV رقم ${tag} يتجاوز 255 بايت`);
        }
        chunks.push(tag, valueBytes.length);
        for (const b of valueBytes) chunks.push(b);
      };

      appendField(1, data.sellerName);
      appendField(2, data.vatNumber);
      appendField(3, data.timestamp);
      appendField(4, this.formatAmount(data.totalWithVat));
      appendField(5, this.formatAmount(data.vatTotal));

      return this.bytesToBase64(new Uint8Array(chunks));
    },

    formatAmount(value) {
      const num = Utils.roundMoney(value);
      if (!Number.isFinite(num)) return '0';
      let str = num.toFixed(2);
      str = str.replace(/\.?0+$/, '');
      return str || '0';
    },

    buildTimestamp(date, time) {
      if (!date || !time) {
        throw new Error('تاريخ ووقت الفاتورة مطلوبان لتوليد QR');
      }
      let timeNorm = String(time).trim();
      if (/^\d{2}:\d{2}$/.test(timeNorm)) {
        timeNorm += ':00';
      } else if (!/^\d{2}:\d{2}:\d{2}$/.test(timeNorm)) {
        throw new Error('صيغة الوقت يجب أن تكون HH:MM أو HH:MM:SS');
      }
      const isoLocal = `${date}T${timeNorm}+03:00`;
      const dt = new Date(isoLocal);
      if (Number.isNaN(dt.getTime())) {
        throw new Error('تاريخ أو وقت الفاتورة غير صالح');
      }
      return dt.toISOString().replace(/\.\d{3}Z$/, 'Z');
    },

    validatePhase1(data) {
      if (!data.sellerName || !String(data.sellerName).trim()) {
        return { ok: false, reason: 'اسم البائع مطلوب لتوليد QR' };
      }
      if (!data.vatNumber || !/^\d{15}$/.test(String(data.vatNumber))) {
        return {
          ok: false,
          reason: 'الرقم الضريبي مطلوب ويجب أن يتكون من 15 رقمًا بالضبط'
        };
      }
      if (!data.timestamp || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(data.timestamp)) {
        return { ok: false, reason: 'الطابع الزمني بصيغة ISO 8601 UTC مطلوب' };
      }
      if (!Number.isFinite(data.totalWithVat) || data.totalWithVat < 0) {
        return { ok: false, reason: 'إجمالي الفاتورة غير صالح' };
      }
      if (!Number.isFinite(data.vatTotal) || data.vatTotal < 0) {
        return { ok: false, reason: 'إجمالي الضريبة غير صالح' };
      }
      return { ok: true };
    },

    bytesToBase64(bytes) {
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        for (let j = 0; j < chunk.length; j++) {
          binary += String.fromCharCode(chunk[j]);
        }
      }
      return btoa(binary);
    },

    parse(base64) {
      try {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const decoder = new TextDecoder('utf-8');
        const fields = [];
        let i = 0;
        while (i < bytes.length) {
          if (i + 2 > bytes.length) throw new Error('TLV مقطوع عند الرأس');
          const tag = bytes[i++];
          const len = bytes[i++];
          if (tag === 0) throw new Error('Tag صفري غير صالح');
          if (i + len > bytes.length) throw new Error(`حقل ${tag} مقطوع`);
          const valueBytes = bytes.slice(i, i + len);
          i += len;
          fields.push({
            tag,
            length: len,
            value: decoder.decode(valueBytes),
            rawBytes: Array.from(valueBytes)
          });
        }
        return { ok: true, fields };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    }
  };

  // ============================================================
  //  QR — إدارة التوليد والعرض
  //  - مع رقم ضريبي 15 رقمًا → ZATCA TLV
  //  - بدون رقم ضريبي → نص عربي بسيط (فاتورة مبيعات)
  // ============================================================

  const QR = {
    lastPayload: '',
    lastType: 'none', // 'zatca' | 'text' | 'none'
    lastError: '',

    async refresh(customData = null) {
      const canvas = UI.els.qrCanvas;
      const data = customData || Invoice.getInvoiceData();

      try {
        const payload = this.buildPayload(data);
        this.lastPayload = payload;
        this.lastType = this.detectType(payload);
        this.lastError = '';
        Invoice.state.qrText = payload;

        if (canvas) {
          this.clearCanvas(canvas);
          await this.draw(canvas, payload, 180);
        }

        const hint = this.lastType === 'zatca'
          ? `QR ZATCA Phase 1 — ${data.number}`
          : this.lastType === 'text'
            ? `QR مبيعات — ${data.number}`
            : `QR — ${data.number}`;
        UI.els.qrHint.textContent = hint;
        return payload;

      } catch (error) {
        this.lastError = error.message;
        this.lastPayload = '';
        this.lastType = 'none';
        Invoice.state.qrText = '';

        if (canvas) this.clearCanvas(canvas);
        UI.els.qrHint.textContent = `تعذر توليد QR: ${error.message}`;
        console.warn('QR generation failed:', error);
        return '';
      }
    },

    buildPayload(data) {
      const vatNumber = data.vatNumber || '';
      const hasVat = /^\d{15}$/.test(vatNumber);

      if (hasVat) {
        const timestamp = ZatcaQR.buildTimestamp(data.date, data.time);
        const payloadData = {
          sellerName: BUSINESS.name,
          vatNumber,
          timestamp,
          totalWithVat: data.totals?.total || 0,
          vatTotal: data.totals?.tax || 0
        };
        const validation = ZatcaQR.validatePhase1(payloadData);
        if (!validation.ok) {
          throw new Error(validation.reason);
        }
        return ZatcaQR.buildPhase1(payloadData);
      }

      // ✅ QR مبيعات — نص عربي بسيط (غير ضريبي)
      const lines = [
        BUSINESS.name,
        `فاتورة: ${String(data.number || '').trim()}`,
        `التاريخ: ${data.date || Utils.todayIso()} ${Utils.formatTime(data.time || Utils.currentTimeIso())}`,
        `الإجمالي: ${Utils.formatMoney(data.totals?.total || 0)}`
      ];
      return lines.join('\n');
    },

    buildPayloadSafe(data) {
      try {
        return this.buildPayload(data);
      } catch (error) {
        console.warn('QR build failed (safe):', error.message);
        return '';
      }
    },

    detectType(payload) {
      if (!payload) return 'none';
      if (payload.includes('\n')) return 'text';
      if (/^[A-Za-z0-9+/=]+$/.test(payload)) return 'zatca';
      return 'text';
    },

    draw(canvas, text, width) {
      return new Promise((resolve, reject) => {
        if (!window.QRCode || typeof window.QRCode.toCanvas !== 'function') {
          reject(new Error('مكتبة QR غير متاحة'));
          return;
        }
        if (!text) {
          reject(new Error('نص QR فارغ'));
          return;
        }
        window.QRCode.toCanvas(canvas, text, {
          width,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#111827', light: '#ffffff' }
        }, error => error ? reject(error) : resolve());
      });
    },

    clearCanvas(canvas) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  };

  // ============================================================
  //  الفاتورة (Invoice)
  // ============================================================

  const Invoice = {
    state: {
      items: [],
      nextItemId: 1,
      logoDataUrl: '',
      qrText: '',
      activeInvoiceId: null,
      editingInvoiceId: null,
      invoiceCommitted: false,
      inventoryCommittedAt: '',
      createdAt: '',
      updatedAt: '',
      revisionHistory: [],
      originalCommittedQty: new Map()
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
          ? 'هذه الفاتورة معتمدة مخزنيًا؛ عند حفظ التعديلات سيتم احتساب وتسوية فرق الكميات في المخزون فقط دون تكرار الفاتورة.'
          : 'هذه الفاتورة محفوظة كمسودة غير معتمدة مخزنيًا؛ حفظ التعديلات يحدث بياناتها دون خصم المخزون حتى يتم اعتمادها.';

        f.invoiceModeStatus.textContent = committed
          ? 'وضع تعديل فاتورة محفوظة (معتمدة مخزنيًا)'
          : 'وضع تعديل فاتورة محفوظة (غير معتمدة مخزنيًا)';
        f.invoiceModeStatus.className = 'invoice-mode-pill editing';

        f.savePdfBtn.textContent = committed ? 'حفظ التعديلات وتنزيل PDF' : 'اعتماد البيع وحفظ PDF';
        f.sharePdfBtn.textContent = committed ? 'حفظ التعديلات وإرسال واتساب' : 'اعتماد البيع وإرسال واتساب';
        f.printBtn.textContent = committed ? 'حفظ التعديلات والطباعة' : 'اعتماد البيع والطباعة';
      } else {
        if (committed) {
          f.invoiceModeStatus.textContent = 'فاتورة محفوظة ومعتمدة مخزنيًا';
          f.invoiceModeStatus.className = 'invoice-mode-pill committed';
          f.savePdfBtn.textContent = 'حفظ التعديلات وتنزيل PDF';
          f.sharePdfBtn.textContent = 'حفظ التعديلات وإرسال واتساب';
          f.printBtn.textContent = 'حفظ التعديلات والطباعة';
        } else {
          f.invoiceModeStatus.textContent = 'فاتورة جديدة (غير محفوظة في السجل بعد)';
          f.invoiceModeStatus.className = 'invoice-mode-pill';
          f.savePdfBtn.textContent = 'حفظ PDF واعتماد البيع';
          f.sharePdfBtn.textContent = 'إرسال الفاتورة واتساب واعتماد البيع';
          f.printBtn.textContent = 'طباعة واعتماد البيع';
        }
      }

      if (this.state.createdAt) {
        const updatedPart = this.state.updatedAt && this.state.updatedAt !== this.state.createdAt
          ? ` — آخر تعديل: ${Utils.formatDateTime(this.state.updatedAt)}`
          : '';
        f.invoiceTimestampsHint.textContent = `تاريخ الإنشاء: ${Utils.formatDateTime(this.state.createdAt)}${updatedPart}`;
      } else {
        f.invoiceTimestampsHint.textContent = 'تاريخ الإنشاء وآخر تعديل يُسجلان تلقائيًا بشكل مستقل عن تاريخ البيع.';
      }
    },

    addItem(item = {}) {
      const model = {
        id: this.state.nextItemId++,
        productId: String(item.productId || ''),
        partNumber: String(item.partNumber || ''),
        description: String(item.description || ''),
        quantity: Utils.positive(item.quantity, 1),
        unitPrice: Utils.nonNegative(item.unitPrice, 0)
      };
      this.state.items.push(model);
      this.renderItems();
      this.recalculate();
    },

    calculateItem(item, customTaxRate = null, customTaxIncluded = null) {
      const rateVal = customTaxRate !== null ? customTaxRate : UI.els.taxRate.value;
      const includedVal = customTaxIncluded !== null ? customTaxIncluded : UI.els.taxIncluded.checked;
      const rate = Utils.clamp(rateVal, 0, 100) / 100;
      const gross = Utils.nonNegative(item.unitPrice, 0) * Utils.positive(item.quantity, 1);
      let subtotal, tax, total;
      if (includedVal && rate > 0) {
        total = gross;
        subtotal = total / (1 + rate);
        tax = total - subtotal;
      } else {
        subtotal = gross;
        tax = subtotal * rate;
        total = subtotal + tax;
      }
      return { subtotal, tax, total };
    },

    getTotals(items = this.state.items, customTaxRate = null, customTaxIncluded = null) {
      return items.reduce((acc, item) => {
        const v = this.calculateItem(item, customTaxRate, customTaxIncluded);
        acc.subtotal += v.subtotal;
        acc.tax += v.tax;
        acc.total += v.total;
        return acc;
      }, { subtotal: 0, tax: 0, total: 0 });
    },

    recalculate() {
      this.updateRowAmounts();
      const totals = this.getTotals();
      UI.els.subtotalAmount.textContent = Utils.formatMoney(totals.subtotal);
      UI.els.taxAmount.textContent = Utils.formatMoney(totals.tax);
      UI.els.totalAmount.textContent = Utils.formatMoney(totals.total);

      // ✅ إدارة وضع "بدون ضريبة" (يخفي الحقول والأعمدة تلقائيًا)
      const hasTax = Number(UI.els.taxRate.value) > 0;
      document.body.classList.toggle('no-tax', !hasTax);
    },

    updateRowAmounts() {
      const rows = UI.els.itemsBody.querySelectorAll('tr[data-id]');
      rows.forEach(row => {
        const id = Number(row.dataset.id);
        const item = this.state.items.find(it => it.id === id);
        if (!item) return;
        const v = this.calculateItem(item);
        row.querySelector('[data-value="subtotal"]').textContent = Utils.formatNumber(v.subtotal);
        row.querySelector('[data-value="tax"]').textContent = Utils.formatNumber(v.tax);
        row.querySelector('[data-value="total"]').textContent = Utils.formatNumber(v.total);
      });
    },

    renderItems() {
      const tbody = UI.els.itemsBody;
      const fragment = document.createDocumentFragment();
      this.state.items.forEach((item, index) => {
        const product = item.productId ? Inventory.find(item.productId) : null;
        const linked = Boolean(product);
        const missingLinked = Boolean(item.productId && !product);

        let stockText = `<small class="manual-item-label">بند يدوي</small>`;
        if (linked) {
          stockText = `<small class="linked-stock ${product.stock <= product.minStock ? 'low' : ''}">من المخزون — المتوفر ${Utils.formatQuantity(product.stock)}</small>`;
        } else if (missingLinked) {
          stockText = `<small class="linked-stock low">تنبيه: هذا المنتج حُذف من المخزون — تعديل الكمية مسموح لكن لن يُسوَّى مع المخزون</small>`;
        }

        const tr = document.createElement('tr');
        tr.dataset.id = item.id;
        tr.innerHTML = `
          <td>${index + 1}</td>
          <td>
            <input class="part-number-input" data-field="partNumber" value="${Utils.escapeHtml(item.partNumber)}" maxlength="60" placeholder="اختياري" ${linked ? 'readonly' : ''}>
          </td>
          <td>
            <input class="description-input" data-field="description" value="${Utils.escapeHtml(item.description)}" maxlength="160" placeholder="اسم القطعة أو وصفها" ${linked ? 'readonly' : ''}>
            ${stockText}
          </td>
          <td><input class="latin-digits" lang="en-US" dir="ltr" data-field="quantity" type="number" min="0.01" step="0.01" value="${item.quantity}"></td>
          <td><input class="latin-digits" lang="en-US" dir="ltr" data-field="unitPrice" type="number" min="0" step="0.01" value="${item.unitPrice}"></td>
          <td class="amount-cell" data-value="subtotal" data-tax-col="1">0.00</td>
          <td class="amount-cell" data-value="tax" data-tax-col="1">0.00</td>
          <td class="amount-cell" data-value="total">0.00</td>
          <td><button class="delete-item" data-delete-item type="button" aria-label="حذف البند">×</button></td>
        `;
        fragment.appendChild(tr);
      });
      tbody.innerHTML = '';
      tbody.appendChild(fragment);
      this.updateRowAmounts();
    },

    getInvoiceData() {
      const totals = this.getTotals();
      const nowIso = new Date().toISOString();
      const invoiceId = this.state.editingInvoiceId || this.state.activeInvoiceId || Utils.makeId('inv');
      const createdAt = this.state.createdAt || nowIso;

      return {
        version: 2,
        invoiceId,
        id: invoiceId,
        title: UI.els.invoiceTitle.value.trim() || 'فاتورة مبيعات',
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
        items: this.state.items.map(item => ({
          productId: String(item.productId || ''),
          partNumber: String(item.partNumber || '').trim(),
          description: String(item.description || '').trim(),
          quantity: Utils.positive(item.quantity, 1),
          unitPrice: Utils.nonNegative(item.unitPrice, 0)
        })),
        totals,
        createdAt,
        updatedAt: nowIso,
        savedAt: nowIso,
        revisionHistory: Array.isArray(this.state.revisionHistory) ? [...this.state.revisionHistory] : []
      };
    },

    validate(existingEntry = null) {
      const f = UI.els;
      if (!f.invoiceNumber.value.trim()) {
        UI.showStatus('أدخل رقم الفاتورة.', true);
        f.invoiceNumber.focus();
        return false;
      }
      const hasValidItem = this.state.items.some(item =>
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

      const isAlreadyCommitted = Boolean(existingEntry?.inventoryCommitted || this.state.invoiceCommitted);
      const oldMap = isAlreadyCommitted && existingEntry
        ? Utils.aggregateLinkedItems(existingEntry.items)
        : new Map();
      const newMap = Utils.aggregateLinkedItems(this.state.items);

      const allProductIds = new Set([...oldMap.keys(), ...newMap.keys()]);
      for (const productId of allProductIds) {
        const oldQty = oldMap.get(productId) || 0;
        const newQty = newMap.get(productId) || 0;
        const diff = Utils.roundQty(newQty - oldQty);
        const product = Inventory.find(productId);

        if (!product) {
          if (newQty > 0 && oldQty === 0) {
            UI.showStatus('لا يمكن إضافة منتج محذوف من المخزون إلى الفاتورة. أضف المنتج أولًا أو احذف البند.', true);
            return false;
          }
          continue;
        }

        if (!isAlreadyCommitted && newQty > product.stock) {
          UI.showStatus(`الكمية المطلوبة من "${product.name}" هي ${Utils.formatQuantity(newQty)} والمتوفر ${Utils.formatQuantity(product.stock)} فقط.`, true);
          return false;
        }

        if (isAlreadyCommitted && diff > 0 && diff > product.stock) {
          UI.showStatus(`الزيادة المطلوبة من "${product.name}" هي ${Utils.formatQuantity(diff)} والمتوفر في المخزون ${Utils.formatQuantity(product.stock)} فقط.`, true);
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
      if ((beforeEntry.date || '') !== (afterData.date || '') || (beforeEntry.time || '') !== (afterData.time || '')) {
        changes.push(`تغيير تاريخ/وقت البيع من ${beforeEntry.date} ${beforeEntry.time} إلى ${afterData.date} ${afterData.time}`);
      }
      if ((beforeEntry.customerName || '') !== (afterData.customerName || '')) {
        changes.push(`تغيير اسم العميل من "${beforeEntry.customerName || 'فارغ'}" إلى "${afterData.customerName || 'فارغ'}"`);
      }
      if (Utils.roundMoney(beforeEntry.totals?.total) !== Utils.roundMoney(afterData.totals?.total)) {
        changes.push(`تغيير الإجمالي من ${Utils.formatMoney(beforeEntry.totals?.total || 0)} إلى ${Utils.formatMoney(afterData.totals?.total || 0)}`);
      }

      const describeItem = (it) => {
        const label = it.description || it.partNumber || 'بند';
        return `${label} (الكمية: ${Utils.formatQuantity(it.quantity)} × السعر: ${Utils.formatNumber(it.unitPrice)})`;
      };

      const oldItems = Array.isArray(beforeEntry.items) ? beforeEntry.items : [];
      const newItems = Array.isArray(afterData.items) ? afterData.items : [];
      const maxLen = Math.max(oldItems.length, newItems.length);

      for (let i = 0; i < maxLen; i++) {
        const o = oldItems[i];
        const n = newItems[i];
        if (!o && n) {
          changes.push(`إضافة بند: ${describeItem(n)}`);
        } else if (o && !n) {
          changes.push(`حذف بند: ${describeItem(o)}`);
        } else if (
          o.productId !== n.productId ||
          o.partNumber !== n.partNumber ||
          o.description !== n.description ||
          Utils.roundQty(o.quantity) !== Utils.roundQty(n.quantity) ||
          Utils.roundMoney(o.unitPrice) !== Utils.roundMoney(n.unitPrice)
        ) {
          changes.push(`تعديل البند #${i + 1}: من [${describeItem(o)}] إلى [${describeItem(n)}]`);
        }
      }

      if (!changes.length) {
        changes.push('تحديث بيانات الفاتورة دون تغيير في البنود أو الإجمالي');
      }
      return changes;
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
        items: (Array.isArray(entry.items) ? entry.items : []).map(it => ({ ...it })),
        totals: { ...(entry.totals || { subtotal: 0, tax: 0, total: 0 }) }
      };
    },

    persistInvoice(data, { commitIfDraft = false } = {}) {
      const history = Storage.readHistory();
      const targetId = this.state.editingInvoiceId || this.state.activeInvoiceId || data.invoiceId;
      const existingIndex = history.findIndex(e => e.invoiceId === targetId);
      const existingEntry = existingIndex >= 0 ? history[existingIndex] : null;

      if (!this.validate(existingEntry)) {
        return { ok: false, reason: 'validation' };
      }

      const productsBackup = JSON.parse(JSON.stringify(Inventory.products));
      const movementsBackup = JSON.parse(JSON.stringify(Inventory.movements));
      const historyBackup = JSON.parse(JSON.stringify(history));

      try {
        const wasCommitted = Boolean(existingEntry?.inventoryCommitted || this.state.invoiceCommitted);
        const shouldCommitNow = wasCommitted || commitIfDraft;
        const oldMap = wasCommitted && existingEntry
          ? Utils.aggregateLinkedItems(existingEntry.items)
          : new Map();
        const newMap = shouldCommitNow
          ? Utils.aggregateLinkedItems(data.items)
          : new Map();

        let movementsApplied = 0;

        if (shouldCommitNow) {
          const allProductIds = new Set([...oldMap.keys(), ...newMap.keys()]);
          for (const productId of allProductIds) {
            const oldQty = oldMap.get(productId) || 0;
            const newQty = newMap.get(productId) || 0;
            const diff = Utils.roundQty(newQty - oldQty);
            if (diff === 0) continue;

            const product = Inventory.find(productId);

            if (!product) {
              console.warn(`[persistInvoice] المنتج ${productId} محذوف من المخزون — تم تجاوز تسوية الكمية (${diff})`);
              continue;
            }

            const beforeStock = Utils.roundQty(product.stock);
            const afterStock = Utils.roundQty(beforeStock - diff);
            if (afterStock < 0) {
              throw new Error(`الرصيد غير كافٍ للمنتج ${product.name}`);
            }

            product.stock = afterStock;
            product.updatedAt = data.updatedAt;
            movementsApplied++;

            if (!wasCommitted) {
              Inventory.recordMovement({
                product,
                type: 'sale',
                quantity: -newQty,
                beforeStock,
                afterStock,
                invoiceNumber: data.number,
                note: `اعتماد بيع فاتورة رقم ${data.number}`
              }, false);
            } else {
              const reasonText = diff > 0
                ? `تسوية تعديل فاتورة (${data.number}): زيادة الكمية المباعة من ${Utils.formatQuantity(oldQty)} إلى ${Utils.formatQuantity(newQty)} (فرق -${Utils.formatQuantity(diff)})`
                : `تسوية تعديل فاتورة (${data.number}): تخفيض الكمية المباعة من ${Utils.formatQuantity(oldQty)} إلى ${Utils.formatQuantity(newQty)} (إعادة +${Utils.formatQuantity(Math.abs(diff))})`;

              Inventory.recordMovement({
                product,
                type: 'adjustment',
                quantity: -diff,
                beforeStock,
                afterStock,
                invoiceNumber: data.number,
                note: reasonText
              }, false);
            }
          }
        }

        const nowIso = new Date().toISOString();
        const createdAt = existingEntry?.createdAt || data.createdAt || nowIso;
        const revisions = Array.isArray(existingEntry?.revisionHistory)
          ? [...existingEntry.revisionHistory]
          : [];

        if (existingEntry) {
          const changes = this.buildDiffSummary(existingEntry, data);
          const hasRealChanges = changes.some(c =>
            c !== 'تحديث بيانات الفاتورة دون تغيير في البنود أو الإجمالي'
          );
          if (hasRealChanges) {
            revisions.unshift({
              revisionId: Utils.makeId('rev'),
              invoiceNumber: data.number,
              createdAt,
              saleDate: data.date,
              saleTime: data.time,
              editedAt: nowIso,
              totalBefore: Utils.roundMoney(existingEntry.totals?.total || 0),
              totalAfter: Utils.roundMoney(data.totals?.total || 0),
              changes,
              before: this.createSnapshot(existingEntry),
              after: this.createSnapshot({
                ...data,
                inventoryCommitted: shouldCommitNow
              })
            });
          }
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
            ? (existingEntry?.inventoryCommittedAt || this.state.inventoryCommittedAt || nowIso)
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

        const invSaved = Inventory.save();
        if (!invSaved) throw new Error('فشل حفظ بيانات المخزون');

        const histSaved = Storage.write(STORAGE_KEYS.history, nextHistory.slice(0, MAX_HISTORY));
        if (!histSaved) throw new Error('فشل حفظ سجل الفواتير');

        this.state.activeInvoiceId = record.invoiceId;
        this.state.editingInvoiceId = record.invoiceId;
        this.state.invoiceCommitted = record.inventoryCommitted;
        this.state.inventoryCommittedAt = record.inventoryCommittedAt;
        this.state.createdAt = record.createdAt;
        this.state.updatedAt = record.updatedAt;
        this.state.revisionHistory = record.revisionHistory;
        this.state.originalCommittedQty = record.inventoryCommitted
          ? Utils.aggregateLinkedItems(record.items)
          : new Map();

        this.updateModeUI();
        this.renderItems();
        this.recalculate();

        return {
          ok: true,
          record,
          wasEdited: Boolean(existingEntry),
          movementsApplied,
          newlyCommitted: !wasCommitted && shouldCommitNow
        };
      } catch (error) {
        console.error('فشل حفظ الفاتورة وتنفيذ التراجع:', error);
        Inventory.products = productsBackup;
        Inventory.movements = movementsBackup;
        Inventory.save();
        Storage.write(STORAGE_KEYS.history, historyBackup);
        UI.showStatus('تعذر إتمام الحفظ وتم التراجع عن جميع التغييرات لحماية سلامة المخزون والفواتير.', true);
        return { ok: false, reason: 'rollback' };
      }
    },

    loadForEdit(invoiceId) {
      const history = Storage.readHistory();
      const entry = history.find(e => e.invoiceId === invoiceId);
      if (!entry) {
        UI.showStatus('تعذر العثور على الفاتورة المطلوبة.', true);
        return false;
      }

      const f = UI.els;
      f.invoiceTitle.value = entry.title || 'فاتورة مبيعات';
      f.invoiceNumber.value = entry.number || Utils.generateInvoiceNumber();
      f.invoiceDate.value = entry.date || Utils.todayIso();
      f.invoiceTime.value = entry.time || Utils.currentTimeIso();
      f.customerName.value = entry.customerName || '';
      f.whatsappNumber.value = entry.whatsappNumber || '';
      f.sellerVatNumber.value = String(entry.vatNumber || '').replace(/\D/g, '').slice(0, 15);
      f.taxRate.value = String(entry.taxRate ?? 0);
      f.taxIncluded.checked = entry.taxIncluded !== false;
      f.invoiceTerms.value = entry.terms || '';

      this.state.activeInvoiceId = entry.invoiceId;
      this.state.editingInvoiceId = entry.invoiceId;
      this.state.invoiceCommitted = Boolean(entry.inventoryCommitted);
      this.state.inventoryCommittedAt = entry.inventoryCommittedAt || '';
      this.state.createdAt = entry.createdAt || entry.savedAt || '';
      this.state.updatedAt = entry.updatedAt || entry.savedAt || '';
      this.state.revisionHistory = Array.isArray(entry.revisionHistory) ? [...entry.revisionHistory] : [];
      this.state.originalCommittedQty = entry.inventoryCommitted
        ? Utils.aggregateLinkedItems(entry.items)
        : new Map();

      this.state.items = [];
      this.state.nextItemId = 1;
      const items = Array.isArray(entry.items) && entry.items.length ? entry.items : [{}];
      items.forEach(item => {
        this.state.items.push({
          id: this.state.nextItemId++,
          productId: String(item.productId || ''),
          partNumber: String(item.partNumber || ''),
          description: String(item.description || ''),
          quantity: Utils.positive(item.quantity, 1),
          unitPrice: Utils.nonNegative(item.unitPrice, 0)
        });
      });

      this.renderItems();
      this.recalculate();
      this.updateModeUI();
      QR.refresh();
      UI.closeModal(UI.els.historyModal);
      UI.showStatus(`تم تحميل الفاتورة ${entry.number} للتعديل. اضغط «حفظ التعديلات» بعد الانتهاء.`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return true;
    },

    exitEditMode(resetForm = true) {
      this.state.editingInvoiceId = null;
      if (resetForm) {
        this.resetToFreshInvoice();
      } else {
        this.updateModeUI();
      }
    },

    resetToFreshInvoice() {
      const f = UI.els;
      f.invoiceNumber.value = Utils.generateInvoiceNumber();
      f.invoiceDate.value = Utils.todayIso();
      f.invoiceTime.value = Utils.currentTimeIso();
      f.customerName.value = '';
      f.whatsappNumber.value = '';

      // ✅ إعادة الشروط إلى السياسة المحفوظة (أو السياسة الافتراضية)
      const savedSettings = Storage.read(STORAGE_KEYS.settings, null);
      f.invoiceTerms.value = String(savedSettings?.terms || DEFAULT_TERMS);

      // ✅ افتراضي: بدون ضريبة (المستخدم غير مسجل ضريبيًا)
      const hasVat = /^\d{15}$/.test(f.sellerVatNumber.value.trim());
      f.taxRate.value = hasVat ? '15' : '0';
      f.taxIncluded.checked = false;

      this.state.items = [];
      this.state.nextItemId = 1;
      this.state.activeInvoiceId = null;
      this.state.editingInvoiceId = null;
      this.state.invoiceCommitted = false;
      this.state.inventoryCommittedAt = '';
      this.state.createdAt = '';
      this.state.updatedAt = '';
      this.state.revisionHistory = [];
      this.state.originalCommittedQty = new Map();

      this.addItem({});
      this.recalculate();
      this.updateModeUI();
      QR.refresh();
    },

    saveSettings() {
      const settings = {
        vatNumber: UI.els.sellerVatNumber.value.trim(),
        taxRate: Utils.clamp(UI.els.taxRate.value, 0, 100),
        taxIncluded: UI.els.taxIncluded.checked,
        invoiceTitle: UI.els.invoiceTitle.value,
        terms: UI.els.invoiceTerms.value,
        logoDataUrl: this.state.logoDataUrl
      };
      Storage.write(STORAGE_KEYS.settings, settings);
    },

    loadSettings() {
      const saved = Storage.read(STORAGE_KEYS.settings, null) ||
                    Storage.read('yousefAutoPartsInvoiceSettingsV1', null);
      const f = UI.els;

      if (!saved || typeof saved !== 'object') {
        // ✅ إعدادات افتراضية: بدون ضريبة + السياسة الجديدة
        f.taxRate.value = '0';
        f.taxIncluded.checked = false;
        f.invoiceTerms.value = DEFAULT_TERMS;
        return;
      }

      const savedVat = String(saved.vatNumber || '').replace(/\D/g, '').slice(0, 15);
      f.sellerVatNumber.value = savedVat;

      // ✅ إذا لا يوجد رقم ضريبي، أجبر taxRate على 0
      const hasVat = /^\d{15}$/.test(savedVat);
      if (hasVat) {
        f.taxRate.value = String(saved.taxRate ?? 15);
        f.taxIncluded.checked = saved.taxIncluded !== false;
      } else {
        f.taxRate.value = '0';
        f.taxIncluded.checked = false;
      }

      f.invoiceTitle.value = String(saved.invoiceTitle || 'فاتورة مبيعات');
      // ✅ لو المستخدم ما عدّل الشروط سابقًا، تظهر السياسة الجديدة تلقائيًا
      f.invoiceTerms.value = String(saved.terms || DEFAULT_TERMS);
      this.state.logoDataUrl = String(saved.logoDataUrl || '');
      this.updateLogoPreview();
    },

    updateLogoPreview() {
      const has = Boolean(this.state.logoDataUrl);
      UI.els.logoPreviewWrap.hidden = !has;
      if (has) {
        UI.els.logoPreview.src = this.state.logoDataUrl;
        UI.els.logoStatus.textContent = 'صورة المحل محفوظة داخل هذا الجهاز وتظهر في الفاتورة.';
      } else {
        UI.els.logoPreview.removeAttribute('src');
        UI.els.logoStatus.textContent = 'تظهر الصورة في بيانات المحل والفاتورة. PNG أو JPG أو WebP، بحد أقصى 2 ميجابايت.';
      }
    },

    async handleLogoUpload(file) {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        UI.showStatus('الملف المختار ليس صورة.', true);
        return false;
      }
      if (file.size > 2 * 1024 * 1024) {
        UI.showStatus('حجم صورة المحل أكبر من 2 ميجابايت.', true);
        return false;
      }
      try {
        const dataUrl = await this.resizeImage(file, 500, 500, 0.88);
        this.state.logoDataUrl = dataUrl;
        this.updateLogoPreview();
        this.saveSettings();
        UI.showStatus('تم حفظ الشعار داخل هذا الجهاز.');
        return true;
      } catch (error) {
        UI.showStatus('تعذر قراءة الشعار المختار.', true);
        console.error(error);
        return false;
      }
    },

    resizeImage(file, maxWidth, maxHeight, quality) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = () => {
          const img = new Image();
          img.onerror = reject;
          img.onload = () => {
            const ratio = Math.min(maxWidth / img.width, maxHeight / img.height, 1);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * ratio));
            canvas.height = Math.max(1, Math.round(img.height * ratio));
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/webp', quality));
          };
          img.src = String(reader.result);
        };
        reader.readAsDataURL(file);
      });
    },

    removeLogo() {
      this.state.logoDataUrl = '';
      this.updateLogoPreview();
      this.saveSettings();
      UI.showStatus('تم حذف صورة المحل.');
    }
  };

  // ============================================================
  //  الطباعة وإنشاء PDF
  // ============================================================

  const Print = {
    async renderPrint(data) {
      const effectiveLogo = data.logoDataUrl || Invoice.state.logoDataUrl || '';
      const qrPayload = QR.buildPayloadSafe(data);
      const qrIsZatca = Boolean(qrPayload) && !qrPayload.includes('\n') && /^[A-Za-z0-9+/=]+$/.test(qrPayload);
      const hasTax = Number(data.taxRate) > 0 && Number(data.totals.tax) > 0;

      const rows = data.items.map((item, index) => {
        const v = Invoice.calculateItem(item, data.taxRate, data.taxIncluded);
        return `
          <tr>
            <td>${index + 1}</td>
            <td>${Utils.escapeHtml(item.partNumber || '—')}</td>
            <td class="desc">${Utils.escapeHtml(item.description || '—')}</td>
            <td>${Utils.formatNumber(item.quantity)}</td>
            <td>${Utils.formatNumber(item.unitPrice)}</td>
            ${hasTax ? `<td>${Utils.formatNumber(v.subtotal)}</td><td>${Utils.formatNumber(v.tax)}</td>` : ''}
            <td>${Utils.formatNumber(v.total)}</td>
          </tr>`;
      }).join('');

      const logo = effectiveLogo
        ? `<img class="print-logo" src="${effectiveLogo}" alt="شعار المنشأة">`
        : '<div></div>';
      const vatLine = data.vatNumber
        ? `<div><strong>الرقم الضريبي:</strong> <span dir="ltr">${Utils.escapeHtml(data.vatNumber)}</span></div>`
        : '';
      const customerLine = data.customerName
        ? `<div><strong>اسم العميل:</strong> ${Utils.escapeHtml(data.customerName)}</div>`
        : '';

      // ✅ عرض السياسة كاملة مع احترام فواصل الأسطر
      const terms = data.terms
        ? `<div class="print-terms"><strong>سياسة الاستبدال والاسترجاع:</strong><br>${Utils.escapeHtml(data.terms).replace(/\r?\n/g, '<br>')}</div>`
        : '';

      const qrWarning = !qrPayload
        ? '<div class="print-qr-warning">⚠️ تعذر توليد QR</div>'
        : '';

      const taxHeaders = hasTax ? '<th>قبل الضريبة</th><th>الضريبة</th>' : '';
      const taxSummary = hasTax
        ? `<div><span>المجموع قبل الضريبة</span><strong>${Utils.formatMoney(data.totals.subtotal)}</strong></div>
           <div><span>ضريبة القيمة المضافة (${Utils.formatNumber(data.taxRate)}%)</span><strong>${Utils.formatMoney(data.totals.tax)}</strong></div>`
        : '';
      const totalLabel = hasTax ? 'الإجمالي شامل الضريبة' : 'الإجمالي';

      const container = UI.els.invoicePrintContainer;
      container.innerHTML = `
        <div class="print-sheet">
          <div class="print-header">
            <div>${logo}</div>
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
            ${vatLine}
            ${customerLine}
          </div>

          <table class="print-table">
            <thead>
              <tr>
                <th>#</th><th>رقم القطعة</th><th>الوصف</th><th>الكمية</th><th>سعر الوحدة</th>${taxHeaders}<th>الإجمالي</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>

          <div class="print-bottom">
            <div class="print-summary">
              ${taxSummary}
              <div><span>${totalLabel}</span><strong>${Utils.formatMoney(data.totals.total)}</strong></div>
            </div>
            <div class="print-qr">
              <canvas id="printQrCanvas" width="130" height="130"></canvas>
              <div class="print-qr-label">رمز QR</div>
              <div class="print-qr-sub">${qrIsZatca ? 'ZATCA Phase 1 — TLV' : (qrPayload ? 'QR مبيعات' : '—')}</div>
              ${qrWarning}
            </div>
          </div>
          ${terms}
          <div class="print-footer">
            ${Utils.escapeHtml(BUSINESS.name)} — السجل التجاري <span dir="ltr">${Utils.escapeHtml(BUSINESS.commercialRegistration)}</span>
          </div>
        </div>`;

      if (qrPayload) {
        try {
          const printCanvas = document.getElementById('printQrCanvas');
          await QR.draw(printCanvas, qrPayload, 130);
        } catch (error) {
          console.warn('Print QR draw failed:', error);
        }
      }
      return container.querySelector('.print-sheet');
    },

    async createPdfBlob(data) {
      if (!window.html2canvas || !window.jspdf?.jsPDF) {
        throw new Error('مكتبات PDF غير متاحة');
      }
      const sheet = await this.renderPrint(data);
      await document.fonts?.ready;
      const container = UI.els.invoicePrintContainer;
      const previous = { left: container.style.left, top: container.style.top, zIndex: container.style.zIndex };
      container.style.left = '0';
      container.style.top = '0';
      container.style.zIndex = '-1';

      try {
        const canvas = await window.html2canvas(sheet, {
          scale: 2,
          backgroundColor: '#ffffff',
          useCORS: true,
          logging: false,
          windowWidth: sheet.scrollWidth,
          windowHeight: sheet.scrollHeight
        });
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
        const pageWidthMm = 210;
        const pageHeightMm = 297;
        const pageHeightPx = Math.floor(canvas.width * pageHeightMm / pageWidthMm);
        let offsetY = 0;
        let page = 0;
        while (offsetY < canvas.height) {
          const sliceHeight = Math.min(pageHeightPx, canvas.height - offsetY);
          const pageCanvas = document.createElement('canvas');
          pageCanvas.width = canvas.width;
          pageCanvas.height = sliceHeight;
          pageCanvas.getContext('2d').drawImage(canvas, 0, offsetY, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);
          const imageData = pageCanvas.toDataURL('image/jpeg', 0.94);
          const imageHeightMm = sliceHeight * pageWidthMm / canvas.width;
          if (page > 0) pdf.addPage();
          pdf.addImage(imageData, 'JPEG', 0, 0, pageWidthMm, imageHeightMm, undefined, 'FAST');
          offsetY += sliceHeight;
          page++;
        }
        return pdf.output('blob');
      } finally {
        container.style.left = previous.left;
        container.style.top = previous.top;
        container.style.zIndex = previous.zIndex;
      }
    }
  };

  // ============================================================
  //  واتساب
  // ============================================================

  const WhatsApp = {
    buildMessage(data) {
      const lines = [
        `فاتورة من ${BUSINESS.name}`,
        `رقم الفاتورة: ${data.number}`,
        `تاريخ البيع: ${Utils.formatDate(data.date)}`,
        `الوقت: ${Utils.formatTime(data.time)}`
      ];
      if (data.customerName) {
        lines.push(`العميل: ${data.customerName}`);
      }
      lines.push(`الإجمالي: ${Utils.formatMoney(data.totals.total)}`);
      lines.push('تم تجهيز ملف الفاتورة بصيغة PDF.');
      return lines.join('\n');
    },

    buildUrl(numberValue, message) {
      const number = Utils.normalizeWhatsapp(numberValue);
      const encoded = encodeURIComponent(message);
      return number
        ? `https://wa.me/${number}?text=${encoded}`
        : `https://api.whatsapp.com/send?text=${encoded}`;
    }
  };

  // ============================================================
  //  المتحكم الرئيسي (App)
  // ============================================================

  const App = {
    init() {
      UI.init();
      Invoice.loadSettings();
      Inventory.load();
      Storage.readHistory();
      this.setupEventListeners();
      this.initializeInvoice();
      this.renderDashboard();
      this.renderProductsTable();
      this.renderProductPicker();
      this.applyLatinInputs();
    },

    initializeInvoice() {
      Invoice.resetToFreshInvoice();
    },

    setupEventListeners() {
      const f = UI.els;

      f.addItemBtn.addEventListener('click', () => Invoice.addItem());
      f.addFromInventoryBtn.addEventListener('click', () => this.openProductPicker());

      f.itemsBody.addEventListener('input', this.handleItemInput.bind(this));
      f.itemsBody.addEventListener('click', this.handleItemClick.bind(this));

      [f.invoiceTitle, f.invoiceDate, f.invoiceTime, f.taxRate, f.invoiceTerms].forEach(el =>
        el.addEventListener('input', this.handleInvoiceChange.bind(this))
      );
      f.customerName.addEventListener('input', () => { /* اسم العميل لا يدخل في QR */ });
      f.invoiceNumber.addEventListener('input', () => {
        Invoice.recalculate();
        Invoice.updateModeUI();
        QR.refresh();
      });
      f.taxIncluded.addEventListener('change', this.handleInvoiceChange.bind(this));
      f.sellerVatNumber.addEventListener('input', () => {
        f.sellerVatNumber.value = Utils.toLatinDigits(f.sellerVatNumber.value).replace(/\D/g, '').slice(0, 15);
        Invoice.saveSettings();
        QR.refresh();
      });
      f.whatsappNumber.addEventListener('input', () => {
        f.whatsappNumber.value = Utils.toLatinDigits(f.whatsappNumber.value).replace(/[^0-9+]/g, '').slice(0, 18);
      });

      f.logoUpload.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (file) {
          await Invoice.handleLogoUpload(file);
          e.target.value = '';
        }
      });
      f.removeLogoBtn.addEventListener('click', () => Invoice.removeLogo());

      f.saveEditsBtn.addEventListener('click', () => this.saveEditedInvoice());
      f.saveEditBannerBtn.addEventListener('click', () => this.saveEditedInvoice());
      f.cancelEditBtn.addEventListener('click', () => this.cancelInvoiceEdit());
      f.cancelEditBannerBtn.addEventListener('click', () => this.cancelInvoiceEdit());

      f.savePdfBtn.addEventListener('click', () => this.runAction(f.savePdfBtn, this.savePdf.bind(this)));
      f.sharePdfBtn.addEventListener('click', () => this.runAction(f.sharePdfBtn, this.sharePdf.bind(this)));
      f.printBtn.addEventListener('click', () => this.runAction(f.printBtn, this.printInvoice.bind(this)));
      f.newInvoiceBtn.addEventListener('click', () => this.newInvoice());

      [f.productsBtn, f.openProductsBtn].forEach(btn => btn.addEventListener('click', () => this.openProducts()));
      f.closeProductsBtn.addEventListener('click', () => UI.closeModal(f.productsModal));
      f.productsModal.querySelectorAll('[data-close-products]').forEach(el =>
        el.addEventListener('click', () => UI.closeModal(f.productsModal))
      );
      f.productForm.addEventListener('submit', this.saveProduct.bind(this));
      f.resetProductBtn.addEventListener('click', () => UI.resetProductForm());
      f.productSearch.addEventListener('input', () => this.renderProductsTable());
      f.productsBody.addEventListener('click', this.handleProductTableClick.bind(this));
      f.exportProductsCsvBtn.addEventListener('click', () => this.exportProductsCsv());

      f.closePickerBtn.addEventListener('click', () => UI.closeModal(f.productPickerModal));
      f.productPickerModal.querySelectorAll('[data-close-picker]').forEach(el =>
        el.addEventListener('click', () => UI.closeModal(f.productPickerModal))
      );
      f.pickerSearch.addEventListener('input', () => this.renderProductPicker());
      f.pickerList.addEventListener('click', this.handlePickerClick.bind(this));

      f.openMovementsBtn.addEventListener('click', () => this.openMovements());
      f.closeMovementsBtn.addEventListener('click', () => UI.closeModal(f.movementsModal));
      f.movementsModal.querySelectorAll('[data-close-movements]').forEach(el =>
        el.addEventListener('click', () => UI.closeModal(f.movementsModal))
      );

      f.exportBackupBtn.addEventListener('click', () => this.exportBackup());
      f.importBackupInput.addEventListener('change', (e) => this.importBackup(e));

      f.historyBtn.addEventListener('click', () => this.openHistory());
      f.closeHistoryBtn.addEventListener('click', () => UI.closeModal(f.historyModal));
      f.historyModal.querySelectorAll('[data-close-history]').forEach(el =>
        el.addEventListener('click', () => UI.closeModal(f.historyModal))
      );
      f.historySearch.addEventListener('input', () => this.renderHistory());
      f.historyList.addEventListener('click', this.handleHistoryListClick.bind(this));

      f.closeRevisionsBtn.addEventListener('click', () => UI.closeModal(f.revisionsModal));
      f.revisionsModal.querySelectorAll('[data-close-revisions]').forEach(el =>
        el.addEventListener('click', () => UI.closeModal(f.revisionsModal))
      );

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        UI.closeModal(f.revisionsModal);
        UI.closeModal(f.productsModal);
        UI.closeModal(f.productPickerModal);
        UI.closeModal(f.movementsModal);
        UI.closeModal(f.historyModal);
      });
    },

    handleInvoiceChange() {
      const rate = Utils.clamp(UI.els.taxRate.value, 0, 100);
      if (String(rate) !== UI.els.taxRate.value && document.activeElement !== UI.els.taxRate) {
        UI.els.taxRate.value = String(rate);
      }
      Invoice.recalculate();
      if (!Invoice.isEditing()) {
        Invoice.saveSettings();
      }
      QR.refresh();
    },

    handleItemInput(e) {
      const input = e.target.closest('input[data-field]');
      if (!input) return;
      const row = input.closest('tr[data-id]');
      const item = Invoice.state.items.find(it => it.id === Number(row.dataset.id));
      if (!item) return;
      const field = input.dataset.field;
      if (field === 'quantity') item.quantity = Utils.positive(input.value, 1);
      else if (field === 'unitPrice') item.unitPrice = Utils.nonNegative(input.value, 0);
      else item[field] = input.value;
      Invoice.recalculate();
      QR.refresh();
    },

    handleItemClick(e) {
      const btn = e.target.closest('[data-delete-item]');
      if (!btn) return;
      const row = btn.closest('tr[data-id]');
      const id = Number(row.dataset.id);
      if (Invoice.state.items.length === 1) {
        const first = Invoice.state.items[0];
        Invoice.state.items[0] = { id: first.id, productId: '', partNumber: '', description: '', quantity: 1, unitPrice: 0 };
      } else {
        Invoice.state.items = Invoice.state.items.filter(it => it.id !== id);
      }
      Invoice.renderItems();
      Invoice.recalculate();
      QR.refresh();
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
      setTimeout(() => UI.els.pickerSearch.focus(), 50);
    },

    handlePickerClick(e) {
      const btn = e.target.closest('[data-picker-add]');
      if (!btn) return;
      const productId = btn.dataset.pickerAdd;
      const product = Inventory.find(productId);
      if (!product) return;

      const existing = Invoice.state.items.find(it => it.productId === product.id);
      const alreadyReservedInOriginal = this.getOriginalCommittedQtyForProduct(product.id);
      const maxAllowed = Utils.roundQty(product.stock + alreadyReservedInOriginal);

      if (maxAllowed <= 0) {
        UI.showStatus(`المنتج "${product.name}" منتهي من المخزون.`, true);
        return;
      }

      if (existing) {
        if (existing.quantity + 1 > maxAllowed) {
          UI.showStatus(`الكمية المطلوبة من "${product.name}" أكبر من المتاح (${Utils.formatQuantity(maxAllowed)}).`, true);
          return;
        }
        existing.quantity += 1;
        Invoice.renderItems();
        Invoice.recalculate();
        QR.refresh();
        UI.closeModal(UI.els.productPickerModal);
        UI.showStatus(`تمت زيادة كمية ${product.name} في الفاتورة.`);
        return;
      }

      const emptyManual = Invoice.state.items.find(it =>
        !it.productId && !it.partNumber.trim() && !it.description.trim() && Number(it.unitPrice) === 0
      );
      const model = {
        productId: product.id,
        partNumber: product.partNumber,
        description: product.name,
        quantity: 1,
        unitPrice: product.salePrice
      };
      if (emptyManual) {
        Object.assign(emptyManual, model);
        Invoice.renderItems();
        Invoice.recalculate();
      } else {
        Invoice.addItem(model);
      }
      QR.refresh();
      UI.closeModal(UI.els.productPickerModal);
      UI.showStatus(`تمت إضافة ${product.name} من المخزون.`);
    },

    getOriginalCommittedQtyForProduct(productId) {
      if (!Invoice.isEditing() || !Invoice.state.invoiceCommitted) return 0;
      return Invoice.state.originalCommittedQty?.get(productId) || 0;
    },

    renderProductPicker() {
      const list = UI.els.pickerList;
      const query = UI.els.pickerSearch.value;
      const products = Inventory.search(query);
      if (!products.length) {
        list.innerHTML = '<div class="history-empty">ما لقيت منتج مطابق.</div>';
        return;
      }
      const fragment = document.createDocumentFragment();
      products.forEach(product => {
        const status = Inventory.stockStatus(product);
        const reserved = this.getOriginalCommittedQtyForProduct(product.id);
        const canAdd = (product.stock + reserved) > 0;
        const div = document.createElement('article');
        div.className = 'picker-product';
        div.innerHTML = `
          <div>
            <h3>${Utils.escapeHtml(product.name)}</h3>
            <p>${Utils.escapeHtml([product.partNumber, product.brand, product.vehicles].filter(Boolean).join(' — ') || 'بدون تفاصيل إضافية')}</p>
            <div class="picker-meta">
              <span>السعر: <b>${Utils.formatMoney(product.salePrice)}</b></span>
              <span>المتوفر: <b>${Utils.formatQuantity(product.stock)}</b></span>
              <span class="stock-badge ${status.className}">${status.label}</span>
            </div>
          </div>
          <button class="btn btn-primary" type="button" data-picker-add="${product.id}" ${!canAdd ? 'disabled' : ''}>إضافة</button>
        `;
        fragment.appendChild(div);
      });
      list.innerHTML = '';
      list.appendChild(fragment);
    },

    openProducts() {
      this.renderProductsTable();
      UI.openModal(UI.els.productsModal);
      setTimeout(() => UI.els.productSearch.focus(), 50);
    },

    renderProductsTable() {
      const tbody = UI.els.productsBody;
      const empty = UI.els.productsEmpty;
      const query = UI.els.productSearch.value;
      const products = Inventory.search(query);
      empty.hidden = products.length > 0;
      const fragment = document.createDocumentFragment();
      products.forEach(product => {
        const status = Inventory.stockStatus(product);
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="product-name-cell">
            <strong>${Utils.escapeHtml(product.name)}</strong>
            <small>${Utils.escapeHtml([product.brand, product.vehicles, product.shelf ? `رف ${product.shelf}` : ''].filter(Boolean).join(' — '))}</small>
          </td>
          <td>${Utils.escapeHtml(product.partNumber || '—')}</td>
          <td>${Utils.escapeHtml(product.barcode || '—')}</td>
          <td>${Utils.formatNumber(product.costPrice)}</td>
          <td>${Utils.formatNumber(product.salePrice)}</td>
          <td><strong>${Utils.formatQuantity(product.stock)}</strong></td>
          <td><span class="stock-badge ${status.className}">${status.label}</span></td>
          <td>
            <div class="table-actions">
              <button type="button" class="mini-btn add" data-product-add="${product.id}" ${product.stock <= 0 ? 'disabled' : ''}>للفاتورة</button>
              <button type="button" class="mini-btn edit" data-product-edit="${product.id}">تعديل</button>
              <button type="button" class="mini-btn delete" data-product-delete="${product.id}">حذف</button>
            </div>
          </td>
        `;
        fragment.appendChild(tr);
      });
      tbody.innerHTML = '';
      tbody.appendChild(fragment);
    },

    handleProductTableClick(e) {
      const target = e.target.closest('[data-product-add], [data-product-edit], [data-product-delete]');
      if (!target) return;
      const id = target.dataset.productAdd || target.dataset.productEdit || target.dataset.productDelete;
      if (target.dataset.productAdd) {
        this.addProductToInvoice(id);
        UI.closeModal(UI.els.productsModal);
      } else if (target.dataset.productEdit) {
        this.editProduct(id);
      } else if (target.dataset.productDelete) {
        this.deleteProduct(id);
      }
    },

    addProductToInvoice(productId) {
      const product = Inventory.find(productId);
      if (!product) return;
      const reserved = this.getOriginalCommittedQtyForProduct(product.id);
      const maxAllowed = Utils.roundQty(product.stock + reserved);
      if (maxAllowed <= 0) {
        UI.showStatus(`المنتج "${product.name}" منتهي من المخزون.`, true);
        return;
      }
      const existing = Invoice.state.items.find(it => it.productId === product.id);
      if (existing) {
        if (existing.quantity + 1 > maxAllowed) {
          UI.showStatus(`الكمية المطلوبة من "${product.name}" أكبر من المتوفر.`, true);
          return;
        }
        existing.quantity += 1;
        Invoice.renderItems();
        Invoice.recalculate();
        QR.refresh();
        UI.showStatus(`تمت زيادة كمية ${product.name} في الفاتورة.`);
        return;
      }
      const emptyManual = Invoice.state.items.find(it =>
        !it.productId && !it.partNumber.trim() && !it.description.trim() && Number(it.unitPrice) === 0
      );
      const model = {
        productId: product.id,
        partNumber: product.partNumber,
        description: product.name,
        quantity: 1,
        unitPrice: product.salePrice
      };
      if (emptyManual) {
        Object.assign(emptyManual, model);
        Invoice.renderItems();
        Invoice.recalculate();
      } else {
        Invoice.addItem(model);
      }
      QR.refresh();
      UI.showStatus(`تمت إضافة ${product.name} من المخزون.`);
    },

    editProduct(id) {
      const product = Inventory.find(id);
      if (!product) return;
      const f = UI.els;
      f.productId.value = product.id;
      f.productName.value = product.name;
      f.productPartNumber.value = product.partNumber;
      f.productBarcode.value = product.barcode;
      f.productBrand.value = product.brand;
      f.productCostPrice.value = product.costPrice;
      f.productSalePrice.value = product.salePrice;
      f.productStock.value = product.stock;
      f.productMinStock.value = product.minStock;
      f.productVehicles.value = product.vehicles;
      f.productShelf.value = product.shelf;
      f.productNotes.value = product.notes;
      f.productForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
      f.productName.focus();
    },

    deleteProduct(id) {
      const product = Inventory.find(id);
      if (!product) return;

      const usedInCommitted = Storage.readHistory().filter(e =>
        e.inventoryCommitted && (e.items || []).some(it => it.productId === id)
      );

      let confirmMsg = `متأكد من حذف المنتج "${product.name}"؟ الفواتير القديمة ما راح تنحذف.`;
      if (usedInCommitted.length > 0) {
        confirmMsg = `المنتج "${product.name}" مستخدم في ${usedInCommitted.length} فاتورة معتمدة.\n\n`
          + `حذفه لا يمنع تعديل الفواتير، لكن تعديل الكميات لن يُسوَّى مع المخزون (المنتج لم يعد موجودًا).\n\n`
          + `تأكيد الحذف؟`;
      }

      if (!window.confirm(confirmMsg)) return;
      Inventory.products = Inventory.products.filter(p => p.id !== id);
      Inventory.save();
      Invoice.renderItems();
      UI.resetProductForm();
      this.renderDashboard();
      this.renderProductsTable();
      this.renderProductPicker();
      UI.showStatus(`تم حذف المنتج ${product.name}.`);
    },

    saveProduct(e) {
      e.preventDefault();
      const f = UI.els;
      const name = f.productName.value.trim();
      const salePrice = Utils.nonNegative(f.productSalePrice.value, 0);
      const stock = Utils.nonNegative(f.productStock.value, 0);
      if (!name) {
        window.alert('اكتب اسم المنتج.');
        f.productName.focus();
        return;
      }

      const part = f.productPartNumber.value.trim();
      const barcode = f.productBarcode.value.trim();
      const editingId = f.productId.value;
      const duplicate = Inventory.products.find(p =>
        p.id !== editingId && (
          (part && p.partNumber && p.partNumber.toLowerCase() === part.toLowerCase()) ||
          (barcode && p.barcode && p.barcode === barcode)
        )
      );
      if (duplicate && !window.confirm(`يوجد منتج مشابه باسم "${duplicate.name}". هل تبي تحفظ المنتج رغم ذلك؟`)) return;

      const values = Inventory.normalizeProduct({
        id: editingId || Utils.makeId('prd'),
        name,
        partNumber: part,
        barcode,
        brand: f.productBrand.value,
        vehicles: f.productVehicles.value,
        costPrice: f.productCostPrice.value,
        salePrice,
        stock,
        minStock: f.productMinStock.value,
        shelf: f.productShelf.value,
        notes: f.productNotes.value
      });

      const existingIndex = Inventory.products.findIndex(p => p.id === editingId);
      if (existingIndex >= 0) {
        const existing = Inventory.products[existingIndex];
        values.createdAt = existing.createdAt;
        values.updatedAt = new Date().toISOString();
        Inventory.products[existingIndex] = values;
        if (values.stock !== existing.stock) {
          const diff = values.stock - existing.stock;
          Inventory.recordMovement({
            product: values,
            type: diff > 0 ? 'restock' : 'adjustment',
            quantity: diff,
            beforeStock: existing.stock,
            afterStock: values.stock,
            note: 'تعديل يدوي من إدارة المنتجات'
          }, false);
        }
        UI.showStatus(`تم تحديث المنتج ${values.name}.`);
      } else {
        Inventory.products.unshift(values);
        if (values.stock > 0) {
          Inventory.recordMovement({
            product: values,
            type: 'initial',
            quantity: values.stock,
            beforeStock: 0,
            afterStock: values.stock,
            note: 'رصيد افتتاحي'
          }, false);
        }
        UI.showStatus(`تمت إضافة المنتج ${values.name}.`);
      }

      Inventory.save();
      UI.resetProductForm();
      Invoice.renderItems();
      this.renderDashboard();
      this.renderProductsTable();
      this.renderProductPicker();
    },

    renderDashboard() {
      const stats = Inventory.getStats();
      const f = UI.els;
      f.statProducts.textContent = Utils.formatQuantity(Inventory.products.length);
      f.statUnits.textContent = Utils.formatQuantity(stats.units);
      f.statLowStock.textContent = Utils.formatQuantity(stats.low);
      f.statCostValue.textContent = Utils.formatMoney(stats.cost);
      f.statSaleValue.textContent = Utils.formatMoney(stats.sale);

      const lowProducts = Inventory.getLowProducts();
      const preview = f.lowStockPreview;
      if (!lowProducts.length) {
        preview.innerHTML = Inventory.products.length
          ? '<div class="stock-ok">المخزون سليم، ما فيه منتجات منخفضة حاليًا.</div>'
          : '<div class="stock-empty">ابدأ بإضافة منتجاتك من زر إدارة المنتجات.</div>';
        return;
      }
      preview.innerHTML = `
        <div class="low-stock-title">تنبيه مخزون منخفض</div>
        <div class="low-stock-chips">
          ${lowProducts.map(p => `<button type="button" data-dashboard-product="${p.id}">${Utils.escapeHtml(p.name)} <b>${Utils.formatQuantity(p.stock)}</b></button>`).join('')}
        </div>`;
      preview.querySelectorAll('[data-dashboard-product]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.openProducts();
          this.editProduct(btn.dataset.dashboardProduct);
        });
      });
    },

    openMovements() {
      this.renderMovements();
      UI.openModal(UI.els.movementsModal);
    },

    renderMovements() {
      const list = UI.els.movementsList;
      if (!Inventory.movements.length) {
        list.innerHTML = '<div class="history-empty">ما فيه حركات مخزون حتى الآن.</div>';
        return;
      }
      const fragment = document.createDocumentFragment();
      Inventory.movements.slice(0, 400).forEach(mov => {
        const type = this.movementType(mov.type);
        const qty = Number(mov.quantity) || 0;
        const div = document.createElement('article');
        div.className = 'movement-entry';
        div.innerHTML = `
          <div class="movement-icon ${type.className}">${type.icon}</div>
          <div class="movement-main">
            <div class="movement-top">
              <h3>${Utils.escapeHtml(mov.productName || 'منتج')}</h3>
              <time>${Utils.escapeHtml(Utils.formatDateTime(mov.createdAt))}</time>
            </div>
            <p>${Utils.escapeHtml(type.label)} ${mov.invoiceNumber ? `— فاتورة ${Utils.escapeHtml(mov.invoiceNumber)}` : ''}</p>
            ${mov.note ? `<div class="movement-note">${Utils.escapeHtml(mov.note)}</div>` : ''}
            <div class="movement-details">
              <span>التغيير: <b class="${qty >= 0 ? 'positive' : 'negative'}">${qty >= 0 ? '+' : ''}${Utils.formatQuantity(qty)}</b></span>
              <span>قبل: ${Utils.formatQuantity(mov.beforeStock)}</span>
              <span>بعد: ${Utils.formatQuantity(mov.afterStock)}</span>
            </div>
          </div>
        `;
        fragment.appendChild(div);
      });
      list.innerHTML = '';
      list.appendChild(fragment);
    },

    movementType(type) {
      const map = {
        sale: { label: 'بيع وخصم من المخزون', icon: '−', className: 'sale' },
        restock: { label: 'إضافة كمية', icon: '+', className: 'restock' },
        initial: { label: 'رصيد افتتاحي', icon: '+', className: 'initial' },
        adjustment: { label: 'تسوية / تعديل مخزون', icon: '±', className: 'adjustment' }
      };
      return map[type] || map.adjustment;
    },

    openHistory() {
      UI.els.historySearch.value = '';
      this.renderHistory();
      UI.openModal(UI.els.historyModal);
    },

    renderHistory() {
      const allHistory = Storage.readHistory();
      const list = UI.els.historyList;
      const query = Utils.normalizeSearch(UI.els.historySearch.value);

      const filtered = query
        ? allHistory.filter(entry =>
            Utils.normalizeSearch([
              entry.number,
              entry.customerName,
              entry.date,
              entry.title,
              entry.totals?.total
            ].join(' ')).includes(query)
          )
        : allHistory;

      if (!filtered.length) {
        list.innerHTML = allHistory.length
          ? '<div class="history-empty">لا توجد فواتير مطابقة للبحث.</div>'
          : '<div class="history-empty">ما فيه فواتير محفوظة على هذا الجهاز حتى الآن.</div>';
        return;
      }

      const fragment = document.createDocumentFragment();
      filtered.forEach(entry => {
        const revCount = Array.isArray(entry.revisionHistory) ? entry.revisionHistory.length : 0;
        const isEdited = revCount > 0;
        const isCurrentlyEditing = Invoice.state.editingInvoiceId === entry.invoiceId;

        const div = document.createElement('article');
        div.className = `history-entry ${isCurrentlyEditing ? 'active-editing' : ''}`;
        div.innerHTML = `
          <div class="history-entry-top">
            <div class="history-entry-title-wrap">
              <h3 dir="ltr">${Utils.escapeHtml(entry.number || 'فاتورة')}</h3>
              <span class="history-status ${entry.inventoryCommitted ? 'committed' : 'draft'}">
                ${entry.inventoryCommitted ? 'معتمدة مخزنيًا' : 'غير معتمدة مخزنيًا'}
              </span>
              ${isEdited ? `<span class="history-status edited">معدّلة (${revCount})</span>` : ''}
            </div>
            <time>تاريخ البيع: <b dir="ltr">${Utils.escapeHtml(Utils.formatDate(entry.date))}</b></time>
          </div>
          <div class="history-entry-details">
            ${entry.customerName ? `<span>العميل: <b>${Utils.escapeHtml(entry.customerName)}</b></span>` : '<span>العميل: غير محدد</span>'}
            <span>الإجمالي: <b>${Utils.formatMoney(entry.totals?.total || 0)}</b></span>
            <span>${Array.isArray(entry.items) ? entry.items.length : 0} بند</span>
            <span>تاريخ الإنشاء: ${Utils.escapeHtml(Utils.formatDateTime(entry.createdAt))}</span>
            ${isEdited ? `<span>آخر تعديل: <b>${Utils.escapeHtml(Utils.formatDateTime(entry.updatedAt))}</b></span>` : ''}
          </div>
          <div class="history-entry-actions">
            <button class="history-load" type="button" data-edit-invoice="${Utils.escapeHtml(entry.invoiceId)}">تعديل الفاتورة</button>
            <button class="history-print" type="button" data-print-invoice="${Utils.escapeHtml(entry.invoiceId)}">طباعة</button>
            <button class="history-pdf" type="button" data-pdf-invoice="${Utils.escapeHtml(entry.invoiceId)}">إنشاء PDF</button>
            ${isEdited ? `<button class="history-revisions" type="button" data-revisions-invoice="${Utils.escapeHtml(entry.invoiceId)}">سجل التعديلات (${revCount})</button>` : ''}
            <button class="history-delete" type="button" data-delete-invoice="${Utils.escapeHtml(entry.invoiceId)}">حذف</button>
          </div>
        `;
        fragment.appendChild(div);
      });
      list.innerHTML = '';
      list.appendChild(fragment);
    },

    async handleHistoryListClick(e) {
      const btn = e.target.closest('button[data-edit-invoice], button[data-print-invoice], button[data-pdf-invoice], button[data-revisions-invoice], button[data-delete-invoice]');
      if (!btn) return;

      if (btn.dataset.editInvoice) {
        Invoice.loadForEdit(btn.dataset.editInvoice);
        return;
      }

      if (btn.dataset.printInvoice) {
        const entry = Storage.readHistory().find(item => item.invoiceId === btn.dataset.printInvoice);
        if (!entry) return;
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'جاري التجهيز...';
        try {
          await Print.renderPrint(entry);
          UI.closeModal(UI.els.historyModal);
          window.print();
        } catch (err) {
          console.error(err);
          UI.showStatus('تعذر تجهيز الفاتورة للطباعة.', true);
        } finally {
          btn.disabled = false;
          btn.textContent = originalText;
        }
        return;
      }

      if (btn.dataset.pdfInvoice) {
        const entry = Storage.readHistory().find(item => item.invoiceId === btn.dataset.pdfInvoice);
        if (!entry) return;
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'جاري الإنشاء...';
        try {
          const blob = await Print.createPdfBlob(entry);
          Utils.downloadBlob(blob, `${Utils.safeFileName(entry.number)}.pdf`);
          UI.showStatus(`تم إنشاء PDF للفاتورة ${entry.number} دون خصم المخزون.`);
        } catch (err) {
          console.error(err);
          UI.showStatus('تعذر إنشاء ملف PDF.', true);
        } finally {
          btn.disabled = false;
          btn.textContent = originalText;
        }
        return;
      }

      if (btn.dataset.revisionsInvoice) {
        this.openRevisions(btn.dataset.revisionsInvoice);
        return;
      }

      if (btn.dataset.deleteInvoice) {
        const id = btn.dataset.deleteInvoice;
        if (!window.confirm('متأكد من حذف الفاتورة من المحفوظات؟ حذفها لا يعيد الكميات للمخزون.')) return;
        const history = Storage.readHistory().filter(item => item.invoiceId !== id);
        Storage.write(STORAGE_KEYS.history, history);
        if (Invoice.state.editingInvoiceId === id) {
          Invoice.exitEditMode(true);
        }
        this.renderHistory();
      }
    },

    openRevisions(invoiceId) {
      const entry = Storage.readHistory().find(item => item.invoiceId === invoiceId);
      if (!entry) return;
      UI.els.revisionsSubtitle.textContent = `الفاتورة رقم ${entry.number} — تاريخ الإنشاء: ${Utils.formatDateTime(entry.createdAt)}`;
      const list = UI.els.revisionsList;
      const revisions = Array.isArray(entry.revisionHistory) ? entry.revisionHistory : [];
      if (!revisions.length) {
        list.innerHTML = '<div class="history-empty">لا توجد تعديلات مسجلة على هذه الفاتورة.</div>';
      } else {
        const fragment = document.createDocumentFragment();
        revisions.forEach((rev, idx) => {
          const card = document.createElement('article');
          card.className = 'revision-card';
          const changesHtml = (Array.isArray(rev.changes) ? rev.changes : [])
            .map(ch => `<li>${Utils.escapeHtml(ch)}</li>`)
            .join('');
          card.innerHTML = `
            <div class="revision-card-top">
              <strong>تعديل #${revisions.length - idx} — فاتورة ${Utils.escapeHtml(rev.invoiceNumber || entry.number)}</strong>
              <time>${Utils.escapeHtml(Utils.formatDateTime(rev.editedAt))}</time>
            </div>
            <div class="revision-meta">
              <span>تاريخ البيع: <b dir="ltr">${Utils.escapeHtml(Utils.formatDate(rev.saleDate))}</b></span>
              <span>الإجمالي قبل: <b>${Utils.formatMoney(rev.totalBefore)}</b></span>
              <span>الإجمالي بعد: <b>${Utils.formatMoney(rev.totalAfter)}</b></span>
            </div>
            <ul class="revision-changes">${changesHtml}</ul>
          `;
          fragment.appendChild(card);
        });
        list.innerHTML = '';
        list.appendChild(fragment);
      }
      UI.openModal(UI.els.revisionsModal);
    },

    async saveEditedInvoice() {
      if (!Invoice.isEditing()) return;
      const data = Invoice.getInvoiceData();
      const result = Invoice.persistInvoice(data, { commitIfDraft: false });
      if (!result.ok) return;

      await QR.refresh(result.record);
      this.renderDashboard();
      this.renderProductsTable();

      const msg = result.record.inventoryCommitted
        ? (result.movementsApplied > 0
            ? `تم حفظ التعديلات على الفاتورة ${result.record.number} وتسوية فرق المخزون (${result.movementsApplied} حركة).`
            : `تم حفظ التعديلات على الفاتورة ${result.record.number} دون تغيير في أرصدة المخزون.`)
        : `تم حفظ التعديلات على الفاتورة ${result.record.number} (لا تزال غير معتمدة مخزنيًا).`;

      UI.showStatus(msg);
    },

    cancelInvoiceEdit() {
      if (!Invoice.isEditing()) return;
      if (!window.confirm('إلغاء التعديل والعودة إلى فاتورة جديدة؟ لن يتم حفظ التغييرات غير المحفوظة.')) return;
      Invoice.exitEditMode(true);
      UI.showStatus('تم إلغاء وضع التعديل والعودة إلى فاتورة جديدة.');
    },

    async savePdf() {
      const data = Invoice.getInvoiceData();
      const result = Invoice.persistInvoice(data, { commitIfDraft: true });
      if (!result.ok) return;

      await QR.refresh(result.record);
      const blob = await Print.createPdfBlob(result.record);
      Utils.downloadBlob(blob, `${Utils.safeFileName(result.record.number)}.pdf`);

      this.renderDashboard();
      this.renderProductsTable();

      if (result.wasEdited) {
        UI.showStatus(`تم حفظ التعديلات وتنزيل PDF للفاتورة ${result.record.number}.`);
      } else if (result.newlyCommitted) {
        UI.showStatus('تم حفظ PDF واعتماد الفاتورة وخصم الكميات من المخزون.');
      } else {
        UI.showStatus('تم حفظ PDF. الفاتورة محفوظة ومعتمدة دون خصم إضافي للمخزون.');
      }
    },

    async sharePdf() {
      const likelyDesktop = !window.matchMedia('(pointer: coarse)').matches;
      const whatsappTab = likelyDesktop ? window.open('about:blank', '_blank') : null;

      const data = Invoice.getInvoiceData();
      const result = Invoice.persistInvoice(data, { commitIfDraft: true });
      if (!result.ok) {
        if (whatsappTab && !whatsappTab.closed) whatsappTab.close();
        return;
      }

      await QR.refresh(result.record);
      const blob = await Print.createPdfBlob(result.record);
      const file = new File([blob], `${Utils.safeFileName(result.record.number)}.pdf`, { type: 'application/pdf' });
      const message = WhatsApp.buildMessage(result.record);
      const canShareFile = Boolean(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));

      this.renderDashboard();
      this.renderProductsTable();

      if (canShareFile) {
        if (whatsappTab && !whatsappTab.closed) whatsappTab.close();
        try {
          await navigator.share({
            title: `${result.record.title} ${result.record.number}`,
            text: message,
            files: [file]
          });
          UI.showStatus(result.newlyCommitted
            ? 'تم اعتماد البيع وفتح مشاركة الفاتورة. اختر واتساب ثم جهة الاتصال.'
            : 'تم فتح مشاركة الفاتورة بدون خصم إضافي للمخزون.');
          return;
        } catch (error) {
          if (error?.name === 'AbortError') {
            UI.showStatus('تم إلغاء المشاركة. الفاتورة بقيت محفوظة ومعتمدة.');
            return;
          }
          console.warn('تعذرت مشاركة الملف مباشرة، سيتم فتح واتساب ويب.', error);
        }
      }

      Utils.downloadBlob(blob, file.name);
      const whatsappUrl = WhatsApp.buildUrl(result.record.whatsappNumber, message);
      if (whatsappTab && !whatsappTab.closed) {
        whatsappTab.location.href = whatsappUrl;
      } else {
        window.open(whatsappUrl, '_blank', 'noopener');
      }
      UI.showStatus(result.newlyCommitted
        ? 'تم اعتماد البيع وتنزيل PDF وفتح واتساب. أرفق ملف الفاتورة الذي تم تنزيله.'
        : 'تم تنزيل PDF وفتح واتساب بدون خصم إضافي للمخزون. أرفق الملف في المحادثة.');
    },

    async printInvoice() {
      const data = Invoice.getInvoiceData();
      const result = Invoice.persistInvoice(data, { commitIfDraft: true });
      if (!result.ok) return;

      await QR.refresh(result.record);
      await Print.renderPrint(result.record);

      this.renderDashboard();
      this.renderProductsTable();

      UI.showStatus(result.newlyCommitted
        ? 'تم اعتماد البيع وخصم المخزون وتجهيز الطباعة.'
        : 'تم تحديث الفاتورة وتجهيز الطباعة بدون خصم إضافي للمخزون.');
      window.print();
    },

    newInvoice() {
      const promptText = Invoice.isEditing()
        ? 'أنت حاليًا في وضع تعديل فاتورة محفوظة.\n\nأي تغييرات لم تحفظها منذ آخر حفظ ستُفقد.\n\nهل تريد الخروج وفتح فاتورة جديدة؟'
        : 'فتح فاتورة جديدة؟ سيتم مسح البنود الحالية فقط.';
      if (!window.confirm(promptText)) return;
      Invoice.resetToFreshInvoice();
      UI.showStatus('تم فتح فاتورة جديدة مع الاحتفاظ ببيانات المنشأة والمخزون.');
      window.scrollTo({ top: 0, behavior: 'smooth' });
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
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
      Utils.downloadBlob(blob, `نسخة-احتياطية-قطع-الغيار-${Utils.todayIso()}.json`);
      UI.showStatus('تم تنزيل نسخة احتياطية تشمل المنتجات والمخزون والفواتير وسجل التعديلات.');
    },

    async importBackup(e) {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const backup = JSON.parse(text);
        if (!backup || backup.schema !== 'yousef-auto-parts-backup-v1' || !Array.isArray(backup.products)) {
          throw new Error('ملف غير صالح');
        }
        if (!window.confirm('استرجاع النسخة سيستبدل المنتجات والمخزون والفواتير الحالية. متأكد؟')) return;
        const normalizedHistory = Array.isArray(backup.history)
          ? backup.history.map((item, idx) => Storage.normalizeHistoryEntry(item, idx))
          : [];
        Storage.write(STORAGE_KEYS.settings, backup.settings || {});
        Storage.write(STORAGE_KEYS.products, backup.products || []);
        Storage.write(STORAGE_KEYS.movements, backup.movements || []);
        Storage.write(STORAGE_KEYS.history, normalizedHistory);
        window.alert('تم استرجاع النسخة بنجاح. سيتم تحديث الصفحة الآن.');
        window.location.reload();
      } catch (error) {
        console.error(error);
        UI.showStatus('تعذر استرجاع الملف. تأكد أنه نسخة احتياطية صادرة من نفس الموقع.', true);
      }
    },

    exportProductsCsv() {
      if (!Inventory.products.length) {
        window.alert('ما فيه منتجات لتصديرها.');
        return;
      }
      const rows = [
        ['اسم المنتج', 'رقم القطعة', 'الباركود', 'الشركة', 'السيارات المتوافقة', 'سعر الشراء', 'سعر البيع', 'الكمية', 'حد التنبيه', 'الرف', 'ملاحظات'],
        ...Inventory.products.map(p => [
          p.name, p.partNumber, p.barcode, p.brand, p.vehicles,
          p.costPrice, p.salePrice, p.stock, p.minStock, p.shelf, p.notes
        ])
      ];
      const csv = '\uFEFF' + rows.map(row => row.map(cell => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
      Utils.downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `منتجات-المخزون-${Utils.todayIso()}.csv`);
    },

    async runAction(button, action) {
      const btns = [
        UI.els.savePdfBtn, UI.els.sharePdfBtn, UI.els.printBtn,
        UI.els.newInvoiceBtn, UI.els.saveEditsBtn, UI.els.saveEditBannerBtn
      ].filter(Boolean);
      btns.forEach(b => { b.disabled = true; });
      const originalText = button.textContent;
      button.textContent = 'جاري التجهيز...';
      UI.showStatus('');
      try {
        await action();
      } catch (error) {
        if (error?.name !== 'AbortError') {
          console.error(error);
          UI.showStatus('صار خطأ أثناء تجهيز الفاتورة. جرّب مرة ثانية.', true);
        }
      } finally {
        button.textContent = originalText;
        btns.forEach(b => { b.disabled = false; });
      }
    },

    applyLatinInputs() {
      const selector = 'input[type="number"], input[type="date"], input[type="time"], input[inputmode="numeric"], input[inputmode="decimal"], input[inputmode="tel"], .latin-digits';
      document.querySelectorAll(selector).forEach(el => {
        el.lang = el.type === 'date' || el.type === 'time' ? 'en-GB' : 'en-US';
        el.dir = 'ltr';
        el.classList.add('latin-digits');
        el.addEventListener('input', () => {
          const converted = Utils.toLatinDigits(el.value);
          if (converted !== el.value) el.value = converted;
        });
      });
    }
  };

  // ============================================================
  //  بدء التطبيق
  // ============================================================
  document.addEventListener('DOMContentLoaded', () => App.init());

})();