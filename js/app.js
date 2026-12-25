const DEFAULT_GAS_WEBAPP_URL = "https://script.google.com/macros/s/AKfycbxuyg4M6oz8fhS_uosqEjPndKABHhkfcXxPBGwEI9IP_YGf77siPy1eq51UHVmqQzShxA/exec";

const GAS_URL_STORAGE = "kas_gas_webapp_url_v3";
const SESSION_KEY = "kas_app_session_v3";
const LOCAL_USERS_KEY = "kas_app_local_users_v3";
const DEFAULT_CATEGORIES = [
  "Operasional",
  "Konsumsi",
  "Transport",
  "Listrik/Token",
  "ATK",
  "Honor",
  "SPP/Iuran"
];

let currentAccount = null;
let transactions = [];
let tempExpenses = [];
let syncQueue = [];
let activeFilter = "all";
let searchQuery = "";
let activeMonthFilter = "all";
let activeStartDateFilter = "";
let activeEndDateFilter = "";
let activeTempFilter = "open";
let mobileTempCategory = "open";
let mobileInlineFilter = "all";
let autoSyncTimer = null;
let isFlushingQueue = false;
let acknowledgedDuplicateKey = "";

// State UI fitur cicilan
let expandedTempHistoryIds = new Set();
let settleAmountMode = "full"; // "full" | "partial"
let isSubmittingSettle = false;

function getSheetUrl() {
  return (localStorage.getItem(GAS_URL_STORAGE) || DEFAULT_GAS_WEBAPP_URL || "").trim();
}

function updateAuthSyncBadge() {
  const indicator = document.getElementById("authSyncIndicator");
  if (!indicator) return;
  const url = getSheetUrl();
  if (url && url.startsWith("https://script.google.com/")) {
    indicator.classList.add("connected");
    indicator.innerHTML = '<span>Cloud Google Sheets</span><span style="font-weight:800;">● Aktif</span>';
  } else {
    indicator.classList.remove("connected");
    indicator.innerHTML = '<span>Penyimpanan Lokal Browser</span><span style="font-weight:800;">● Offline</span>';
  }
}

async function callSheetApi(payload) {
  const url = getSheetUrl();
  if (!url) throw new Error("URL Google Sheets belum diatur.");

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error("Server Google Sheets merespons status " + response.status);
  }

  const rawText = await response.text();
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error("Respons server bukan JSON valid (pastikan deployment Apps Script berizin Anyone).");
  }

  if (!data.ok) {
    throw new Error(data.error || "Permintaan ke Google Sheets gagal.");
  }
  return data;
}

function formatRupiah(num) {
  const value = Number(num) || 0;
  const prefix = value < 0 ? "-Rp " : "Rp ";
  return prefix + Math.abs(value).toLocaleString("id-ID");
}

function formatShortDate(dateStr) {
  const raw = String(dateStr || "").trim().slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return raw || "-";
  return `${match[3]}.${match[2]}.${match[1].slice(-2)}`;
}

function formatDisplayDate(dateStr) {
  const raw = String(dateStr || "").trim().slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return raw || "-";
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatMonthHeading(dateStr) {
  const monthsId = [
    "JANUARI", "FEBRUARI", "MARET", "APRIL", "MEI", "JUNI",
    "JULI", "AGUSTUS", "SEPTEMBER", "OKTOBER", "NOVEMBER", "DESEMBER"
  ];
  const match = String(dateStr || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "BULAN LAINNYA";
  const monthName = monthsId[Number(match[2]) - 1] || match[2];
  return `BULAN ${monthName} ${match[1]}`;
}

function formatMonthOptionLabel(ymKey) {
  const monthsId = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"
  ];
  const match = String(ymKey || "").trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) return ymKey;
  const monthName = monthsId[Number(match[2]) - 1] || match[2];
  return `${monthName} ${match[1]}`;
}

function getMonthGroupKey(dateStr) {
  const match = String(dateStr || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "9999-99";
  return `${match[1]}-${match[2]}`;
}

function getTodayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function parseRupiahInput(str) {
  const digits = String(str || "").replace(/\D/g, "");
  return digits ? Number(digits) : 0;
}

function formatInputRupiah(num) {
  const cleanNum = Math.abs(Number(num) || 0);
  if (!cleanNum) return "";
  return "Rp " + cleanNum.toLocaleString("id-ID");
}

function onAmountCurrencyInput(inputEl) {
  const rawValue = parseRupiahInput(inputEl.value);
  inputEl.value = rawValue > 0 ? formatInputRupiah(rawValue) : "";
}

function getAccountSlug(account) {
  return (account?.id || account?.email || account?.accountName || "default")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "_");
}

// ==================== HELPER CICILAN & DATA LAMA ====================
function getItemPayments(item) {
  if (!item) return [];
  if (Array.isArray(item.payments)) return item.payments;
  if (typeof item.payments_json === "string" && item.payments_json.trim()) {
    try {
      const parsed = JSON.parse(item.payments_json);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function getActivePayments(item) {
  return getItemPayments(item).filter((p) => p && !p.void && (Number(p.amount) || 0) > 0);
}

function getPaidTotal(item) {
  if (!item) return 0;
  const active = getActivePayments(item);
  if (active.length > 0) {
    return active.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  }
  // Kompatibilitas data lama tanpa payments_json yang sudah lunas
  const allPayments = getItemPayments(item);
  if (
    allPayments.length === 0 &&
    (item.status === "direct_paid" || item.status === "moved_out" || item.status === "settled_mixed")
  ) {
    return Number(item.amount) || 0;
  }
  return 0;
}

function getRemaining(item) {
  if (!item) return 0;
  const total = Math.max(0, Number(item.amount) || 0);
  const allPayments = getItemPayments(item);
  const active = getActivePayments(item);

  // Data lama yang sudah lunas tanpa payments_json -> sisa 0
  if (
    allPayments.length === 0 &&
    (item.status === "direct_paid" || item.status === "moved_out" || item.status === "settled_mixed")
  ) {
    return 0;
  }

  const paid = active.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  return Math.max(0, total - paid);
}

function getPaymentTxIdSet() {
  const set = new Set();
  tempExpenses.forEach((item) => {
    const payments = getItemPayments(item);
    payments.forEach((p) => {
      if (p && p.mode === "move_to_out" && p.tx_id) {
        set.add(String(p.tx_id));
      }
    });
    if (item && item.moved_tx_id && payments.length > 0) {
      set.add(String(item.moved_tx_id));
    }
  });
  return set;
}

function isTxLinkedToInstallment(txId) {
  const idClean = String(txId || "").trim();
  if (!idClean) return false;
  return getPaymentTxIdSet().has(idClean);
}

function toggleTempHistory(id, event) {
  if (event) {
    const tag = event.target.closest("button, input, label, a");
    if (tag) return;
  }
  const key = String(id);
  if (expandedTempHistoryIds.has(key)) {
    expandedTempHistoryIds.delete(key);
  } else {
    expandedTempHistoryIds.add(key);
  }
  renderTempExpenses();
}

function computeStatusForTemp(item) {
  const total = Math.max(0, Number(item.amount) || 0);
  const allPayments = getItemPayments(item);
  const active = getActivePayments(item);

  if (active.length === 0) {
    if (allPayments.length === 0 && (item.status === "direct_paid" || item.status === "moved_out")) {
      return { status: item.status, settled_date: item.settled_date || "" };
    }
    return { status: "open", settled_date: "" };
  }

  const paidSum = active.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  if (paidSum < total) {
    return { status: "open", settled_date: "" };
  }

  const hasDirect = active.some((p) => p.mode === "direct_paid");
  const hasMove = active.some((p) => p.mode === "move_to_out");
  let status = "direct_paid";
  if (hasDirect && hasMove) status = "settled_mixed";
  else if (hasMove) status = "moved_out";

  const latestDate =
    active
      .map((p) => String(p.date || "").slice(0, 10))
      .filter(Boolean)
      .sort()
      .pop() || getTodayIsoDate();

  return { status, settled_date: latestDate };
}

function getCurrentCashBalance() {
  const totalIn = transactions
    .filter((t) => t.type === "in")
    .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  const totalOut = transactions
    .filter((t) => t.type === "out")
    .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  return totalIn - totalOut;
}

// ==================== KATEGORI & DUPLIKAT ====================
function getCategorySuggestions() {
  const seenLower = new Set();
  const result = [];

  const addCandidate = (rawVal) => {
    const clean = String(rawVal || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenLower.has(key)) return;
    seenLower.add(key);
    result.push(clean);
  };

  transactions.forEach((t) => addCandidate(t.category));
  DEFAULT_CATEGORIES.forEach((cat) => addCandidate(cat));

  return result.slice(0, 10);
}

function renderCategoryChips() {
  const inputEl = document.getElementById("txCategory");
  const datalistEl = document.getElementById("categorySuggestionsList");
  const chipsEl = document.getElementById("categoryChipsContainer");
  if (!inputEl || !chipsEl) return;

  const suggestions = getCategorySuggestions();
  const currentVal = String(inputEl.value || "").trim().toLowerCase();

  if (datalistEl) {
    datalistEl.innerHTML = suggestions
      .map((cat) => `<option value="${escapeHtml(cat)}"></option>`)
      .join("");
  }

  chipsEl.innerHTML = suggestions
    .map((cat) => {
      const isActive = currentVal === cat.toLowerCase();
      return `<button type="button" class="category-chip ${isActive ? "active" : ""}" onclick="selectCategoryChip('${escapeHtml(cat)}')">${escapeHtml(cat)}</button>`;
    })
    .join("");
}

function selectCategoryChip(categoryName) {
  const inputEl = document.getElementById("txCategory");
  if (!inputEl) return;
  if (String(inputEl.value || "").trim().toLowerCase() === String(categoryName || "").toLowerCase()) {
    inputEl.value = "";
  } else {
    inputEl.value = categoryName;
  }
  renderCategoryChips();
  inputEl.focus();
}

function normalizeTextForMatch(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function findSimilarTransactions({ type, description, amount, tx_date }) {
  const cleanDesc = normalizeTextForMatch(description);
  const cleanAmount = Number(amount) || 0;
  const cleanDate = String(tx_date || "").slice(0, 10);

  if (!cleanAmount || cleanAmount <= 0 || (!cleanDesc && !cleanDate)) return [];

  return transactions
    .filter((tx) => {
      if (tx.type !== type) return false;
      if ((Number(tx.amount) || 0) !== cleanAmount) return false;
      const sameDate = Boolean(cleanDate) && String(tx.tx_date || "").slice(0, 10) === cleanDate;
      const sameDesc =
        Boolean(cleanDesc) &&
        (normalizeTextForMatch(tx.description) === cleanDesc ||
          (cleanDesc.length >= 4 && normalizeTextForMatch(tx.description).includes(cleanDesc)) ||
          (normalizeTextForMatch(tx.description).length >= 4 &&
            cleanDesc.includes(normalizeTextForMatch(tx.description))));
      return sameDate && sameDesc;
    })
    .slice(0, 3);
}

function buildDraftSignature(draft) {
  return [
    draft.type,
    normalizeTextForMatch(draft.description),
    Number(draft.amount) || 0,
    String(draft.tx_date || "").slice(0, 10)
  ].join("|");
}

function updateDuplicateWarningUI() {
  const editId = document.getElementById("txEditId").value.trim();
  const warningBox = document.getElementById("duplicateWarningBox");
  const submitBtn = document.getElementById("modalSubmitBtn");
  if (!warningBox || !submitBtn) return;

  const isEdit = Boolean(editId);
  const draft = {
    type: document.getElementById("txTypeSelect").value,
    description: document.getElementById("txDesc").value.trim(),
    amount: parseRupiahInput(document.getElementById("txAmount").value),
    tx_date: document.getElementById("txDate").value
  };

  const sig = buildDraftSignature(draft);
  if (acknowledgedDuplicateKey && acknowledgedDuplicateKey !== sig) {
    acknowledgedDuplicateKey = "";
  }

  const matches = isEdit ? [] : findSimilarTransactions(draft);

  if (!matches.length) {
    warningBox.classList.add("hidden");
    warningBox.innerHTML = "";
    submitBtn.textContent = isEdit ? "Simpan Perubahan" : "Simpan Transaksi";
    return;
  }

  const itemsHtml = matches
    .map((m) => {
      const catText = m.category ? ` • ${escapeHtml(m.category)}` : "";
      return `<li>${escapeHtml(m.description || "-")} (${formatRupiah(m.amount)}, ${escapeHtml(formatDisplayDate(m.tx_date))}${catText})</li>`;
    })
    .join("");

  const alreadyConfirmed = acknowledgedDuplicateKey === sig;

  warningBox.innerHTML = `
    <strong>⚠️ Ditemukan Transaksi Serupa</strong>
    <div>Nominal, tanggal, dan keterangan mirip dengan data yang sudah tercatat:</div>
    <ul class="duplicate-matches">${itemsHtml}</ul>
  `;
  warningBox.classList.remove("hidden");

  submitBtn.textContent = alreadyConfirmed
    ? "Tetap Simpan Transaksi Ini"
    : "Konfirmasi & Tetap Simpan";
}

function onTxDraftChange() {
  syncTxModalAccent();
  updateDuplicateWarningUI();
}

function onTxAmountInput(inputEl) {
  const rawValue = parseRupiahInput(inputEl.value);
  inputEl.value = rawValue > 0 ? formatInputRupiah(rawValue) : "";
  updateDuplicateWarningUI();
}

// ==================== STORAGE & SYNC QUEUE ====================
function getTxStorageKey(account) {
  return "kas_app_tx_v3_" + getAccountSlug(account);
}

function getTempTxStorageKey(account) {
  return "kas_app_temp_out_v3_" + getAccountSlug(account);
}

function getSyncQueueStorageKey(account) {
  return "kas_app_sync_queue_v3_" + getAccountSlug(account);
}

function saveTempExpensesLocal() {
  if (!currentAccount) return;
  localStorage.setItem(getTempTxStorageKey(currentAccount), JSON.stringify(tempExpenses));
}

function loadTempExpensesLocal() {
  if (!currentAccount) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(getTempTxStorageKey(currentAccount)) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSyncQueueLocal() {
  if (!currentAccount) return;
  localStorage.setItem(getSyncQueueStorageKey(currentAccount), JSON.stringify(syncQueue));
  renderQueueBadge();
}

function loadSyncQueueLocal() {
  if (!currentAccount) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(getSyncQueueStorageKey(currentAccount)) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function renderQueueBadge() {
  const badge = document.getElementById("queueStatusBadge");
  if (!badge) return;
  if (!syncQueue.length || !currentAccount || currentAccount.mode !== "sheet") {
    badge.classList.add("hidden");
    return;
  }
  badge.textContent = `${syncQueue.length} antrean`;
  badge.classList.remove("hidden");
}

function enqueueSyncOperation(op) {
  if (!currentAccount || !getSheetUrl() || currentAccount.mode !== "sheet") return;

  const entry = { ...op, queued_at: new Date().toISOString() };

  if (entry.action === "save_wa_templates") {
    syncQueue = syncQueue.filter((q) => q.action !== "save_wa_templates");
    syncQueue.push(entry);
    saveSyncQueueLocal();
    return;
  }

  if (entry.action === "clear_transactions") {
    syncQueue = syncQueue.filter((q) => q.action === "save_wa_templates");
    syncQueue.push(entry);
    saveSyncQueueLocal();
    return;
  }

  if (entry.action === "upsert_temp_expense" && entry.temp_expense?.id) {
    const targetId = String(entry.temp_expense.id);
    syncQueue = syncQueue.filter(
      (q) => !(q.action === "upsert_temp_expense" && String(q.temp_expense?.id) === targetId)
    );
  }

  if (entry.action === "delete_temp_expense" && entry.id) {
    const targetId = String(entry.id);
    syncQueue = syncQueue.filter(
      (q) =>
        !(
          (q.action === "upsert_temp_expense" && String(q.temp_expense?.id) === targetId) ||
          (q.action === "delete_temp_expense" && String(q.id) === targetId)
        )
    );
  }

  if (entry.action === "update_transaction" && entry.transaction?.id) {
    const targetId = String(entry.transaction.id);
    const pendingAddIdx = syncQueue.findIndex(
      (q) => q.action === "add_transaction" && String(q.transaction?.id) === targetId
    );
    if (pendingAddIdx !== -1) {
      syncQueue[pendingAddIdx] = {
        ...syncQueue[pendingAddIdx],
        transaction: entry.transaction,
        queued_at: entry.queued_at
      };
      saveSyncQueueLocal();
      return;
    }

    syncQueue = syncQueue.filter(
      (q) => !(q.action === "update_transaction" && String(q.transaction?.id) === targetId)
    );
  }

  if (entry.action === "delete_transaction" && entry.id) {
    const targetId = String(entry.id);
    const hadPendingAdd = syncQueue.some(
      (q) => q.action === "add_transaction" && String(q.transaction?.id) === targetId
    );
    syncQueue = syncQueue.filter(
      (q) =>
        !(
          (q.action === "add_transaction" || q.action === "update_transaction") &&
          String(q.transaction?.id) === targetId
        )
    );
    if (hadPendingAdd) {
      saveSyncQueueLocal();
      return;
    }
  }

  syncQueue.push(entry);
  saveSyncQueueLocal();
}

async function executeSyncOperation(op) {
  if (op.action === "save_wa_templates") {
    await callSheetApi({
      action: "save_wa_templates",
      user_id: op.user_id,
      wa_templates: op.wa_templates,
      updated_at: op.updated_at
    });
    return;
  }

  if (op.action === "update_transaction") {
    try {
      await callSheetApi({ action: "update_transaction", transaction: op.transaction });
    } catch {
      await callSheetApi({
        action: "delete_transaction",
        id: op.transaction.id,
        user_id: op.transaction.user_id
      });
      await callSheetApi({ action: "add_transaction", transaction: op.transaction });
    }
    return;
  }

  if (op.action === "add_transaction") {
    await callSheetApi({ action: "add_transaction", transaction: op.transaction });
    return;
  }

  if (op.action === "delete_transaction") {
    await callSheetApi({
      action: "delete_transaction",
      id: op.id,
      user_id: op.user_id
    });
    return;
  }

  if (op.action === "upsert_temp_expense") {
    await callSheetApi({
      action: "upsert_temp_expense",
      temp_expense: op.temp_expense
    });
    return;
  }

  if (op.action === "delete_temp_expense") {
    await callSheetApi({
      action: "delete_temp_expense",
      id: op.id,
      user_id: op.user_id
    });
    return;
  }

  if (op.action === "clear_transactions") {
    await callSheetApi({ action: "clear_transactions", user_id: op.user_id });
  }
}

async function flushSyncQueue(showMsg = false) {
  if (!currentAccount || !getSheetUrl() || currentAccount.mode !== "sheet") return true;
  if (!syncQueue.length) {
    renderQueueBadge();
    return true;
  }
  if (!navigator.onLine) {
    if (showMsg) showToast("Koneksi offline. Antrean akan dikirim otomatis saat online.");
    return false;
  }
  if (isFlushingQueue) return false;

  isFlushingQueue = true;
  const initialCount = syncQueue.length;
  let sentCount = 0;

  try {
    while (syncQueue.length > 0) {
      const op = syncQueue[0];
      await executeSyncOperation(op);
      const doneIdx = syncQueue.indexOf(op);
      if (doneIdx !== -1) syncQueue.splice(doneIdx, 1);
      sentCount += 1;
      saveSyncQueueLocal();
    }
    if (showMsg && sentCount > 0) {
      showToast(`${sentCount} antrean sinkronisasi berhasil dikirim ke Sheet.`);
    }
    return true;
  } catch {
    if (showMsg) {
      showToast(`Masih ada ${syncQueue.length} antrean tertunda (${sentCount}/${initialCount} terkirim).`);
    }
    return false;
  } finally {
    isFlushingQueue = false;
    renderQueueBadge();
  }
}

function showToast(msg) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    toast.classList.add("hidden");
  }, 3200);
}

// ==================== AUTH & ACCOUNT ====================
function switchAuthTab(tab) {
  const isLogin = tab === "login";
  document.getElementById("authTabLogin").classList.toggle("active", isLogin);
  document.getElementById("authTabRegister").classList.toggle("active", !isLogin);
  document.getElementById("loginForm").classList.toggle("hidden", !isLogin);
  document.getElementById("registerForm").classList.toggle("hidden", isLogin);
}

function getLocalUsers() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveLocalUsers(users) {
  localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
}

function saveTransactionsLocal() {
  if (!currentAccount) return;
  localStorage.setItem(getTxStorageKey(currentAccount), JSON.stringify(transactions));
}

function loadTransactionsLocal() {
  if (!currentAccount) return [];
  try {
    return JSON.parse(localStorage.getItem(getTxStorageKey(currentAccount)) || "[]");
  } catch {
    return [];
  }
}

function startAutoSync() {
  stopAutoSync();
  if (!currentAccount || !getSheetUrl() || currentAccount.mode !== "sheet") return;
  autoSyncTimer = setInterval(() => {
    if (!document.hidden && navigator.onLine) {
      syncWithSheet(false);
    }
  }, 30000);
}

function stopAutoSync() {
  if (autoSyncTimer) {
    clearInterval(autoSyncTimer);
    autoSyncTimer = null;
  }
}

function openSheetConfigModal() {
  document.getElementById("gasUrlInput").value = getSheetUrl();
  document.getElementById("sheetConfigModal").classList.remove("hidden");
  document.getElementById("accountDropdown")?.classList.add("hidden");
}

function closeSheetConfigModal() {
  document.getElementById("sheetConfigModal").classList.add("hidden");
}

document.getElementById("sheetConfigForm")?.addEventListener("submit", async function (e) {
  e.preventDefault();
  const url = document.getElementById("gasUrlInput").value.trim();

  if (url) {
    localStorage.setItem(GAS_URL_STORAGE, url);
  } else {
    localStorage.removeItem(GAS_URL_STORAGE);
  }

  updateAuthSyncBadge();
  closeSheetConfigModal();

  if (url) {
    showToast("Menguji koneksi Google Sheets...");
    try {
      await callSheetApi({ action: "ping" });
      showToast("Berhasil terhubung ke Google Sheets!");
      startAutoSync();
      await flushSyncQueue(true);
    } catch (err) {
      showToast("URL tersimpan, cek izin akses script: " + err.message);
    }
  } else {
    stopAutoSync();
    showToast("Mode penyimpanan lokal aktif.");
  }
});

document.getElementById("registerForm")?.addEventListener("submit", async function (e) {
  e.preventDefault();
  const accountName = document.getElementById("regAccountName").value.trim();
  const email = document.getElementById("regEmail").value.trim().toLowerCase();
  const password = document.getElementById("regPassword").value.trim();

  if (!accountName || !email || !password) return;

  const btn = document.getElementById("btnRegisterSubmit");
  btn.disabled = true;
  btn.textContent = "Mendaftarkan Akun...";

  try {
    if (getSheetUrl()) {
      const res = await callSheetApi({
        action: "register",
        account_name: accountName,
        email,
        password
      });

      currentAccount = {
        id: String(res.account.id),
        accountName: String(res.account.accountName),
        email: String(res.account.email),
        mode: "sheet"
      };
      localStorage.setItem(SESSION_KEY, JSON.stringify(currentAccount));
      transactions = [];
      tempExpenses = [];
      syncQueue = [];
      if (typeof cloneDefaultTemplates === "function") {
        waTemplates = cloneDefaultTemplates();
        waTemplatesUpdatedAt = "";
      }
      saveTransactionsLocal();
      saveTempExpensesLocal();
      saveSyncQueueLocal();
      showToast("Akun berhasil dibuat di sheet Accounts!");
      enterDashboard();
    } else {
      const users = getLocalUsers();
      const duplicate = users.some(
        (u) =>
          u.email.toLowerCase() === email ||
          u.accountName.toLowerCase() === accountName.toLowerCase()
      );
      if (duplicate) {
        showToast("Email atau nama akun sudah terdaftar di lokal.");
        return;
      }

      const newUser = { id: "local_" + Date.now(), accountName, email, password };
      users.push(newUser);
      saveLocalUsers(users);

      currentAccount = { id: newUser.id, accountName, email, mode: "local" };
      localStorage.setItem(SESSION_KEY, JSON.stringify(currentAccount));
      transactions = loadTransactionsLocal();
      tempExpenses = loadTempExpensesLocal();
      syncQueue = [];
      if (typeof loadWaTemplates === "function") {
        waTemplates = loadWaTemplates();
      }
      showToast("Akun lokal berhasil dibuat!");
      enterDashboard();
    }
  } catch (err) {
    showToast("Gagal daftar: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Daftar & Buka Buku Kas";
  }
});

document.getElementById("loginForm")?.addEventListener("submit", async function (e) {
  e.preventDefault();
  const identifier = document.getElementById("loginIdentifier").value.trim();
  const password = document.getElementById("loginPassword").value.trim();

  if (!identifier || !password) {
    showToast("Masukkan nama akun/email dan kata sandi.");
    return;
  }

  const btn = document.getElementById("btnLoginSubmit");
  btn.disabled = true;
  btn.textContent = "Memeriksa Akun...";

  try {
    if (getSheetUrl()) {
      const res = await callSheetApi({
        action: "login",
        identifier: identifier.toLowerCase(),
        password
      });
      if (!res || !res.account || !res.account.id) {
        throw new Error("Data akun dari Google Sheets tidak lengkap.");
      }

      currentAccount = {
        id: String(res.account.id).trim(),
        accountName: String(res.account.accountName || identifier).trim(),
        email: String(res.account.email || "").trim(),
        mode: "sheet"
      };
      localStorage.setItem(SESSION_KEY, JSON.stringify(currentAccount));
      showToast("Berhasil masuk!");
      enterDashboard();
    } else {
      const users = getLocalUsers();
      const found = users.find(
        (u) =>
          (String(u.email || "").trim().toLowerCase() === identifier.toLowerCase() ||
            String(u.accountName || "").trim().toLowerCase() === identifier.toLowerCase()) &&
          String(u.password || "").trim() === password
      );
      if (!found) {
        throw new Error("Nama akun/email atau kata sandi tidak cocok.");
      }

      currentAccount = {
        id: found.id,
        accountName: found.accountName,
        email: found.email,
        mode: "local"
      };
      localStorage.setItem(SESSION_KEY, JSON.stringify(currentAccount));
      transactions = loadTransactionsLocal();
      tempExpenses = loadTempExpensesLocal();
      syncQueue = [];
      if (typeof loadWaTemplates === "function") {
        waTemplates = loadWaTemplates();
      }
      showToast("Berhasil masuk (mode lokal)!");
      enterDashboard();
    }
  } catch (err) {
    console.error("Login error:", err);
    showToast("Gagal masuk: " + (err && err.message ? err.message : "Terjadi kesalahan."));
  } finally {
    btn.disabled = false;
    btn.textContent = "Masuk";
  }
});

function enterDashboard() {
  if (!currentAccount) return;
  document.body.classList.add("mobile-app-mode");
  document.getElementById("authView").classList.add("hidden");
  document.getElementById("dashboardView").classList.remove("hidden");

  document.getElementById("accountHeaderTitle").textContent = currentAccount.accountName;
  document.getElementById("dropdownName").textContent = currentAccount.accountName;
  document.getElementById("dropdownEmail").textContent = currentAccount.email;

  transactions = loadTransactionsLocal();
  tempExpenses = loadTempExpensesLocal();
  syncQueue = loadSyncQueueLocal();
  if (typeof loadWaTemplates === "function") {
    waTemplates = loadWaTemplates();
  }
  renderAll();

  if (getSheetUrl() && currentAccount.mode === "sheet") {
    syncWithSheet(false);
    startAutoSync();
  }
}

function logoutAccount() {
  stopAutoSync();
  closeMobileHistoryOverlay();
  closeMobileTempOverlay();
  document.body.classList.remove("mobile-app-mode");
  document.getElementById("accountDropdown")?.classList.add("hidden");
  localStorage.removeItem(SESSION_KEY);
  currentAccount = null;
  transactions = [];
  tempExpenses = [];
  syncQueue = [];
  expandedTempHistoryIds.clear();
  if (typeof cloneDefaultTemplates === "function") {
    waTemplates = cloneDefaultTemplates();
    waTemplatesUpdatedAt = "";
  }
  renderQueueBadge();
  document.getElementById("dashboardView").classList.add("hidden");
  document.getElementById("authView").classList.remove("hidden");
  showToast("Anda telah keluar dari akun.");
}

// ==================== OVERLAY FULLSCREEN HP ====================
function openMobileHistoryOverlay() {
  const rightCol = document.querySelector(".dashboard-right-column");
  const closeBtn = document.getElementById("btnMobileCloseHistory");
  if (rightCol) rightCol.classList.add("mobile-overlay-open");
  if (closeBtn) closeBtn.classList.remove("hidden");
  renderTransactions();
}

function setMobileNavActive(target) {
  document.querySelectorAll(".mobile-nav-item").forEach((el) => el.classList.remove("active"));
  const activeMap = {
    home: "mobNavHome",
    history: "mobNavHistory",
    temp: "mobNavTemp",
    export: "mobNavExport",
    sheet: "mobNavSheet"
  };
  document.getElementById(activeMap[target])?.classList.add("active");
}

function closeMobileHistoryOverlay() {
  const rightCol = document.querySelector(".dashboard-right-column");
  const closeBtn = document.getElementById("btnMobileCloseHistory");
  if (rightCol) rightCol.classList.remove("mobile-overlay-open");
  if (closeBtn) closeBtn.classList.add("hidden");
  setMobileNavActive("home");
}

function openMobileTempOverlay() {
  mobileTempCategory = "open";
  document.getElementById("mobileTempTabOpen")?.classList.add("active");
  document.getElementById("mobileTempTabAll")?.classList.remove("active");
  document.getElementById("mobileTempTabSettled")?.classList.remove("active");
  document.getElementById("mobileTempHistoryOverlay")?.classList.remove("hidden");
  renderMobileTempOverlay();
}

function closeMobileTempOverlay() {
  document.getElementById("mobileTempHistoryOverlay")?.classList.add("hidden");
  setMobileNavActive("home");
}

function setMobileTempCategory(cat) {
  mobileTempCategory = cat;
  document.getElementById("mobileTempTabAll")?.classList.toggle("active", cat === "all");
  document.getElementById("mobileTempTabOpen")?.classList.toggle("active", cat === "open");
  document.getElementById("mobileTempTabSettled")?.classList.toggle("active", cat === "settled");
  renderMobileTempOverlay();
}

function resetMobileTempFilters() {
  mobileTempCategory = "open";
  document.getElementById("mobileTempTabOpen")?.classList.add("active");
  document.getElementById("mobileTempTabAll")?.classList.remove("active");
  document.getElementById("mobileTempTabSettled")?.classList.remove("active");

  const qEl = document.getElementById("mobileTempSearchInput");
  const sEl = document.getElementById("mobileTempStartDate");
  const eEl = document.getElementById("mobileTempEndDate");
  if (qEl) qEl.value = "";
  if (sEl) sEl.value = "";
  if (eEl) eEl.value = "";
  renderMobileTempOverlay();
}

// ==================== KARTU CATATAN SEMENTARA + RIWAYAT CICILAN ====================
function buildTempItemCardHtml(item) {
  const totalAmount = Math.max(0, Number(item.amount) || 0);
  const allPayments = getItemPayments(item);
  const activePayments = getActivePayments(item);
  const paidTotal = getPaidTotal(item);
  const remaining = getRemaining(item);
  const isOpen = remaining > 0;
  const pct = totalAmount > 0 ? Math.min(100, Math.round((paidTotal / totalAmount) * 100)) : 0;
  const isOverpaid = paidTotal > totalAmount;

  let statusLabel = "Belum Lunas";
  let statusClass = "open";
  if (!isOpen) {
    if (item.status === "settled_mixed") {
      statusLabel = "Lunas Campuran";
      statusClass = "settled_mixed";
    } else if (item.status === "moved_out") {
      statusLabel = "Pindah ke Keluar Utama";
      statusClass = "moved_out";
    } else {
      statusLabel = "Lunas Langsung";
      statusClass = "direct_paid";
    }
  } else if (activePayments.length > 0) {
    statusLabel = `Dicicil ${activePayments.length}×`;
    statusClass = "partial";
  }

  const catText = item.category ? ` • ${item.category}` : "";
  const isExpanded = expandedTempHistoryIds.has(String(item.id));
  const hasPaymentsHistory = allPayments.length > 0;

  let progressText = "Belum ada pembayaran";
  if (paidTotal > 0 && isOpen) {
    progressText = `Terbayar ${formatRupiah(paidTotal)} / ${formatRupiah(totalAmount)}`;
  } else if (!isOpen) {
    progressText = `Lunas ${formatRupiah(totalAmount)}${item.settled_date ? " • " + formatDisplayDate(item.settled_date) : ""}`;
  }

  const historyRowsHtml = hasPaymentsHistory
    ? allPayments
        .map((p) => {
          const isVoid = Boolean(p.void);
          const modeLabel = p.mode === "move_to_out" ? "Pindah ke Keluar" : "Lunas Langsung";
          return `
            <div class="temp-pay-row ${isVoid ? "voided" : ""}">
              <div class="temp-pay-info">
                <div class="temp-pay-amount">${formatRupiah(p.amount)}${isVoid ? ' <span class="void-badge">Dibatalkan</span>' : ""}</div>
                <div class="temp-pay-meta">${escapeHtml(formatDisplayDate(p.date))} · ${modeLabel}</div>
              </div>
              ${
                !isVoid
                  ? `<button type="button" class="btn-void-pay" onclick="voidTempPayment('${escapeHtml(item.id)}', '${escapeHtml(p.id)}')">Batalkan</button>`
                  : ""
              }
            </div>
          `;
        })
        .join("")
    : "";

  const overpaidWarningHtml = isOverpaid
    ? `<div class="temp-overpaid-warning">⚠️ Total pembayaran (${formatRupiah(paidTotal)}) melebihi nominal catatan (${formatRupiah(totalAmount)}). Batalkan salah satu cicilan yang berlebih.</div>`
    : "";

  return `
    <div class="temp-tx-item ${isOpen ? (activePayments.length > 0 ? "is-partial" : "") : "settled"}" onclick="toggleTempHistory('${escapeHtml(item.id)}', event)">
      <div class="temp-tx-top">
        <div class="temp-tx-main-info">
          <div class="temp-tx-title">${escapeHtml(item.description)}</div>
          <div class="temp-tx-sub">Dicatat ${escapeHtml(formatDisplayDate(item.initial_date) + catText)}</div>
        </div>
        <div class="temp-tx-nominal-wrap">
          <div class="temp-tx-nominal">${formatRupiah(isOpen ? remaining : totalAmount)}</div>
          <div class="temp-tx-nominal-caption">${isOpen ? "sisa tagihan" : "total"}</div>
        </div>
      </div>

      <div class="temp-progress-track">
        <div class="temp-progress-fill" style="width:${pct}%"></div>
      </div>

      <div class="temp-progress-meta-row">
        <span class="temp-progress-text">${escapeHtml(progressText)}</span>
        <span class="temp-status-pill ${statusClass}">${escapeHtml(statusLabel)}</span>
      </div>

      ${overpaidWarningHtml}

      <div class="temp-tx-actions">
        ${
          isOpen
            ? `<button type="button" class="btn-settle-temp" onclick="openSettleTempModal('${escapeHtml(item.id)}')">Selesaikan / Cicil</button>
               <button type="button" class="btn-edit-tx" onclick="openEditTempTxModal('${escapeHtml(item.id)}')">Edit</button>`
            : ""
        }
        <button type="button" class="btn-del-tx" onclick="deleteTempTx('${escapeHtml(item.id)}')">Hapus</button>
      </div>

      ${
        hasPaymentsHistory
          ? `<div class="temp-pay-history ${isExpanded ? "" : "hidden"}">
               <div class="temp-pay-history-title">Riwayat cicilan</div>
               ${historyRowsHtml}
             </div>`
          : ""
      }
    </div>
  `;
}

function renderMobileTempOverlay() {
  const listEl = document.getElementById("mobileTempListContainer");
  const openTotalEl = document.getElementById("tempOverlayOpenTotal");
  const filteredBadgeEl = document.getElementById("mobileTempFilteredBadge");
  const resetBtn = document.getElementById("btnResetMobileTempFilter");
  if (!listEl) return;

  const openItems = tempExpenses.filter((item) => getRemaining(item) > 0);
  const openTotal = openItems.reduce((sum, item) => sum + getRemaining(item), 0);
  if (openTotalEl) openTotalEl.textContent = formatRupiah(openTotal);

  const q = String(document.getElementById("mobileTempSearchInput")?.value || "").trim().toLowerCase();
  const startDate = String(document.getElementById("mobileTempStartDate")?.value || "").trim();
  const endDate = String(document.getElementById("mobileTempEndDate")?.value || "").trim();

  const hasFilter = mobileTempCategory !== "open" || Boolean(q) || Boolean(startDate) || Boolean(endDate);
  resetBtn?.classList.toggle("hidden", !hasFilter);

  const filtered = tempExpenses.filter((item) => {
    const rem = getRemaining(item);
    if (mobileTempCategory === "open" && rem <= 0) return false;
    if (mobileTempCategory === "settled" && rem > 0) return false;

    const itemDate = String(item.initial_date || "").slice(0, 10);
    if (startDate && itemDate && itemDate < startDate) return false;
    if (endDate && itemDate && itemDate > endDate) return false;

    if (q) {
      const hay = [
        item.description || "",
        item.category || "",
        item.initial_date || "",
        formatDisplayDate(item.initial_date),
        item.settled_date || "",
        formatDisplayDate(item.settled_date)
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filteredBadgeEl) {
    filteredBadgeEl.textContent = hasFilter
      ? `${filtered.length} / ${tempExpenses.length} catatan`
      : `${filtered.length} catatan`;
  }

  if (!filtered.length) {
    listEl.innerHTML =
      '<div class="empty-state compact-empty">Tidak ada catatan sementara yang sesuai filter.</div>';
    return;
  }

  listEl.innerHTML = filtered.map(buildTempItemCardHtml).join("");
}

document.addEventListener("visibilitychange", function () {
  if (!document.hidden && currentAccount && getSheetUrl() && currentAccount.mode === "sheet") {
    syncWithSheet(false);
  }
});

window.addEventListener("online", function () {
  if (currentAccount && getSheetUrl() && currentAccount.mode === "sheet") {
    syncWithSheet(true);
  }
});

document.getElementById("menuToggleBtn")?.addEventListener("click", function (e) {
  e.stopPropagation();
  document.getElementById("accountDropdown").classList.toggle("hidden");
});

document.addEventListener("click", function () {
  document.getElementById("accountDropdown")?.classList.add("hidden");
});

// ==================== MODAL TRANSAKSI UTAMA ====================
function syncTxModalAccent() {
  const type = document.getElementById("txTypeSelect").value;
  const isEdit = Boolean(document.getElementById("txEditId").value);
  const titleEl = document.getElementById("modalTitle");
  const btnEl = document.getElementById("modalSubmitBtn");

  if (type === "in") {
    titleEl.textContent = isEdit ? "Edit Uang Masuk" : "Catat Uang Masuk";
    titleEl.className = "modal-title in";
    btnEl.className = "modal-submit in";
  } else {
    titleEl.textContent = isEdit ? "Edit Uang Keluar" : "Catat Uang Keluar";
    titleEl.className = "modal-title out";
    btnEl.className = "modal-submit out";
  }
}

function openTxModal(type) {
  acknowledgedDuplicateKey = "";
  document.getElementById("txForm").reset();
  document.getElementById("txEditId").value = "";
  document.getElementById("txTypeSelect").value = type === "out" ? "out" : "in";
  document.getElementById("txDate").value = getTodayIsoDate();
  document.getElementById("txAmount").disabled = false;
  document.getElementById("txTypeSelect").disabled = false;
  document.getElementById("modalSubmitBtn").textContent = "Simpan Transaksi";
  syncTxModalAccent();
  renderCategoryChips();
  updateDuplicateWarningUI();

  document.getElementById("txModal").classList.remove("hidden");
  document.getElementById("txDesc").focus();
}

function openEditTxModal(id) {
  const target = transactions.find((t) => String(t.id) === String(id));
  if (!target) {
    showToast("Transaksi tidak ditemukan.");
    return;
  }

  const isLinked = isTxLinkedToInstallment(target.id);

  acknowledgedDuplicateKey = "";
  document.getElementById("txForm").reset();
  document.getElementById("txEditId").value = target.id;
  document.getElementById("txTypeSelect").value = target.type === "out" ? "out" : "in";
  document.getElementById("txDesc").value = target.description || "";
  document.getElementById("txCategory").value = target.category || "";
  document.getElementById("txAmount").value = formatInputRupiah(target.amount);
  document.getElementById("txDate").value =
    String(target.tx_date || "").slice(0, 10) || getTodayIsoDate();

  // Transaksi hasil cicilan tidak boleh diubah nominal/jenisnya dari Riwayat
  document.getElementById("txAmount").disabled = isLinked;
  document.getElementById("txTypeSelect").disabled = isLinked;

  document.getElementById("modalSubmitBtn").textContent = "Simpan Perubahan";
  syncTxModalAccent();
  renderCategoryChips();
  updateDuplicateWarningUI();

  if (isLinked) {
    showToast("Nominal transaksi hasil cicilan terkunci. Batalkan dari riwayat cicilan jika perlu koreksi.");
  }

  document.getElementById("txModal").classList.remove("hidden");
  document.getElementById("txDesc").focus();
}

function closeTxModal() {
  acknowledgedDuplicateKey = "";
  document.getElementById("txAmount").disabled = false;
  document.getElementById("txTypeSelect").disabled = false;
  document.getElementById("txModal").classList.add("hidden");
}

document.getElementById("txForm")?.addEventListener("submit", async function (e) {
  e.preventDefault();
  if (!currentAccount) return;

  const editId = document.getElementById("txEditId").value.trim();
  const isLinked = editId && isTxLinkedToInstallment(editId);
  const existingTx = editId ? transactions.find((t) => String(t.id) === editId) : null;

  const type = isLinked && existingTx ? existingTx.type : document.getElementById("txTypeSelect").value;
  const description = document.getElementById("txDesc").value.trim();
  const category = document.getElementById("txCategory").value.trim();
  const amount = isLinked && existingTx
    ? Number(existingTx.amount) || 0
    : parseRupiahInput(document.getElementById("txAmount").value);
  const tx_date = document.getElementById("txDate").value;

  if (!description || !amount || amount <= 0 || !tx_date) {
    showToast("Pastikan keterangan, nominal, dan tanggal sudah diisi.");
    return;
  }

  if (editId) {
    const idx = transactions.findIndex((t) => String(t.id) === editId);
    if (idx === -1) {
      showToast("Transaksi yang diedit tidak ditemukan.");
      return;
    }

    const updatedTx = {
      ...transactions[idx],
      user_id: currentAccount.id,
      type,
      description,
      category: category || "",
      amount,
      tx_date,
      updated_at: new Date().toISOString()
    };

    transactions[idx] = updatedTx;
    saveTransactionsLocal();
    enqueueSyncOperation({ action: "update_transaction", transaction: updatedTx });
    renderAll();
    closeTxModal();
    showToast("Perubahan transaksi disimpan.");

    if (getSheetUrl() && currentAccount.mode === "sheet") {
      const flushed = await flushSyncQueue(false);
      if (!flushed) {
        showToast("Tersimpan lokal & masuk antrean sinkronisasi otomatis.");
      }
    }
    return;
  }

  const similarMatches = findSimilarTransactions({ type, description, amount, tx_date });
  const draftSig = buildDraftSignature({ type, description, amount, tx_date });
  if (similarMatches.length > 0 && acknowledgedDuplicateKey !== draftSig) {
    acknowledgedDuplicateKey = draftSig;
    updateDuplicateWarningUI();
    showToast("Transaksi serupa terdeteksi. Klik sekali lagi untuk tetap menyimpan.");
    return;
  }

  acknowledgedDuplicateKey = "";
  const newTx = {
    id: "tx_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
    user_id: currentAccount.id,
    type,
    description,
    category: category || "",
    amount,
    tx_date,
    created_at: new Date().toISOString()
  };

  transactions.unshift(newTx);
  saveTransactionsLocal();
  enqueueSyncOperation({ action: "add_transaction", transaction: newTx });
  renderAll();
  closeTxModal();
  showToast(type === "in" ? "Uang masuk tercatat." : "Uang keluar tercatat.");

  if (getSheetUrl() && currentAccount.mode === "sheet") {
    const flushed = await flushSyncQueue(false);
    if (!flushed) {
      showToast("Tersimpan lokal & masuk antrean sinkronisasi otomatis.");
    }
  }
});

async function deleteTx(id) {
  if (isTxLinkedToInstallment(id)) {
    showToast("Transaksi hasil cicilan tidak dapat dihapus dari Riwayat. Batalkan melalui riwayat cicilan pada Catatan Sementara.");
    return;
  }
  if (!confirm("Hapus transaksi ini?")) return;
  transactions = transactions.filter((item) => item.id !== id);
  saveTransactionsLocal();
  enqueueSyncOperation({
    action: "delete_transaction",
    id,
    user_id: currentAccount.id
  });
  renderAll();
  showToast("Transaksi dihapus.");

  if (getSheetUrl() && currentAccount?.mode === "sheet") {
    const flushed = await flushSyncQueue(false);
    if (!flushed) {
      showToast("Dihapus lokal & masuk antrean sinkronisasi otomatis.");
    }
  }
}

async function clearAllTransactions() {
  document.getElementById("accountDropdown").classList.add("hidden");
  const hasAnyTempPayments = tempExpenses.some((item) => getActivePayments(item).length > 0);
  const confirmMsg = hasAnyTempPayments
    ? "Hapus SEMUA riwayat transaksi pada akun ini?\n\nCatatan: Data cicilan pada Catatan Sementara TIDAK ikut terhapus."
    : "Hapus SEMUA riwayat transaksi pada akun ini?";
  if (!confirm(confirmMsg)) return;
  transactions = [];
  saveTransactionsLocal();
  enqueueSyncOperation({
    action: "clear_transactions",
    user_id: currentAccount.id
  });
  renderAll();
  showToast("Semua transaksi dihapus.");

  if (getSheetUrl() && currentAccount?.mode === "sheet") {
    const flushed = await flushSyncQueue(false);
    if (!flushed) {
      showToast("Dibersihkan lokal & masuk antrean sinkronisasi otomatis.");
    }
  }
}

// ==================== CATATAN SEMENTARA UANG KELUAR & CICILAN ====================
function setTempFilter(mode) {
  activeTempFilter = mode === "all" ? "all" : "open";
  document.getElementById("tempTabOpenDesktop")?.classList.toggle("active", activeTempFilter === "open");
  document.getElementById("tempTabAllDesktop")?.classList.toggle("active", activeTempFilter === "all");
  renderTempExpenses();
}

function onTempDesktopFilterChange() {
  renderTempExpenses();
}

function openTempTxModal() {
  document.getElementById("tempTxForm").reset();
  document.getElementById("tempEditId").value = "";
  document.getElementById("tempDate").value = getTodayIsoDate();
  document.getElementById("tempModalTitle").textContent = "Catat Pengeluaran Sementara";
  document.getElementById("tempSubmitBtn").textContent = "Simpan Catatan Sementara";
  document.getElementById("tempTxModal").classList.remove("hidden");
  document.getElementById("tempDesc").focus();
}

function openEditTempTxModal(id) {
  const target = tempExpenses.find((item) => String(item.id) === String(id));
  if (!target) return;

  document.getElementById("tempTxForm").reset();
  document.getElementById("tempEditId").value = target.id;
  document.getElementById("tempDesc").value = target.description || "";
  document.getElementById("tempCategory").value = target.category || "";
  document.getElementById("tempAmount").value = formatInputRupiah(target.amount);
  document.getElementById("tempDate").value = target.initial_date || getTodayIsoDate();
  document.getElementById("tempModalTitle").textContent = "Edit Catatan Sementara";
  document.getElementById("tempSubmitBtn").textContent = "Simpan Perubahan";
  document.getElementById("tempTxModal").classList.remove("hidden");
  document.getElementById("tempDesc").focus();
}

function closeTempTxModal() {
  document.getElementById("tempTxModal")?.classList.add("hidden");
}

document.getElementById("tempTxForm")?.addEventListener("submit", async function (e) {
  e.preventDefault();
  if (!currentAccount) return;

  const editId = document.getElementById("tempEditId").value.trim();
  const description = document.getElementById("tempDesc").value.trim();
  const category = document.getElementById("tempCategory").value.trim();
  const amount = parseRupiahInput(document.getElementById("tempAmount").value);
  const initial_date = document.getElementById("tempDate").value || getTodayIsoDate();

  if (!description || !amount || amount <= 0) {
    showToast("Pastikan keterangan dan nominal catatan sementara sudah diisi.");
    return;
  }

  if (editId) {
    const idx = tempExpenses.findIndex((item) => String(item.id) === editId);
    if (idx === -1) return;

    const alreadyPaid = getPaidTotal(tempExpenses[idx]);
    if (amount < alreadyPaid) {
      showToast(`Nominal catatan tidak boleh lebih kecil dari yang sudah dibayar (${formatRupiah(alreadyPaid)}).`);
      return;
    }

    const updatedItem = {
      ...tempExpenses[idx],
      user_id: currentAccount.id,
      description,
      category,
      amount,
      initial_date,
      updated_at: new Date().toISOString()
    };
    const nextStatus = computeStatusForTemp(updatedItem);
    updatedItem.status = nextStatus.status;
    updatedItem.settled_date = nextStatus.settled_date;

    tempExpenses[idx] = updatedItem;
    saveTempExpensesLocal();
    enqueueSyncOperation({ action: "upsert_temp_expense", temp_expense: tempExpenses[idx] });
    renderTempExpenses();
    closeTempTxModal();
    showToast("Catatan sementara diperbarui.");
    if (getSheetUrl() && currentAccount.mode === "sheet") await flushSyncQueue(false);
    return;
  }

  const newTemp = {
    id: "tmp_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
    user_id: currentAccount.id,
    description,
    category,
    amount,
    initial_date,
    status: "open",
    settled_date: "",
    moved_tx_id: "",
    payments: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  tempExpenses.unshift(newTemp);
  saveTempExpensesLocal();
  enqueueSyncOperation({ action: "upsert_temp_expense", temp_expense: newTemp });
  renderTempExpenses();
  closeTempTxModal();
  showToast("Tercatat di Catatan Sementara (saldo kas utama belum berkurang).");
  if (getSheetUrl() && currentAccount.mode === "sheet") await flushSyncQueue(false);
});

// ==================== MODAL PENYELESAIAN / CICILAN ====================
function openSettleTempModal(id) {
  const target = tempExpenses.find((item) => String(item.id) === String(id));
  if (!target) return;
  const remaining = getRemaining(target);
  if (remaining <= 0) return;

  isSubmittingSettle = false;
  document.getElementById("settleTempForm").reset();
  document.getElementById("settleTempId").value = target.id;

  const totalAmount = Math.max(0, Number(target.amount) || 0);
  const paidTotal = getPaidTotal(target);
  const pct = totalAmount > 0 ? Math.min(100, Math.round((paidTotal / totalAmount) * 100)) : 0;

  document.getElementById("settleTempInfo").innerHTML = `
    <div class="settle-hero-title">${escapeHtml(target.description)}</div>
    <div class="settle-hero-stats">
      <div class="settle-hero-stat">
        <span>Total</span>
        <strong>${formatRupiah(totalAmount)}</strong>
      </div>
      <div class="settle-hero-stat">
        <span>Dibayar</span>
        <strong>${formatRupiah(paidTotal)}</strong>
      </div>
      <div class="settle-hero-stat sisa">
        <span>Sisa</span>
        <strong>${formatRupiah(remaining)}</strong>
      </div>
    </div>
    <div class="settle-hero-progress">
      <div class="settle-hero-progress-fill" style="width:${pct}%"></div>
    </div>
  `;

  settleAmountMode = "full";
  document.getElementById("settleModeFull")?.classList.add("active");
  document.getElementById("settleModePartial")?.classList.remove("active");
  document.getElementById("settlePartialAmountBox")?.classList.add("hidden");

  const amountInput = document.getElementById("settlePartialAmountInput");
  if (amountInput) amountInput.value = formatInputRupiah(remaining);

  const modeDirectRadio = document.querySelector('input[name="settleMode"][value="direct_paid"]');
  if (modeDirectRadio) modeDirectRadio.checked = true;

  document.getElementById("settleDateInput").value = "";
  updateSettlePreviewUI();
  document.getElementById("settleTempModal").classList.remove("hidden");
}

function closeSettleTempModal() {
  isSubmittingSettle = false;
  document.getElementById("settleTempModal")?.classList.add("hidden");
}

function setSettleAmountMode(mode) {
  settleAmountMode = mode === "partial" ? "partial" : "full";
  const isPartial = settleAmountMode === "partial";
  document.getElementById("settleModeFull")?.classList.toggle("active", !isPartial);
  document.getElementById("settleModePartial")?.classList.toggle("active", isPartial);
  document.getElementById("settlePartialAmountBox")?.classList.toggle("hidden", !isPartial);

  const id = document.getElementById("settleTempId").value;
  const target = tempExpenses.find((item) => String(item.id) === String(id));
  const remaining = target ? getRemaining(target) : 0;
  const amountInput = document.getElementById("settlePartialAmountInput");

  if (!isPartial && amountInput) {
    amountInput.value = formatInputRupiah(remaining);
  } else if (isPartial && amountInput) {
    const currentVal = parseRupiahInput(amountInput.value);
    if (!currentVal || currentVal >= remaining) {
      amountInput.value = "";
    }
    amountInput.focus();
  }

  updateSettlePreviewUI();
}

function applySettlePercent(pct) {
  const id = document.getElementById("settleTempId").value;
  const target = tempExpenses.find((item) => String(item.id) === String(id));
  if (!target) return;
  const remaining = getRemaining(target);
  const calc = Math.round((remaining * Number(pct)) / 100);
  const amountInput = document.getElementById("settlePartialAmountInput");
  if (amountInput) {
    amountInput.value = formatInputRupiah(Math.max(1, Math.min(remaining, calc)));
  }
  if (settleAmountMode !== "partial") {
    settleAmountMode = "partial";
    document.getElementById("settleModeFull")?.classList.remove("active");
    document.getElementById("settleModePartial")?.classList.add("active");
    document.getElementById("settlePartialAmountBox")?.classList.remove("hidden");
  }
  updateSettlePreviewUI();
}

function onSettleAmountInput(inputEl) {
  onAmountCurrencyInput(inputEl);
  updateSettlePreviewUI();
}

function onSettleModeChange() {
  updateSettlePreviewUI();
}

function updateSettlePreviewUI() {
  const id = document.getElementById("settleTempId").value;
  const target = tempExpenses.find((item) => String(item.id) === String(id));
  if (!target) return;

  const remaining = getRemaining(target);
  const mode = document.querySelector('input[name="settleMode"]:checked')?.value || "direct_paid";
  const isPartial = settleAmountMode === "partial";
  const rawInputAmount = parseRupiahInput(document.getElementById("settlePartialAmountInput")?.value);
  const payAmount = isPartial ? rawInputAmount : remaining;

  const errorEl = document.getElementById("settleAmountError");
  const btnEl = document.getElementById("settleSubmitBtn");
  const labelEl = document.getElementById("settleDateLabel");
  const hintEl = document.getElementById("settleDateHint");
  const afterSisaEl = document.getElementById("settlePreviewSisa");
  const afterSaldoEl = document.getElementById("settlePreviewSaldo");

  let isInvalid = false;
  if (payAmount <= 0) {
    isInvalid = isPartial;
    if (errorEl) {
      errorEl.textContent = isPartial ? "Masukkan nominal cicilan lebih dari Rp 0." : "";
      errorEl.classList.toggle("hidden", !isPartial);
    }
  } else if (payAmount > remaining) {
    isInvalid = true;
    if (errorEl) {
      errorEl.textContent = `Nominal tidak boleh melebihi sisa tagihan (${formatRupiah(remaining)}).`;
      errorEl.classList.remove("hidden");
    }
  } else {
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.classList.add("hidden");
    }
  }

  const nextRemaining = Math.max(0, remaining - (payAmount > 0 && payAmount <= remaining ? payAmount : 0));
  if (afterSisaEl) {
    afterSisaEl.textContent = `${formatRupiah(remaining)} → ${formatRupiah(nextRemaining)}`;
  }

  if (afterSaldoEl) {
    if (mode === "move_to_out" && payAmount > 0 && payAmount <= remaining) {
      const curSaldo = getCurrentCashBalance();
      afterSaldoEl.textContent = `${formatRupiah(curSaldo)} → ${formatRupiah(curSaldo - payAmount)}`;
      afterSaldoEl.className = "settle-preview-val out";
    } else {
      afterSaldoEl.textContent = "Tetap";
      afterSaldoEl.className = "settle-preview-val";
    }
  }

  if (mode === "move_to_out") {
    const defaultDate = isPartial ? getTodayIsoDate() : (target.initial_date || getTodayIsoDate());
    if (labelEl) labelEl.textContent = "Tanggal Uang Keluar (Opsional)";
    if (hintEl) {
      hintEl.textContent = isPartial
        ? `Jika kosong, otomatis memakai hari ini (${formatDisplayDate(defaultDate)}).`
        : `Jika kosong, otomatis memakai tanggal catatan awal (${formatDisplayDate(defaultDate)}).`;
    }
  } else {
    const today = getTodayIsoDate();
    if (labelEl) labelEl.textContent = "Tanggal Pelunasan (Opsional)";
    if (hintEl) hintEl.textContent = `Jika kosong, otomatis memakai hari ini (${formatDisplayDate(today)}).`;
  }

  if (btnEl) {
    btnEl.disabled = isInvalid || isSubmittingSettle || payAmount <= 0;
    const isFullPayNow = !isPartial || payAmount === remaining;
    if (mode === "move_to_out") {
      btnEl.textContent = isFullPayNow
        ? `Pindahkan ${formatRupiah(payAmount > 0 ? payAmount : remaining)}`
        : `Pindahkan Cicilan ${formatRupiah(payAmount)}`;
      btnEl.className = "modal-submit settle-btn move";
    } else {
      btnEl.textContent = isFullPayNow
        ? `Lunasi ${formatRupiah(payAmount > 0 ? payAmount : remaining)}`
        : `Bayar Cicilan ${formatRupiah(payAmount)}`;
      btnEl.className = "modal-submit settle-btn direct";
    }
  }
}

document.getElementById("settleTempForm")?.addEventListener("submit", async function (e) {
  e.preventDefault();
  if (!currentAccount || isSubmittingSettle) return;

  const id = document.getElementById("settleTempId").value.trim();
  const idx = tempExpenses.findIndex((item) => String(item.id) === id);
  if (idx === -1) return;

  const target = tempExpenses[idx];
  const remaining = getRemaining(target);
  const mode = document.querySelector('input[name="settleMode"]:checked')?.value || "direct_paid";
  const isPartial = settleAmountMode === "partial";
  const payAmount = isPartial
    ? parseRupiahInput(document.getElementById("settlePartialAmountInput")?.value)
    : remaining;

  if (!payAmount || payAmount <= 0 || payAmount > remaining) {
    showToast("Nominal cicilan tidak valid.");
    return;
  }

  const pickedDate = String(document.getElementById("settleDateInput").value || "").trim();
  const finalDate =
    pickedDate ||
    (mode === "move_to_out" && !isPartial ? (target.initial_date || getTodayIsoDate()) : getTodayIsoDate());

  // Kunci tombol agar tidak terkirim dua kali
  isSubmittingSettle = true;
  const submitBtn = document.getElementById("settleSubmitBtn");
  if (submitBtn) submitBtn.disabled = true;

  try {
    const payId = "pay_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
    const txId = mode === "move_to_out" ? "tx_" + payId : "";
    const existingPayments = getItemPayments(target);
    const activeCount = existingPayments.filter((p) => p && !p.void).length;
    const isFullSettlement = payAmount === remaining && activeCount === 0;

    const newPayment = {
      id: payId,
      date: finalDate,
      amount: payAmount,
      mode,
      tx_id: txId,
      created_at: new Date().toISOString(),
      void: false
    };

    const nextPayments = [...existingPayments, newPayment];
    const nextItem = {
      ...target,
      user_id: currentAccount.id,
      payments: nextPayments,
      updated_at: new Date().toISOString()
    };

    const nextStatus = computeStatusForTemp(nextItem);
    nextItem.status = nextStatus.status;
    nextItem.settled_date = nextStatus.settled_date;

    if (mode === "move_to_out") {
      const txDesc = isFullSettlement
        ? target.description
        : `${target.description} (Cicilan ke-${activeCount + 1})`;
      const newOutTx = {
        id: txId,
        user_id: currentAccount.id,
        type: "out",
        description: txDesc,
        category: target.category || "Tanggungan Madrasah",
        amount: payAmount,
        tx_date: finalDate,
        created_at: new Date().toISOString()
      };
      nextItem.moved_tx_id = nextItem.moved_tx_id || txId;

      transactions.unshift(newOutTx);
      saveTransactionsLocal();
      enqueueSyncOperation({ action: "add_transaction", transaction: newOutTx });
    }

    tempExpenses[idx] = nextItem;
    saveTempExpensesLocal();
    enqueueSyncOperation({ action: "upsert_temp_expense", temp_expense: nextItem });

    renderAll();
    closeSettleTempModal();

    if (nextItem.status === "open") {
      showToast(
        mode === "move_to_out"
          ? `Cicilan ${formatRupiah(payAmount)} dipindah ke Uang Keluar. Sisa ${formatRupiah(remaining - payAmount)}.`
          : `Cicilan ${formatRupiah(payAmount)} dicatat (Lunas Langsung). Sisa ${formatRupiah(remaining - payAmount)}.`
      );
    } else {
      showToast(
        mode === "move_to_out"
          ? `Catatan lunas & dipindah ke Uang Keluar (tgl ${formatShortDate(finalDate)}).`
          : `Catatan sementara lunas (tgl ${formatShortDate(finalDate)}).`
      );
    }

    if (getSheetUrl() && currentAccount.mode === "sheet") {
      await flushSyncQueue(false);
    }
  } finally {
    isSubmittingSettle = false;
  }
});

async function voidTempPayment(tempId, payId) {
  if (!currentAccount) return;
  const idx = tempExpenses.findIndex((item) => String(item.id) === String(tempId));
  if (idx === -1) return;

  const target = tempExpenses[idx];
  const payments = getItemPayments(target);
  const pIdx = payments.findIndex((p) => String(p.id) === String(payId));
  if (pIdx === -1 || payments[pIdx].void) return;

  const payment = payments[pIdx];
  const confirmText =
    payment.mode === "move_to_out"
      ? `Batalkan cicilan ${formatRupiah(payment.amount)}? Transaksi Uang Keluar terkait juga akan dihapus.`
      : `Batalkan cicilan ${formatRupiah(payment.amount)}?`;
  if (!confirm(confirmText)) return;

  const updatedPayments = payments.map((p, i) => (i === pIdx ? { ...p, void: true } : p));
  const nextItem = {
    ...target,
    user_id: currentAccount.id,
    payments: updatedPayments,
    updated_at: new Date().toISOString()
  };

  const nextStatus = computeStatusForTemp(nextItem);
  nextItem.status = nextStatus.status;
  nextItem.settled_date = nextStatus.settled_date;

  if (payment.mode === "move_to_out" && payment.tx_id) {
    transactions = transactions.filter((t) => String(t.id) !== String(payment.tx_id));
    saveTransactionsLocal();
    enqueueSyncOperation({
      action: "delete_transaction",
      id: payment.tx_id,
      user_id: currentAccount.id
    });
  }

  tempExpenses[idx] = nextItem;
  saveTempExpensesLocal();
  enqueueSyncOperation({ action: "upsert_temp_expense", temp_expense: nextItem });

  renderAll();
  showToast("Cicilan dibatalkan & sisa tagihan diperbarui.");

  if (getSheetUrl() && currentAccount.mode === "sheet") {
    await flushSyncQueue(false);
  }
}

async function deleteTempTx(id) {
  const target = tempExpenses.find((item) => String(item.id) === String(id));
  const hasMovedPayments = target && getActivePayments(target).some((p) => p.mode === "move_to_out");
  const msg = hasMovedPayments
    ? "Hapus catatan sementara ini?\n\nPeringatan: Transaksi Uang Keluar yang sudah dibuat dari cicilan catatan ini tetap ada di Riwayat Transaksi."
    : "Hapus catatan sementara ini?";
  if (!confirm(msg)) return;

  tempExpenses = tempExpenses.filter((item) => String(item.id) !== String(id));
  expandedTempHistoryIds.delete(String(id));
  saveTempExpensesLocal();
  enqueueSyncOperation({
    action: "delete_temp_expense",
    id,
    user_id: currentAccount?.id || ""
  });
  renderTempExpenses();
  showToast("Catatan sementara dihapus.");
  if (getSheetUrl() && currentAccount?.mode === "sheet") await flushSyncQueue(false);
}

// ==================== MOBILE INLINE FEED ====================
function setMobileInlineFilter(mode) {
  mobileInlineFilter = mode;
  document.getElementById("mobInlineTabAll")?.classList.toggle("active", mode === "all");
  document.getElementById("mobInlineTabIn")?.classList.toggle("active", mode === "in");
  document.getElementById("mobInlineTabOut")?.classList.toggle("active", mode === "out");
  document.getElementById("mobInlineTabTemp")?.classList.toggle("active", mode === "temp");
  renderMobileInlineFeed();
}

function handleMobileNav(target) {
  setMobileNavActive(target);
  if (target === "home") {
    closeMobileHistoryOverlay();
    closeMobileTempOverlay();
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else if (target === "history") {
    closeMobileTempOverlay();
    openMobileHistoryOverlay();
  } else if (target === "temp") {
    closeMobileHistoryOverlay();
    openMobileTempOverlay();
  } else if (target === "export") {
    if (typeof exportToExcel === "function") exportToExcel();
  } else if (target === "sheet") {
    openSheetConfigModal();
  }
}

function renderMobileInlineFeed() {
  const previewListEl = document.getElementById("mobileTempPreviewList");
  const inlineTxEl = document.getElementById("mobileInlineTxList");
  const inlineTempEl = document.getElementById("mobileInlineTempList");
  const tempSubCountEl = document.getElementById("mobileTempSubCount");

  const openTemps = tempExpenses.filter((item) => getRemaining(item) > 0);
  if (tempSubCountEl) tempSubCountEl.textContent = `(${openTemps.length})`;

  if (previewListEl) {
    previewListEl.innerHTML = openTemps
      .slice(0, 2)
      .map(
        (item) =>
          `<li><span>• ${escapeHtml(item.description)}</span><strong>${formatRupiah(getRemaining(item))}</strong></li>`
      )
      .join("");
  }

  if (inlineTxEl) {
    if (mobileInlineFilter === "temp") {
      const items = tempExpenses.slice(0, 5);
      inlineTxEl.innerHTML = items.length
        ? items
            .map((item) => {
              const rem = getRemaining(item);
              const isOpen = rem > 0;
              const activeCount = getActivePayments(item).length;
              const pillText = isOpen ? (activeCount > 0 ? `Dicicil ${activeCount}×` : "Pending") : "Lunas";
              return `
              <div class="mob-feed-item" onclick="openMobileTempOverlay()">
                <div class="mob-feed-left">
                  <div class="mob-feed-icon temp">⏳</div>
                  <div class="mob-feed-info">
                    <div class="mob-feed-title">${escapeHtml(item.description)}</div>
                    <div class="mob-feed-sub">
                      <span>Sementara</span>
                      <span class="mob-feed-cat pending">${pillText}</span>
                    </div>
                  </div>
                </div>
                <div class="mob-feed-right">
                  <div class="mob-feed-amount temp">− ${formatRupiah(isOpen ? rem : item.amount)}</div>
                  <div class="mob-feed-date">${escapeHtml(formatDisplayDate(item.initial_date))}</div>
                </div>
              </div>`;
            })
            .join("")
        : '<div class="empty-state compact-empty">Belum ada catatan sementara.</div>';
    } else {
      const list = transactions
        .filter((t) => mobileInlineFilter === "all" || t.type === mobileInlineFilter)
        .slice(0, 4);
      inlineTxEl.innerHTML = list.length
        ? list
            .map((t) => {
              const isIn = t.type === "in";
              return `
              <div class="mob-feed-item" onclick="openEditTxModal('${escapeHtml(t.id)}')">
                <div class="mob-feed-left">
                  <div class="mob-feed-icon ${t.type}">${isIn ? "↗" : "↘"}</div>
                  <div class="mob-feed-info">
                    <div class="mob-feed-title">${escapeHtml(t.description)}</div>
                    <div class="mob-feed-sub">
                      <span>${isIn ? "Masuk" : "Keluar"}</span>
                      ${t.category ? `<span class="mob-feed-cat">${escapeHtml(t.category)}</span>` : ""}
                    </div>
                  </div>
                </div>
                <div class="mob-feed-right">
                  <div class="mob-feed-amount ${t.type}">${isIn ? "+" : "−"} ${formatRupiah(t.amount)}</div>
                  <div class="mob-feed-date">${escapeHtml(formatDisplayDate(t.tx_date))}</div>
                </div>
              </div>`;
            })
            .join("")
        : '<div class="empty-state compact-empty">Belum ada transaksi tercatat.</div>';
    }
  }

  if (inlineTempEl) {
    const recentOpen = openTemps.slice(0, 3);
    inlineTempEl.innerHTML = recentOpen.length
      ? recentOpen
          .map((item) => {
            const rem = getRemaining(item);
            const activeCount = getActivePayments(item).length;
            return `
            <div class="mob-feed-item" onclick="openSettleTempModal('${escapeHtml(item.id)}')">
              <div class="mob-feed-left">
                <div class="mob-feed-icon temp">🧾</div>
                <div class="mob-feed-info">
                  <div class="mob-feed-title">${escapeHtml(item.description)}</div>
                  <div class="mob-feed-sub">
                    <span>Sementara</span>
                    <span class="mob-feed-cat pending">${activeCount > 0 ? `Dicicil ${activeCount}×` : "Pending"}</span>
                  </div>
                </div>
              </div>
              <div class="mob-feed-right">
                <div class="mob-feed-amount temp">− ${formatRupiah(rem)}</div>
                <div class="mob-feed-date">${escapeHtml(formatDisplayDate(item.initial_date))}</div>
              </div>
            </div>`;
          })
          .join("")
      : '<div class="empty-state compact-empty">Tidak ada catatan sementara yang pending.</div>';
  }
}

function renderTempExpenses() {
  const openItems = tempExpenses.filter((item) => getRemaining(item) > 0);
  const openTotal = openItems.reduce((sum, item) => sum + getRemaining(item), 0);

  const amountDesktop = document.getElementById("tempTotalDisplayDesktop");
  const badgeDesktop = document.getElementById("tempActiveCountBadgeDesktop");
  const listDesktop = document.getElementById("tempTxListContainerDesktop");
  if (amountDesktop) amountDesktop.textContent = formatRupiah(openTotal);
  if (badgeDesktop) badgeDesktop.textContent = `${openItems.length} belum lunas`;

  const amountMobile = document.getElementById("tempTotalDisplayMobile");
  const badgeMobile = document.getElementById("tempActiveCountBadgeMobile");
  const allBadgeMobile = document.getElementById("mobileTempAllBadge");
  if (amountMobile) amountMobile.textContent = formatRupiah(openTotal);
  if (badgeMobile) badgeMobile.textContent = `${openItems.length} belum lunas`;
  if (allBadgeMobile) allBadgeMobile.textContent = `${tempExpenses.length} catatan`;

  if (listDesktop) {
    const qDesktop = String(document.getElementById("tempSearchInputDesktop")?.value || "")
      .trim()
      .toLowerCase();
    let visibleItems = activeTempFilter === "all" ? tempExpenses : openItems;
    if (qDesktop) {
      visibleItems = visibleItems.filter((item) => {
        const hay = [item.description || "", item.category || "", item.initial_date || "", formatDisplayDate(item.initial_date)]
          .join(" ")
          .toLowerCase();
        return hay.includes(qDesktop);
      });
    }

    if (!visibleItems.length) {
      listDesktop.innerHTML =
        activeTempFilter === "all"
          ? '<div class="empty-state compact-empty">Belum ada catatan sementara.</div>'
          : '<div class="empty-state compact-empty">Tidak ada catatan sementara yang belum lunas.</div>';
    } else {
      listDesktop.innerHTML = visibleItems.map(buildTempItemCardHtml).join("");
    }
  }

  renderMobileTempOverlay();
  renderMobileInlineFeed();
}

// ==================== SYNC & RECONCILE ====================
async function handleManualRefresh() {
  if (syncQueue.length > 0 && getSheetUrl() && currentAccount?.mode === "sheet") {
    await flushSyncQueue(false);
  }
  await syncWithSheet(true);
}

function reconcileWithPendingQueue(remoteList) {
  if (!syncQueue.length) return remoteList;

  const map = new Map();
  (remoteList || []).forEach((tx) => {
    if (tx && tx.id) map.set(String(tx.id), tx);
  });

  syncQueue.forEach((op) => {
    if (op.action === "clear_transactions") {
      map.clear();
    } else if (op.action === "add_transaction" || op.action === "update_transaction") {
      if (op.transaction?.id) {
        map.set(String(op.transaction.id), op.transaction);
      }
    } else if (op.action === "delete_transaction" && op.id) {
      map.delete(String(op.id));
    }
  });

  return Array.from(map.values()).sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || ""))
  );
}

function reconcileTempExpensesWithQueue(remoteList) {
  const map = new Map();
  (remoteList || []).forEach((item) => {
    if (item && item.id) map.set(String(item.id), item);
  });

  syncQueue.forEach((op) => {
    if (op.action === "upsert_temp_expense" && op.temp_expense?.id) {
      map.set(String(op.temp_expense.id), op.temp_expense);
    } else if (op.action === "delete_temp_expense" && op.id) {
      map.delete(String(op.id));
    }
  });

  return Array.from(map.values()).sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || ""))
  );
}

async function syncWithSheet(showMsg = true) {
  if (!currentAccount) return;
  if (!getSheetUrl() || currentAccount.mode !== "sheet") {
    renderAll();
    if (showMsg) showToast("Mode lokal aktif (belum terhubung Sheet).");
    return;
  }

  if (syncQueue.length > 0 && navigator.onLine) {
    await flushSyncQueue(false);
  }

  const btn = document.getElementById("btnSyncNow");
  if (btn) btn.disabled = true;

  try {
    const res = await callSheetApi({
      action: "get_transactions",
      user_id: currentAccount.id
    });
    transactions = reconcileWithPendingQueue(res.transactions || []);
    saveTransactionsLocal();

    tempExpenses = reconcileTempExpensesWithQueue(res.temp_expenses || []);
    saveTempExpensesLocal();

    if (typeof reconcileWaTemplatesFromRemote === "function") {
      const templateUpdated = reconcileWaTemplatesFromRemote(
        res.wa_templates,
        res.wa_templates_updated_at
      );
      if (
        templateUpdated &&
        !document.getElementById("waModal")?.classList.contains("hidden") &&
        typeof refreshWaPreview === "function"
      ) {
        refreshWaPreview();
      }
    }

    renderAll();
    if (showMsg) {
      if (syncQueue.length > 0) {
        showToast(`Data diperbarui (${syncQueue.length} antrean masih menunggu).`);
      } else {
        showToast("Data & template WA berhasil di-refresh dari Google Sheets.");
      }
    }
  } catch (err) {
    if (showMsg) showToast("Gagal refresh: " + err.message);
  } finally {
    if (btn) btn.disabled = false;
    renderQueueBadge();
  }
}

// ==================== FILTER & RENDER RIWAYAT UTAMA ====================
function setFilter(filter) {
  activeFilter = filter;
  document.getElementById("tabAll").classList.toggle("active", filter === "all");
  document.getElementById("tabIn").classList.toggle("active", filter === "in");
  document.getElementById("tabOut").classList.toggle("active", filter === "out");
  renderTransactions();
}

function onSearchOrMonthChange() {
  const searchEl = document.getElementById("txSearchInput");
  const monthEl = document.getElementById("txMonthFilter");
  const startEl = document.getElementById("txStartDateFilter");
  const endEl = document.getElementById("txEndDateFilter");

  searchQuery = String(searchEl?.value || "").trim().toLowerCase();
  activeMonthFilter = monthEl?.value || "all";
  activeStartDateFilter = String(startEl?.value || "").trim();
  activeEndDateFilter = String(endEl?.value || "").trim();

  document.getElementById("btnClearSearch")?.classList.toggle("hidden", !searchQuery);
  renderTransactions();
}

function clearSearchInput() {
  const searchEl = document.getElementById("txSearchInput");
  if (searchEl) searchEl.value = "";
  onSearchOrMonthChange();
  searchEl?.focus();
}

function resetHistoryFilters() {
  activeFilter = "all";
  searchQuery = "";
  activeMonthFilter = "all";
  activeStartDateFilter = "";
  activeEndDateFilter = "";

  document.getElementById("tabAll").classList.add("active");
  document.getElementById("tabIn").classList.remove("active");
  document.getElementById("tabOut").classList.remove("active");

  const searchEl = document.getElementById("txSearchInput");
  const monthEl = document.getElementById("txMonthFilter");
  const startEl = document.getElementById("txStartDateFilter");
  const endEl = document.getElementById("txEndDateFilter");
  if (searchEl) searchEl.value = "";
  if (monthEl) monthEl.value = "all";
  if (startEl) startEl.value = "";
  if (endEl) endEl.value = "";

  document.getElementById("btnClearSearch")?.classList.add("hidden");
  renderTransactions();
}

function refreshMonthFilterOptions() {
  const selectEl = document.getElementById("txMonthFilter");
  if (!selectEl) return;

  const uniqueMonths = Array.from(
    new Set(
      transactions
        .map((t) => getMonthGroupKey(t.tx_date))
        .filter((k) => /^\d{4}-\d{2}$/.test(k))
    )
  ).sort((a, b) => b.localeCompare(a));

  if (activeMonthFilter !== "all" && !uniqueMonths.includes(activeMonthFilter)) {
    activeMonthFilter = "all";
  }

  const optionsHtml = [
    '<option value="all">Semua Bulan</option>',
    ...uniqueMonths.map(
      (ym) => `<option value="${ym}">${escapeHtml(formatMonthOptionLabel(ym))}</option>`
    )
  ];
  selectEl.innerHTML = optionsHtml.join("");
  selectEl.value = activeMonthFilter;
}

function buildActiveFilterCaption() {
  const parts = [];
  if (activeMonthFilter !== "all") {
    parts.push(`Bulan ${formatMonthOptionLabel(activeMonthFilter)}`);
  }
  if (activeStartDateFilter || activeEndDateFilter) {
    parts.push(`Rentang ${activeStartDateFilter || "..."} s.d. ${activeEndDateFilter || "..."}`);
  }
  if (activeFilter === "in") {
    parts.push("Transaksi Masuk");
  } else if (activeFilter === "out") {
    parts.push("Transaksi Keluar");
  }
  if (searchQuery) {
    parts.push(`Kata kunci "${searchQuery}"`);
  }
  return parts.length > 0 ? `Ringkasan: ${parts.join(" • ")}` : "Ringkasan Semua Data";
}

function renderFilterSummary(filteredList, hasAnyFilter) {
  const box = document.getElementById("filterSummaryBar");
  const labelEl = document.getElementById("filterSummaryLabel");
  const inEl = document.getElementById("filterSumIn");
  const outEl = document.getElementById("filterSumOut");
  const netEl = document.getElementById("filterSumNet");

  if (!box || !inEl || !outEl || !netEl) return;

  if (!hasAnyFilter) {
    box.classList.add("hidden");
    return;
  }

  let sumIn = 0;
  let sumOut = 0;
  filteredList.forEach((t) => {
    const amt = Number(t.amount) || 0;
    if (t.type === "in") sumIn += amt;
    else if (t.type === "out") sumOut += amt;
  });

  if (labelEl) {
    labelEl.textContent = buildActiveFilterCaption();
  }
  inEl.textContent = formatRupiah(sumIn);
  outEl.textContent = formatRupiah(sumOut);
  netEl.textContent = formatRupiah(sumIn - sumOut);
  box.classList.remove("hidden");
}

function renderSummary() {
  const totalIn = transactions
    .filter((t) => t.type === "in")
    .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  const totalOut = transactions
    .filter((t) => t.type === "out")
    .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

  document.getElementById("totalInDisplay").textContent = formatRupiah(totalIn);
  document.getElementById("totalOutDisplay").textContent = formatRupiah(totalOut);
  document.getElementById("balanceDisplay").textContent = formatRupiah(totalIn - totalOut);
}

function renderTransactions() {
  refreshMonthFilterOptions();

  const container = document.getElementById("txListContainer");
  const badge = document.getElementById("txCountBadge");
  const mobileBadge = document.getElementById("mobileTxTotalBadge");
  const resetBtn = document.getElementById("btnResetAllFilters");

  if (mobileBadge) {
    mobileBadge.textContent = `${transactions.length} transaksi`;
  }

  const hasAnyFilter =
    activeFilter !== "all" ||
    Boolean(searchQuery) ||
    activeMonthFilter !== "all" ||
    Boolean(activeStartDateFilter) ||
    Boolean(activeEndDateFilter);
  resetBtn?.classList.toggle("hidden", !hasAnyFilter);

  const filtered = transactions.filter((t) => {
    if (activeFilter !== "all" && t.type !== activeFilter) return false;
    if (activeMonthFilter !== "all" && getMonthGroupKey(t.tx_date) !== activeMonthFilter) {
      return false;
    }
    const txDateClean = String(t.tx_date || "").slice(0, 10);
    if (activeStartDateFilter && txDateClean && txDateClean < activeStartDateFilter) {
      return false;
    }
    if (activeEndDateFilter && txDateClean && txDateClean > activeEndDateFilter) {
      return false;
    }
    if (searchQuery) {
      const haystack = [
        t.description || "",
        t.category || "",
        t.tx_date || "",
        formatDisplayDate(t.tx_date),
        formatShortDate(t.tx_date),
        String(t.amount || "")
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchQuery)) return false;
    }
    return true;
  });

  renderFilterSummary(filtered, hasAnyFilter);

  badge.textContent = hasAnyFilter
    ? `${filtered.length} / ${transactions.length} transaksi`
    : `${filtered.length} transaksi`;

  if (filtered.length === 0) {
    container.innerHTML = hasAnyFilter
      ? '<div class="empty-state">Tidak ada transaksi yang cocok dengan filter/pencarian.</div>'
      : '<div class="empty-state">Belum ada transaksi tercatat.</div>';
    return;
  }

  container.innerHTML = filtered
    .map((t) => {
      const isIn = t.type === "in";
      const sign = isIn ? "+" : "−";
      const metaParts = [formatDisplayDate(t.tx_date)];
      if (t.category) metaParts.push(t.category);
      const isLinked = isTxLinkedToInstallment(t.id);

      return `
        <div class="tx-item">
          <div class="tx-left">
            <div class="${t.type}">${sign}</div>
            <div class="tx-info">
              <div class="tx-desc">${escapeHtml(t.description)}</div>
              <div class="tx-meta">${escapeHtml(metaParts.join(" • "))}${isLinked ? ' • <span class="tx-linked-pill">Cicilan</span>' : ""}</div>
            </div>
          </div>
          <div class="tx-right">
            <div class="${t.type}">${sign} ${formatRupiah(t.amount)}</div>
            <div class="tx-actions">
              <button type="button" class="btn-edit-tx" onclick="openEditTxModal('${escapeHtml(t.id)}')">Edit</button>
              ${
                isLinked
                  ? `<button type="button" class="btn-del-tx disabled-linked" onclick="deleteTx('${escapeHtml(t.id)}')" title="Batalkan dari riwayat cicilan">Terkunci</button>`
                  : `<button type="button" class="btn-del-tx" onclick="deleteTx('${escapeHtml(t.id)}')">Hapus</button>`
              }
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderAll() {
  renderSummary();
  renderTempExpenses();
  renderTransactions();
  renderMobileInlineFeed();
  if (typeof renderDesktopWaPreview === "function") {
    renderDesktopWaPreview();
  }
  renderQueueBadge();
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}

registerServiceWorker();
updateAuthSyncBadge();
try {
  const savedSession = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  if (savedSession && savedSession.id) {
    currentAccount = savedSession;
    enterDashboard();
  }
} catch {
  // Abaikan jika sesi rusak
}
