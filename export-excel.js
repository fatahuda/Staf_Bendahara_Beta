let activePeriodMode = "day";

function exportToExcel() {
  if (document.getElementById("exportModal")) {
    openExportModal();
    return;
  }
  exportExcelReport({ mode: "all", periodMode: "all_time" });
}

function syncExportModeRadios() {
  const selectEl = document.getElementById("exportModeSelect");
  const selectedVal = selectEl?.value || "all";
  const radio = document.querySelector(`input[name="exportMode"][value="${selectedVal}"]`);
  if (radio) radio.checked = true;
  onExportOptionChange();
}

function openExportModal() {
  document.getElementById("accountDropdown")?.classList.add("hidden");

  if (!transactions.length) {
    showToast("Belum ada transaksi untuk diekspor.");
    return;
  }

  const today = getTodayIsoDate();
  const currentMonth = today.slice(0, 7);

  const dates = transactions
    .map((t) => String(t.tx_date || "").slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();

  const earliestDate = dates[0] || today;
  const earliestMonth = earliestDate.slice(0, 7);

  const startDateEl = document.getElementById("expStartDate");
  const endDateEl = document.getElementById("expEndDate");
  const startMonthEl = document.getElementById("expStartMonth");
  const endMonthEl = document.getElementById("expEndMonth");

  if (startDateEl && !startDateEl.value) startDateEl.value = earliestDate;
  if (endDateEl && !endDateEl.value) endDateEl.value = today;
  if (startMonthEl && !startMonthEl.value) startMonthEl.value = earliestMonth;
  if (endMonthEl && !endMonthEl.value) endMonthEl.value = currentMonth;

  const modeSelect = document.getElementById("exportModeSelect");
  if (modeSelect) modeSelect.value = getSelectedExportMode();

  onExportOptionChange();
  document.getElementById("exportModal").classList.remove("hidden");
}

function closeExportModal() {
  document.getElementById("exportModal").classList.add("hidden");
}

function getSelectedExportMode() {
  const checked = document.querySelector('input[name="exportMode"]:checked');
  return checked ? checked.value : "all";
}

function onExportOptionChange() {
  const mode = getSelectedExportMode();
  const periodSection = document.getElementById("periodFilterSection");
  if (!periodSection) return;
  periodSection.classList.toggle("hidden", mode !== "range");
}

function setPeriodMode(mode) {
  activePeriodMode = mode;
  document.getElementById("periodTabDay")?.classList.toggle("active", mode === "day");
  document.getElementById("periodTabMonth")?.classList.toggle("active", mode === "month");
  document.getElementById("periodTabAllTime")?.classList.toggle("active", mode === "all_time");

  document.getElementById("dayRangeInputs")?.classList.toggle("hidden", mode !== "day");
  document.getElementById("monthRangeInputs")?.classList.toggle("hidden", mode !== "month");
}

document.getElementById("exportForm")?.addEventListener("submit", function (e) {
  e.preventDefault();
  const mode = getSelectedExportMode();

  const options = {
    mode,
    periodMode: activePeriodMode,
    startDate: document.getElementById("expStartDate")?.value || "",
    endDate: document.getElementById("expEndDate")?.value || "",
    startMonth: document.getElementById("expStartMonth")?.value || "",
    endMonth: document.getElementById("expEndMonth")?.value || ""
  };

  const success = exportExcelReport(options);
  if (success) {
    closeExportModal();
  }
});

function buildFilteredExportList(options) {
  const { mode, periodMode, startDate, endDate, startMonth, endMonth } = options;

  let list = [...transactions];
  let reportTitle = "LAPORAN BUKU KAS — SEMUA TRANSAKSI";
  let periodText = "Semua Periode";
  let fileTag = "Semua_Transaksi";

  if (mode === "in") {
    list = list.filter((t) => t.type === "in");
    reportTitle = "LAPORAN BUKU KAS — HANYA UANG MASUK";
    fileTag = "Uang_Masuk";
  } else if (mode === "out") {
    list = list.filter((t) => t.type === "out");
    reportTitle = "LAPORAN BUKU KAS — HANYA UANG KELUAR";
    fileTag = "Uang_Keluar";
  } else if (mode === "range") {
    reportTitle = "LAPORAN REKAP BUKU KAS PER PERIODE";

    if (periodMode === "day") {
      if (!startDate || !endDate) {
        showToast("Pilih tanggal mulai dan tanggal akhir terlebih dahulu.");
        return null;
      }
      if (startDate > endDate) {
        showToast("Tanggal mulai tidak boleh lebih besar dari tanggal akhir.");
        return null;
      }
      list = list.filter((t) => {
        const d = String(t.tx_date || "").slice(0, 10);
        return d >= startDate && d <= endDate;
      });
      periodText = `Periode Harian: ${formatShortDate(startDate)} s.d. ${formatShortDate(endDate)}`;
      fileTag = `Rekap_${startDate}_sd_${endDate}`;
    } else if (periodMode === "month") {
      if (!startMonth || !endMonth) {
        showToast("Pilih bulan mulai dan bulan akhir terlebih dahulu.");
        return null;
      }
      if (startMonth > endMonth) {
        showToast("Bulan mulai tidak boleh lebih besar dari bulan akhir.");
        return null;
      }
      list = list.filter((t) => {
        const ym = String(t.tx_date || "").slice(0, 7);
        return ym >= startMonth && ym <= endMonth;
      });
      periodText = `Periode Bulanan: ${formatMonthOptionLabel(startMonth)} s.d. ${formatMonthOptionLabel(endMonth)}`;
      fileTag = `Rekap_Bulan_${startMonth}_sd_${endMonth}`;
    } else {
      periodText = "Periode: Semua Waktu";
      fileTag = "Rekap_Semua_Periode";
    }
  }

  return { list, reportTitle, periodText, fileTag };
}

function getExcelCellStyles() {
  const thinBorder = {
    top: { style: "thin", color: { rgb: "CBD5E1" } },
    bottom: { style: "thin", color: { rgb: "CBD5E1" } },
    left: { style: "thin", color: { rgb: "CBD5E1" } },
    right: { style: "thin", color: { rgb: "CBD5E1" } }
  };

  return {
    title: {
      font: { name: "Calibri", sz: 14, bold: true, color: { rgb: "FFFFFF" } },
      fill: { fgColor: { rgb: "0F172A" } },
      alignment: { horizontal: "left", vertical: "center" }
    },
    metaLabel: {
      font: { name: "Calibri", sz: 10, bold: true, color: { rgb: "334155" } },
      fill: { fgColor: { rgb: "F1F5F9" } },
      alignment: { horizontal: "left", vertical: "center" },
      border: thinBorder
    },
    metaValue: {
      font: { name: "Calibri", sz: 10, color: { rgb: "0F172A" } },
      fill: { fgColor: { rgb: "FFFFFF" } },
      alignment: { horizontal: "left", vertical: "center" },
      border: thinBorder
    },
    tableHeader: {
      font: { name: "Calibri", sz: 11, bold: true, color: { rgb: "FFFFFF" } },
      fill: { fgColor: { rgb: "1E293B" } },
      alignment: { horizontal: "center", vertical: "center", wrapText: true },
      border: thinBorder
    },
    monthBanner: {
      font: { name: "Calibri", sz: 10, bold: true, color: { rgb: "1E3A8A" } },
      fill: { fgColor: { rgb: "DBEAFE" } },
      alignment: { horizontal: "left", vertical: "center" },
      border: thinBorder
    },
    textCenter: {
      font: { name: "Calibri", sz: 10, color: { rgb: "0F172A" } },
      alignment: { horizontal: "center", vertical: "center" },
      border: thinBorder
    },
    textLeft: {
      font: { name: "Calibri", sz: 10, color: { rgb: "0F172A" } },
      alignment: { horizontal: "left", vertical: "center", wrapText: true },
      border: thinBorder
    },
    typeIn: {
      font: { name: "Calibri", sz: 10, bold: true, color: { rgb: "15803D" } },
      alignment: { horizontal: "center", vertical: "center" },
      border: thinBorder
    },
    typeOut: {
      font: { name: "Calibri", sz: 10, bold: true, color: { rgb: "B91C1C" } },
      alignment: { horizontal: "center", vertical: "center" },
      border: thinBorder
    },
    moneyIn: {
      font: { name: "Calibri", sz: 10, color: { rgb: "15803D" } },
      alignment: { horizontal: "right", vertical: "center" },
      numFmt: '"Rp "#,##0',
      border: thinBorder
    },
    moneyOut: {
      font: { name: "Calibri", sz: 10, color: { rgb: "B91C1C" } },
      alignment: { horizontal: "right", vertical: "center" },
      numFmt: '"Rp "#,##0',
      border: thinBorder
    },
    moneyBalance: {
      font: { name: "Calibri", sz: 10, bold: true, color: { rgb: "0F172A" } },
      alignment: { horizontal: "right", vertical: "center" },
      numFmt: '"Rp "#,##0;-"Rp "#,##0;"Rp "0',
      border: thinBorder
    },
    totalLabel: {
      font: { name: "Calibri", sz: 11, bold: true, color: { rgb: "0F172A" } },
      fill: { fgColor: { rgb: "E2E8F0" } },
      alignment: { horizontal: "right", vertical: "center" },
      border: thinBorder
    },
    totalMoneyIn: {
      font: { name: "Calibri", sz: 11, bold: true, color: { rgb: "15803D" } },
      fill: { fgColor: { rgb: "DCFCE7" } },
      alignment: { horizontal: "right", vertical: "center" },
      numFmt: '"Rp "#,##0',
      border: thinBorder
    },
    totalMoneyOut: {
      font: { name: "Calibri", sz: 11, bold: true, color: { rgb: "B91C1C" } },
      fill: { fgColor: { rgb: "FEE2E2" } },
      alignment: { horizontal: "right", vertical: "center" },
      numFmt: '"Rp "#,##0',
      border: thinBorder
    },
    totalBalance: {
      font: { name: "Calibri", sz: 11, bold: true, color: { rgb: "FFFFFF" } },
      fill: { fgColor: { rgb: "0F172A" } },
      alignment: { horizontal: "right", vertical: "center" },
      numFmt: '"Rp "#,##0;-"Rp "#,##0;"Rp "0',
      border: thinBorder
    }
  };
}

function exportExcelReport(options) {
  if (!currentAccount) return false;

  const built = buildFilteredExportList(options);
  if (!built) return false;

  const { list, reportTitle, periodText, fileTag } = built;

  if (!list.length) {
    showToast("Tidak ada transaksi pada filter/periode yang dipilih.");
    return false;
  }

  if (typeof XLSX === "undefined") {
    showToast("Library Excel belum termuat. Periksa koneksi internet lalu coba lagi.");
    return false;
  }

  const styles = getExcelCellStyles();
  const sorted = [...list].sort((a, b) => {
    const cmpDate = String(a.tx_date || "").localeCompare(String(b.tx_date || ""));
    if (cmpDate !== 0) return cmpDate;
    return String(a.created_at || "").localeCompare(String(b.created_at || ""));
  });

  const wsData = [];
  const merges = [];
  const rowTypes = [];

  // Baris 0: Judul Utama
  wsData.push([reportTitle, "", "", "", "", "", "", ""]);
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: 7 } });
  rowTypes.push("title");

  // Baris 1-3: Informasi Akun & Periode
  const printedAt = new Date().toLocaleString("id-ID");
  wsData.push(["Akun / Instansi", currentAccount.accountName || "-", "", "", "Periode", periodText, "", ""]);
  merges.push({ s: { r: 1, c: 1 }, e: { r: 1, c: 3 } });
  merges.push({ s: { r: 1, c: 5 }, e: { r: 1, c: 7 } });
  rowTypes.push("meta");

  wsData.push(["Email Akun", currentAccount.email || "-", "", "", "Dicetak Pada", printedAt, "", ""]);
  merges.push({ s: { r: 2, c: 1 }, e: { r: 2, c: 3 } });
  merges.push({ s: { r: 2, c: 5 }, e: { r: 2, c: 7 } });
  rowTypes.push("meta");

  wsData.push(["Jumlah Transaksi", `${sorted.length} transaksi`, "", "", "Mode Laporan", options.mode.toUpperCase(), "", ""]);
  merges.push({ s: { r: 3, c: 1 }, e: { r: 3, c: 3 } });
  merges.push({ s: { r: 3, c: 5 }, e: { r: 3, c: 7 } });
  rowTypes.push("meta");

  // Baris 4: Spasi
  wsData.push(["", "", "", "", "", "", "", ""]);
  rowTypes.push("spacer");

  // Baris 5: Header Tabel
  wsData.push([
    "No",
    "Tanggal",
    "Jenis",
    "Kategori",
    "Keterangan Transaksi",
    "Uang Masuk (Rp)",
    "Uang Keluar (Rp)",
    "Saldo Berjalan (Rp)"
  ]);
  rowTypes.push("header");

  let runningBalance = 0;
  let totalIn = 0;
  let totalOut = 0;
  let lastMonthKey = "";
  let rowIndex = wsData.length;

  sorted.forEach((tx, idx) => {
    const monthKey = getMonthGroupKey(tx.tx_date);
    if (monthKey !== lastMonthKey) {
      lastMonthKey = monthKey;
      wsData.push([formatMonthHeading(tx.tx_date), "", "", "", "", "", "", ""]);
      merges.push({ s: { r: rowIndex, c: 0 }, e: { r: rowIndex, c: 7 } });
      rowTypes.push("month_banner");
      rowIndex += 1;
    }

    const amt = Number(tx.amount) || 0;
    const isIn = tx.type === "in";
    const inVal = isIn ? amt : 0;
    const outVal = !isIn ? amt : 0;

    if (isIn) totalIn += amt;
    else totalOut += amt;
    runningBalance += inVal - outVal;

    wsData.push([
      idx + 1,
      formatShortDate(tx.tx_date),
      isIn ? "Masuk" : "Keluar",
      tx.category || "-",
      tx.description || "-",
      inVal,
      outVal,
      runningBalance
    ]);
    rowTypes.push(isIn ? "tx_in" : "tx_out");
    rowIndex += 1;
  });

  // Baris Total Akhir
  wsData.push([
    "TOTAL KESELURUHAN",
    "",
    "",
    "",
    "",
    totalIn,
    totalOut,
    runningBalance
  ]);
  merges.push({ s: { r: rowIndex, c: 0 }, e: { r: rowIndex, c: 4 } });
  rowTypes.push("total");

  const ws = XLSX.utils.aoa_to_sheet(wsData);
  ws["!merges"] = merges;

  // Atur lebar kolom agar rapi dan tidak terpotong
  ws["!cols"] = [
    { wch: 6 },  // No
    { wch: 13 }, // Tanggal
    { wch: 11 }, // Jenis
    { wch: 18 }, // Kategori
    { wch: 42 }, // Keterangan
    { wch: 19 }, // Uang Masuk
    { wch: 19 }, // Uang Keluar
    { wch: 21 }  // Saldo Berjalan
  ];

  // Atur tinggi baris
  ws["!rows"] = rowTypes.map((type) => {
    if (type === "title") return { hpt: 28 };
    if (type === "header") return { hpt: 24 };
    if (type === "month_banner") return { hpt: 21 };
    if (type === "total") return { hpt: 24 };
    if (type === "spacer") return { hpt: 10 };
    return { hpt: 20 };
  });

  // Terapkan style ke setiap sel
  for (let r = 0; r < wsData.length; r += 1) {
    const rType = rowTypes[r];
    if (rType === "spacer") continue;

    for (let c = 0; c < 8; c += 1) {
      const cellRef = XLSX.utils.encode_cell({ r, c });
      if (!ws[cellRef]) ws[cellRef] = { t: "s", v: "" };

      if (rType === "title") {
        ws[cellRef].s = styles.title;
      } else if (rType === "meta") {
        ws[cellRef].s = c === 0 || c === 4 ? styles.metaLabel : styles.metaValue;
      } else if (rType === "header") {
        ws[cellRef].s = styles.tableHeader;
      } else if (rType === "month_banner") {
        ws[cellRef].s = styles.monthBanner;
      } else if (rType === "tx_in" || rType === "tx_out") {
        const zebraFill = r % 2 === 1 ? { fgColor: { rgb: "F8FAFC" } } : { fgColor: { rgb: "FFFFFF" } };
        let baseStyle = styles.textLeft;
        if (c === 0 || c === 1) baseStyle = styles.textCenter;
        else if (c === 2) baseStyle = rType === "tx_in" ? styles.typeIn : styles.typeOut;
        else if (c === 5) baseStyle = styles.moneyIn;
        else if (c === 6) baseStyle = styles.moneyOut;
        else if (c === 7) baseStyle = styles.moneyBalance;

        ws[cellRef].s = { ...baseStyle, fill: zebraFill };
      } else if (rType === "total") {
        if (c <= 4) ws[cellRef].s = styles.totalLabel;
        else if (c === 5) ws[cellRef].s = styles.totalMoneyIn;
        else if (c === 6) ws[cellRef].s = styles.totalMoneyOut;
        else if (c === 7) ws[cellRef].s = styles.totalBalance;
      }
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Laporan Kas");

  const safeAccount = (currentAccount.accountName || "Bendahara").replace(/[^a-zA-Z0-9_-]/g, "_");
  const filename = `Laporan_Kas_${safeAccount}_${fileTag}_${getTodayIsoDate()}.xlsx`;
  XLSX.writeFile(wb, filename);
  showToast("File Excel (.xlsx) rapi berhasil diunduh.");
  return true;
}
