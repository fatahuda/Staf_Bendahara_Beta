const DEFAULT_WA_TEMPLATES = {
  out: {
    header: "Rekap Pengeluaran {account} :",
    item: "{no}. {tanggal} {keterangan} {nominal}",
    subtotal: "Subtotal {bulan_heading}: {subtotal}",
    grandTotal: "GRAND TOTAL PENGELUARAN {account}: {grand_total}",
    empty: "Rekap Pengeluaran {account} :\n\nBelum ada data pengeluaran pada pilihan ini.",
    footer: ""
  },
  in: {
    header: "Rekap Uang Masuk {account} :",
    item: "{no}. {tanggal} {keterangan} {nominal}",
    subtotal: "Subtotal uang masuk {bulan_heading}: {subtotal}",
    grandTotal: "GRAND TOTAL UANG MASUK {account}: {grand_total}",
    empty: "Rekap Uang Masuk {account} :\n\nBelum ada data uang masuk pada pilihan ini.",
    footer: ""
  }
};

let waTemplates = cloneDefaultTemplates();
let waTemplatesUpdatedAt = "";
let waReportType = "out";
let desktopWaPreviewType = "out";
let isWaTemplateEditorOpen = false;

function cloneDefaultTemplates() {
  return {
    out: { ...DEFAULT_WA_TEMPLATES.out },
    in: { ...DEFAULT_WA_TEMPLATES.in }
  };
}

function normalizeWaTemplatesPayload(raw) {
  const defaults = cloneDefaultTemplates();
  if (!raw || typeof raw !== "object") return defaults;
  return {
    out: { ...defaults.out, ...(raw.out || {}) },
    in: { ...defaults.in, ...(raw.in || {}) }
  };
}

function getWaTemplateStorageKey(account) {
  return "kas_app_wa_templates_v1_" + getAccountSlug(account);
}

function getWaTemplateMetaStorageKey(account) {
  return "kas_app_wa_templates_meta_v1_" + getAccountSlug(account);
}

function loadWaTemplatesMeta() {
  if (!currentAccount) return "";
  return String(localStorage.getItem(getWaTemplateMetaStorageKey(currentAccount)) || "");
}

function loadWaTemplates() {
  const defaults = cloneDefaultTemplates();
  waTemplatesUpdatedAt = loadWaTemplatesMeta();
  if (!currentAccount) return defaults;
  try {
    const raw = JSON.parse(localStorage.getItem(getWaTemplateStorageKey(currentAccount)) || "null");
    return normalizeWaTemplatesPayload(raw);
  } catch {
    return defaults;
  }
}

function saveWaTemplatesLocalOnly(nextTemplates, updatedAt = "") {
  waTemplates = normalizeWaTemplatesPayload(nextTemplates);
  waTemplatesUpdatedAt = String(updatedAt || new Date().toISOString());
  if (currentAccount) {
    localStorage.setItem(getWaTemplateStorageKey(currentAccount), JSON.stringify(waTemplates));
    localStorage.setItem(getWaTemplateMetaStorageKey(currentAccount), waTemplatesUpdatedAt);
  }
}

async function saveWaTemplates(nextTemplates, syncToCloud = true) {
  const updatedAt = new Date().toISOString();
  saveWaTemplatesLocalOnly(nextTemplates, updatedAt);

  if (!syncToCloud || !currentAccount || !getSheetUrl() || currentAccount.mode !== "sheet") {
    return true;
  }

  enqueueSyncOperation({
    action: "save_wa_templates",
    user_id: currentAccount.id,
    wa_templates: waTemplates,
    updated_at: updatedAt
  });

  if (navigator.onLine) {
    return await flushSyncQueue(false);
  }
  return false;
}

function reconcileWaTemplatesFromRemote(remoteTemplates, remoteUpdatedAt) {
  if (!remoteTemplates || typeof remoteTemplates !== "object") return false;

  const hasPendingTemplateSave = syncQueue.some((q) => q.action === "save_wa_templates");
  if (hasPendingTemplateSave) return false;

  const remoteTs = String(remoteUpdatedAt || "");
  const localTs = String(waTemplatesUpdatedAt || loadWaTemplatesMeta() || "");

  if (!localTs || (remoteTs && remoteTs > localTs)) {
    saveWaTemplatesLocalOnly(remoteTemplates, remoteTs || new Date().toISOString());
    return true;
  }
  return false;
}

const MONTHS_ID_LOWER = [
  "januari", "februari", "maret", "april", "mei", "juni",
  "juli", "agustus", "september", "oktober", "november", "desember"
];

function formatFullIndonesianDate(dateStr) {
  const match = String(dateStr || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(dateStr || "").trim();
  const year = match[1];
  const monthIdx = Number(match[2]) - 1;
  const dayNum = Number(match[3]);
  const monthName = MONTHS_ID_LOWER[monthIdx] || match[2];
  return `${dayNum} ${monthName} ${year}`;
}

function formatDateSpanLabel(firstDate, lastDate) {
  const d1 = String(firstDate || "").trim();
  const d2 = String(lastDate || "").trim();
  if (!d1 && !d2) return "";
  if (d1 && (!d2 || d1 === d2)) {
    return `tanggal ${formatFullIndonesianDate(d1)}`;
  }
  if (!d1 && d2) {
    return `sampai ${formatFullIndonesianDate(d2)}`;
  }

  const m1 = d1.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m2 = d2.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m1 && m2 && m1[1] === m2[1] && m1[2] === m2[2]) {
    const monthName = MONTHS_ID_LOWER[Number(m1[2]) - 1] || m1[2];
    return `tanggal ${Number(m1[3])}-${Number(m2[3])} ${monthName} ${m1[1]}`;
  }
  return `${formatFullIndonesianDate(d1)} - ${formatFullIndonesianDate(d2)}`;
}

function getSortedValidDates(txList = []) {
  return (txList || [])
    .map((t) => String(t.tx_date || "").slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
}

function filterTransactionsByDateRange(txList, startDate, endDate) {
  const d1 = String(startDate || "").trim();
  const d2 = String(endDate || "").trim();
  if (!d1 && !d2) return [...txList];

  const [minDate, maxDate] = d1 && d2 && d1 > d2 ? [d2, d1] : [d1, d2];
  return (txList || []).filter((t) => {
    const txDate = String(t.tx_date || "").slice(0, 10);
    if (!txDate) return false;
    if (minDate && txDate < minDate) return false;
    if (maxDate && txDate > maxDate) return false;
    return true;
  });
}

function buildRangeLabel(periodMeta = null, txList = []) {
  const validDates = getSortedValidDates(txList);

  if (!periodMeta || !periodMeta.hasRange) {
    if (!validDates.length) {
      return "semua transaksi";
    }
    const span = formatDateSpanLabel(validDates[0], validDates[validDates.length - 1]);
    return span ? `semua transaksi (${span})` : "semua transaksi";
  }

  const startD = String(periodMeta.startDate || "").trim();
  const endD = String(periodMeta.endDate || "").trim();
  const [d1, d2] = startD && endD && startD > endD ? [endD, startD] : [startD, endD];

  if (d1 && d2 && d1 === d2) {
    return `tanggal ${formatFullIndonesianDate(d1)}`;
  }
  if (d1 && d2) {
    const m1 = d1.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const m2 = d2.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m1 && m2 && m1[1] === m2[1] && m1[2] === m2[2]) {
      const monthName = MONTHS_ID_LOWER[Number(m1[2]) - 1] || m1[2];
      return `${Number(m1[3])}-${Number(m2[3])} ${monthName} ${m1[1]}`;
    }
    return `${formatFullIndonesianDate(d1)} - ${formatFullIndonesianDate(d2)}`;
  }
  if (d1) return `mulai ${formatFullIndonesianDate(d1)}`;
  if (d2) return `sampai ${formatFullIndonesianDate(d2)}`;
  return "";
}

function appendRangeToText(baseText, rangeLabel) {
  const cleanBase = String(baseText || "").trim();
  const cleanRange = String(rangeLabel || "").trim();
  if (!cleanRange) return cleanBase;

  const endsWithColon = cleanBase.endsWith(":");
  const core = endsWithColon ? cleanBase.slice(0, -1).trimEnd() : cleanBase;
  const suffix = endsWithColon ? ":" : "";
  return `${core} ${cleanRange}${suffix}`;
}

function formatGrandTotalWithRangeAtEnd(tplGrandTotal, vars, rangeLabel, formattedGrandTotal) {
  const rawTpl = String(tplGrandTotal || "").trim();
  const cleanRange = String(rangeLabel || "").trim();
  const hasManualRangeVar = /\{(rentang_waktu|periode)\}/i.test(rawTpl);

  if (hasManualRangeVar) {
    return applyTemplateVars(rawTpl, vars).trim();
  }

  if (/\{grand_total\}/i.test(rawTpl)) {
    const idx = rawTpl.search(/\{grand_total\}/i);
    const beforeToken = rawTpl.slice(0, idx).trimEnd();
    const afterToken = rawTpl.slice(idx + "{grand_total}".length).trim();

    const renderedBefore = applyTemplateVars(beforeToken, vars).trim();
    const renderedAfter = applyTemplateVars(afterToken, vars).trim();

    if (!cleanRange) {
      return `${renderedBefore} ${formattedGrandTotal}${renderedAfter ? " " + renderedAfter : ""}`.trim();
    }

    const hasColon = renderedBefore.endsWith(":");
    const labelCore = hasColon ? renderedBefore.slice(0, -1).trimEnd() : renderedBefore;
    return `${labelCore} ${cleanRange}: ${formattedGrandTotal}${renderedAfter ? " " + renderedAfter : ""}`.trim();
  }

  const renderedBase = applyTemplateVars(rawTpl, vars).trim();
  if (!cleanRange) {
    return `${renderedBase}: ${formattedGrandTotal}`.trim();
  }
  const hasColon = renderedBase.endsWith(":");
  const baseCore = hasColon ? renderedBase.slice(0, -1).trimEnd() : renderedBase;
  return `${baseCore} ${cleanRange}: ${formattedGrandTotal}`.trim();
}

function applyTemplateVars(templateStr, vars) {
  return String(templateStr || "").replace(/\{([a-z0-9_]+)\}/gi, (_, key) => {
    const cleanKey = String(key || "").toLowerCase();
    return Object.prototype.hasOwnProperty.call(vars, cleanKey) ? String(vars[cleanKey] ?? "") : `{${key}}`;
  });
}

function formatWaCashReport(
  accountTitle,
  reportType,
  txList,
  customTemplateOverride = null,
  periodMeta = null
) {
  const normalizedType = reportType === "in" ? "in" : "out";
  const baseDefaults = DEFAULT_WA_TEMPLATES[normalizedType];
  const tpl = {
    ...baseDefaults,
    ...(waTemplates[normalizedType] || {}),
    ...(customTemplateOverride || {})
  };

  const jenisLabel = normalizedType === "in" ? "Uang Masuk" : "Pengeluaran";
  const rangeLabel = buildRangeLabel(periodMeta, txList);
  const baseVars = {
    account: accountTitle,
    akun: accountTitle,
    jenis: jenisLabel,
    rentang_waktu: rangeLabel,
    periode: rangeLabel,
    jumlah: txList.length
  };

  const hasManualRangeVar = /\{(rentang_waktu|periode)\}/i.test(tpl.header);
  const rawHeader = applyTemplateVars(tpl.header, baseVars);
  const headerText = hasManualRangeVar ? rawHeader : appendRangeToText(rawHeader, rangeLabel);

  if (!txList.length) {
    const hasManualEmptyVar = /\{(rentang_waktu|periode)\}/i.test(tpl.empty);
    const rawEmpty = applyTemplateVars(tpl.empty, baseVars);
    const emptyBody = hasManualEmptyVar ? rawEmpty : appendRangeToText(rawEmpty, rangeLabel);
    const footerText = String(tpl.footer || "").trim()
      ? applyTemplateVars(tpl.footer, baseVars).trim()
      : "";
    return footerText ? `${emptyBody}\n\n${footerText}` : emptyBody;
  }

  const separator = "----------------------------------------------------";
  const groups = [];
  const groupMap = new Map();
  let grandTotal = 0;

  txList.forEach((tx) => {
    const key = getMonthGroupKey(tx.tx_date);
    if (!groupMap.has(key)) {
      const group = {
        key,
        heading: formatMonthHeading(tx.tx_date),
        items: [],
        subtotal: 0
      };
      groupMap.set(key, group);
      groups.push(group);
    }
    const amt = Math.abs(Number(tx.amount) || 0);
    groupMap.get(key).items.push(tx);
    groupMap.get(key).subtotal += amt;
    grandTotal += amt;
  });

  let runningNumber = 0;
  const groupBlocks = groups.map((group) => {
    const lines = group.items.map((t) => {
      runningNumber += 1;
      const tglShort = formatShortDate(t.tx_date);
      const desc = String(t.description || "").trim();
      const cat = String(t.category || "").trim() || "-";
      const nom = formatRupiah(Math.abs(Number(t.amount) || 0));
      return applyTemplateVars(tpl.item, {
        ...baseVars,
        no: runningNumber,
        tanggal: tglShort,
        keterangan: desc,
        kategori: cat,
        nominal: nom,
        bulan_heading: group.heading
      }).trim();
    });

    const subtotalLine = applyTemplateVars(tpl.subtotal, {
      ...baseVars,
      bulan_heading: group.heading,
      subtotal: formatRupiah(group.subtotal),
      grand_total: formatRupiah(grandTotal)
    }).trim();

    return `${group.heading}\n\n${lines.join("\n")}\n\n${subtotalLine}`;
  });

  const formattedGrandTotal = formatRupiah(grandTotal);
  const grandTotalLine = formatGrandTotalWithRangeAtEnd(
    tpl.grandTotal,
    {
      ...baseVars,
      total: formattedGrandTotal,
      grand_total: formattedGrandTotal
    },
    rangeLabel,
    formattedGrandTotal
  );

  const footerText = String(tpl.footer || "").trim()
    ? applyTemplateVars(tpl.footer, {
        ...baseVars,
        total: formattedGrandTotal,
        grand_total: formattedGrandTotal
      }).trim()
    : "";

  const fullMessage = `${headerText}\n\n${groupBlocks.join(`\n\n${separator}\n`)}\n\n${separator}\n${grandTotalLine}`;
  return footerText ? `${fullMessage}\n\n${footerText}` : fullMessage;
}

function getSortedTransactionsByType(reportType) {
  const targetType = reportType === "in" ? "in" : "out";
  return [...transactions]
    .filter((t) => t.type === targetType)
    .sort((a, b) => {
      const dA = String(a.tx_date || "");
      const dB = String(b.tx_date || "");
      if (dA !== dB) return dA.localeCompare(dB);
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });
}

function setDesktopWaPreviewType(type) {
  desktopWaPreviewType = type === "in" ? "in" : "out";
  document.getElementById("desktopWaTabOut")?.classList.toggle("active", desktopWaPreviewType === "out");
  document.getElementById("desktopWaTabIn")?.classList.toggle("active", desktopWaPreviewType === "in");
  renderDesktopWaPreview();
}

function renderDesktopWaPreview() {
  const desktopBox = document.getElementById("desktopWaPreview");
  if (!desktopBox) return;
  const accountTitle = currentAccount?.accountName || "Buku Kas";
  const sortedList = getSortedTransactionsByType(desktopWaPreviewType);
  desktopBox.textContent = formatWaCashReport(
    accountTitle,
    desktopWaPreviewType,
    sortedList,
    null,
    { hasRange: false }
  );
}

function copyDesktopWaPreview() {
  const text = document.getElementById("desktopWaPreview")?.textContent || "";
  if (!text || !navigator.clipboard?.writeText) return;
  navigator.clipboard
    .writeText(text)
    .then(() => showToast("Teks rekap WA berhasil disalin."))
    .catch(() => showToast("Gagal menyalin teks."));
}

function populateTemplateEditorInputs(type) {
  const normalizedType = type === "in" ? "in" : "out";
  const defaults = DEFAULT_WA_TEMPLATES[normalizedType];
  const current = { ...defaults, ...(waTemplates[normalizedType] || {}) };

  const headerEl = document.getElementById("waTplHeader");
  const totalEl = document.getElementById("waTplTotalLabel");
  const footerEl = document.getElementById("waTplFooter");

  if (headerEl) headerEl.value = current.header;
  if (totalEl) totalEl.value = current.grandTotal;
  if (footerEl) footerEl.value = current.footer || "";
}

function toggleWaTemplateEditor(forceState = null) {
  const editorEl = document.getElementById("waTemplateEditor");
  const toggleBtn = document.getElementById("btnToggleWaTemplate");
  if (!editorEl) return;

  isWaTemplateEditorOpen = typeof forceState === "boolean" ? forceState : !isWaTemplateEditorOpen;
  editorEl.classList.toggle("hidden", !isWaTemplateEditorOpen);
  if (toggleBtn) {
    toggleBtn.textContent = isWaTemplateEditorOpen ? "Sembunyikan Format" : "Ubah Format";
  }
  if (isWaTemplateEditorOpen) {
    populateTemplateEditorInputs(waReportType);
  }
}

function resetWaTemplateDefault() {
  const normalizedType = waReportType === "in" ? "in" : "out";
  waTemplates[normalizedType] = { ...DEFAULT_WA_TEMPLATES[normalizedType] };
  populateTemplateEditorInputs(normalizedType);
  saveWaTemplates(waTemplates, true);
  refreshWaPreview();
  showToast("Format pesan WA dikembalikan ke default.");
}

function onWaTemplateInput() {
  const normalizedType = waReportType === "in" ? "in" : "out";
  const defaults = DEFAULT_WA_TEMPLATES[normalizedType];
  const nextTypeTpl = {
    ...(waTemplates[normalizedType] || defaults),
    header: (document.getElementById("waTplHeader")?.value ?? "").trim() || defaults.header,
    grandTotal: (document.getElementById("waTplTotalLabel")?.value ?? "").trim() || defaults.grandTotal,
    footer: document.getElementById("waTplFooter")?.value ?? ""
  };

  waTemplates = {
    ...waTemplates,
    [normalizedType]: nextTypeTpl
  };
  saveWaTemplatesLocalOnly(waTemplates, new Date().toISOString());
  refreshWaPreview();
}

function openWaModal(reportType = "out") {
  document.getElementById("accountDropdown")?.classList.add("hidden");
  waReportType = reportType === "in" ? "in" : "out";
  const isIn = waReportType === "in";

  const titleEl = document.getElementById("waModalTitle");
  if (titleEl) {
    titleEl.textContent = isIn ? "Kirim Rekap Uang Masuk (WA)" : "Kirim Rekap Uang Keluar (WA)";
    titleEl.className = isIn ? "modal-title in" : "modal-title out";
  }

  const startEl = document.getElementById("waStartDate");
  const endEl = document.getElementById("waEndDate");
  const typeList = getSortedTransactionsByType(waReportType);
  const validDates = getSortedValidDates(typeList);

  if (startEl) startEl.value = validDates[0] || "";
  if (endEl) endEl.value = validDates[validDates.length - 1] || "";

  isWaTemplateEditorOpen = false;
  document.getElementById("waTemplateEditor")?.classList.add("hidden");
  const toggleBtn = document.getElementById("btnToggleWaTemplate");
  if (toggleBtn) toggleBtn.textContent = "Ubah Format";

  populateTemplateEditorInputs(waReportType);
  refreshWaPreview();

  const modalEl = document.getElementById("waModal");
  if (modalEl) {
    modalEl.classList.remove("hidden");
  } else {
    showToast("Modal rekap WhatsApp tidak ditemukan.");
  }
}

function closeWaModal() {
  document.getElementById("waModal")?.classList.add("hidden");
}

function buildWaCashMessage() {
  const accountTitle = currentAccount?.accountName || "Buku Kas";
  const startDate = String(document.getElementById("waStartDate")?.value || "").trim();
  const endDate = String(document.getElementById("waEndDate")?.value || "").trim();

  const sortedList = getSortedTransactionsByType(waReportType);
  const hasRange = Boolean(startDate || endDate);
  const filteredList = hasRange
    ? filterTransactionsByDateRange(sortedList, startDate, endDate)
    : sortedList;

  return formatWaCashReport(accountTitle, waReportType, filteredList, null, {
    hasRange,
    startDate,
    endDate
  });
}

function refreshWaPreview() {
  const previewEl = document.getElementById("waPreviewText");
  if (!previewEl) return;
  try {
    previewEl.value = buildWaCashMessage();
  } catch (err) {
    previewEl.value = err.message || "Gagal membuat pratinjau pesan.";
  }
}

function getFinalWaMessageText() {
  const previewVal = String(document.getElementById("waPreviewText")?.value || "").trim();
  return previewVal || buildWaCashMessage();
}

function copyWaReport() {
  const text = getFinalWaMessageText();
  if (!text) {
    showToast("Tidak ada teks rekap untuk disalin.");
    return;
  }

  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast("Teks rekap WA berhasil disalin."))
      .catch(() => fallbackCopyText(text));
  } else {
    fallbackCopyText(text);
  }
}

function fallbackCopyText(text) {
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.appendChild(helper);
  helper.select();
  try {
    document.execCommand("copy");
    showToast("Teks rekap WA berhasil disalin.");
  } catch {
    showToast("Gagal menyalin teks.");
  } finally {
    document.body.removeChild(helper);
  }
}

function sendWaReport() {
  const message = getFinalWaMessageText();
  if (!message) {
    showToast("Teks rekap WA masih kosong.");
    return;
  }

  if (isWaTemplateEditorOpen) {
    saveWaTemplates(waTemplates, true);
  }

  const waUrl = `https://wa.me/?text=${encodeURIComponent(message)}`;
  closeWaModal();
  window.open(waUrl, "_blank", "noopener,noreferrer");
  showToast(
    waReportType === "in"
      ? "Membuka WhatsApp dengan rekap uang masuk."
      : "Membuka WhatsApp dengan rekap uang keluar."
  );
}
