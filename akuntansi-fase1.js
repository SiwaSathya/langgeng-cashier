/**
 * SMARTPOS Akuntansi — Fase 1 (MVP Core) Enterprise Controller
 * Mencakup:
 *  - Lifecycle Jurnal (Simpan Draft, Posting ke Buku Besar, Void / Jurnal Pembalik)
 *  - Input Saldo Awal (Opening Balance) seimbang
 *  - Laporan Keuangan Komersial Standar SAK (Laba Rugi, Neraca, Arus Kas, Perubahan Ekuitas)
 *  - Periode Akuntansi & Period Locking, Pengaturan Default Akun & Skema Pajak, Audit Trail
 */

(function () {
    "use strict";

    let currentReportSubTab = "income";
    let cachedSettings = [];
    let obRowCounter = 0;

    function apiBase() {
        return window.BASE_URL || "http://127.0.0.1:4000";
    }

    function esc(str) {
        if (typeof window.escapeHTML === "function") return window.escapeHTML(str);
        return String(str ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function fmtRp(val) {
        const num = Number(val || 0);
        if (typeof window.formatRupiah === "function") {
            return num < 0 ? `(${window.formatRupiah(Math.abs(num))})` : window.formatRupiah(num);
        }
        const formatted = new Intl.NumberFormat("id-ID", {
            style: "currency",
            currency: "IDR",
            maximumFractionDigits: 0,
        }).format(Math.abs(num));
        return num < 0 ? `(${formatted})` : formatted;
    }

    function fmtSignedRp(val) {
        const num = Number(val || 0);
        if (num === 0) return "Rp 0";
        const abs = new Intl.NumberFormat("id-ID", {
            style: "currency",
            currency: "IDR",
            maximumFractionDigits: 0,
        }).format(Math.abs(num));
        return num < 0 ? `-${abs}` : `+${abs}`;
    }

    function getDetailAccounts() {
        return (window.accountsList || []).filter((a) => !a.is_header);
    }

    function getHeaderAccounts() {
        return (window.accountsList || []).filter((a) => !!a.is_header);
    }

    function getSelectedLocation() {
        const loc = document.getElementById("globalStoreFilter")?.value || "";
        return loc && loc !== "Semua Toko" ? loc : "";
    }

    function initFase1Dates() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, "0");
        const today = `${y}-${m}-${String(now.getDate()).padStart(2, "0")}`;
        const firstOfMonth = `${y}-${m}-01`;

        const prevMonthDate = new Date(y, now.getMonth() - 1, 1);
        const py = prevMonthDate.getFullYear();
        const pm = String(prevMonthDate.getMonth() + 1).padStart(2, "0");
        const prevLastDay = new Date(py, prevMonthDate.getMonth() + 1, 0).getDate();
        const prevStart = `${py}-${pm}-01`;
        const prevEnd = `${py}-${pm}-${String(prevLastDay).padStart(2, "0")}`;

        const setIfEmpty = (id, val) => {
            const el = document.getElementById(id);
            if (el && !el.value) el.value = val;
        };

        setIfEmpty("repStartDate", firstOfMonth);
        setIfEmpty("repEndDate", today);
        setIfEmpty("repAsOfDate", today);
        setIfEmpty("repCompareStart", prevStart);
        setIfEmpty("repCompareEnd", prevEnd);
        setIfEmpty("ob_date", `${y}-01-01`);

        const yearEl = document.getElementById("periodYearSelect");
        if (yearEl && !yearEl.value) {
            yearEl.value = String(y);
        }
    }

    // =========================================================================
    // 1. LIFECYCLE JURNAL: POST DRAFT & VOID (JURNAL PEMBALIK)
    // =========================================================================

    async function postJournal(id, entryNumber) {
        const confirm = await Swal.fire({
            title: "Posting Jurnal ke Buku Besar?",
            html: `<p class="text-sm text-slate-600">Jurnal <strong>${esc(entryNumber || "#" + id)}</strong> akan diubah dari <b>DRAFT</b> menjadi <b>POSTED</b>.</p>
                   <p class="text-xs text-amber-600 mt-2 font-semibold"><i class="fas fa-lock mr-1"></i>Setelah POSTED, jurnal bersifat permanen (immutable) dan hanya dapat dibatalkan via Jurnal Pembalik (Void).</p>`,
            icon: "question",
            showCancelButton: true,
            confirmButtonColor: "#059669",
            cancelButtonColor: "#64748B",
            confirmButtonText: '<i class="fas fa-check-circle mr-1"></i> Ya, Posting Sekarang',
            cancelButtonText: "Batal",
        });
        if (!confirm.isConfirmed) return;

        try {
            const res = await fetch(`${apiBase()}/api/accounting/journals/${id}/post`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                Swal.fire("Berhasil Diposting!", data.message || "Jurnal telah masuk Buku Besar.", "success");
                if (typeof window.fetchJournals === "function") window.fetchJournals();
            } else {
                Swal.fire("Gagal Posting", data.error || "Terjadi kesalahan saat posting jurnal", "error");
            }
        } catch (e) {
            Swal.fire("Error", "Gagal menghubungi server", "error");
        }
    }

    async function voidJournal(id, entryNumber) {
        const today = new Date().toISOString().split("T")[0];
        const result = await Swal.fire({
            title: "Void / Buat Jurnal Pembalik",
            html: `
                <div class="text-left space-y-3 text-xs">
                    <div class="bg-amber-50 border border-amber-200 text-amber-800 p-3 rounded-xl">
                        <p class="font-bold"><i class="fas fa-shield-alt mr-1"></i> Prinsip Immutability Akuntansi</p>
                        <p class="mt-1">Jurnal <b>${esc(entryNumber || "#" + id)}</b> yang sudah POSTED tidak boleh dihapus. Sistem akan menandainya <b>VOIDED</b> dan otomatis membuat <b>Jurnal Pembalik (REV-...)</b> yang menukar Debet ↔ Kredit.</p>
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 uppercase text-[10px] mb-1">Alasan Pembatalan (Wajib untuk Audit) *</label>
                        <textarea id="swalVoidReason" rows="2" placeholder="Contoh: Salah nominal faktur / transaksi ganda..." class="w-full border border-slate-300 rounded-xl p-2.5 text-xs outline-none focus:border-blue-500"></textarea>
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 uppercase text-[10px] mb-1">Tanggal Jurnal Pembalik (Opsional — kosong = ikuti tanggal jurnal asli)</label>
                        <input id="swalVoidDate" type="date" value="" max="2099-12-31" placeholder="${today}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs outline-none focus:border-blue-500" />
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonColor: "#E11D48",
            cancelButtonColor: "#64748B",
            confirmButtonText: '<i class="fas fa-undo-alt mr-1"></i> Void & Buat Pembalik',
            cancelButtonText: "Batal",
            preConfirm: () => {
                const reason = (document.getElementById("swalVoidReason")?.value || "").trim();
                const reverseDate = (document.getElementById("swalVoidDate")?.value || "").trim();
                if (!reason) {
                    Swal.showValidationMessage("Alasan pembatalan wajib diisi untuk jejak audit!");
                    return false;
                }
                return { reason, reverse_date: reverseDate };
            },
        });

        if (!result.isConfirmed || !result.value) return;

        try {
            const res = await fetch(`${apiBase()}/api/accounting/journals/${id}/void`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(result.value),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                const revNo = data.reversing?.entry_number || "REV-...";
                Swal.fire(
                    "Jurnal Dibatalkan (VOIDED)!",
                    `Jurnal pembalik <b>${esc(revNo)}</b> berhasil dibuat dan dibukukan ke Buku Besar.`,
                    "success",
                );
                if (typeof window.fetchJournals === "function") window.fetchJournals();
            } else {
                Swal.fire("Gagal Void", data.error || "Tidak dapat membatalkan jurnal", "error");
            }
        } catch (e) {
            Swal.fire("Error", "Koneksi ke server terputus", "error");
        }
    }

    // =========================================================================
    // 2. MODAL SALDO AWAL (OPENING BALANCE)
    // =========================================================================

    function openOpeningBalanceModal() {
        initFase1Dates();
        const modal = document.getElementById("openingBalanceModal");
        if (!modal) return;
        modal.classList.remove("hidden");

        const container = document.getElementById("obRowsContainer");
        if (container) {
            container.innerHTML = "";
            obRowCounter = 0;
            addOpeningBalanceRow(0, "DEBET");
            addOpeningBalanceRow(0, "KREDIT");
            calcOpeningBalanceTotals();
        }
    }

    function closeOpeningBalanceModal() {
        const modal = document.getElementById("openingBalanceModal");
        if (modal) modal.classList.add("hidden");
    }

    function addOpeningBalanceRow(presetAccId = 0, defaultSide = "DEBET") {
        const container = document.getElementById("obRowsContainer");
        if (!container) return;
        const rowId = `ob_row_${++obRowCounter}`;
        const detailAccounts = getDetailAccounts();
        const options = detailAccounts
            .map(
                (a) =>
                    `<option value="${a.ID}" ${a.ID === presetAccId ? "selected" : ""}>${esc(a.code)} - ${esc(a.name)} (${esc(a.type)})</option>`,
            )
            .join("");

        const div = document.createElement("div");
        div.id = rowId;
        div.className = "grid grid-cols-12 gap-2 items-center bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-xs";
        div.innerHTML = `
            <div class="col-span-5">
                <select class="w-full bg-white border border-slate-200 p-2 rounded-lg font-bold text-slate-700 ob-account-id outline-none">
                    ${options}
                </select>
            </div>
            <div class="col-span-3">
                <input type="number" step="0.01" min="0" placeholder="Debet (Rp)" class="w-full bg-white border border-slate-200 p-2 rounded-lg font-bold text-right text-blue-600 ob-debet outline-none" value="${defaultSide === "DEBET" ? "" : "0"}" oninput="calcOpeningBalanceTotals()" />
            </div>
            <div class="col-span-3">
                <input type="number" step="0.01" min="0" placeholder="Kredit (Rp)" class="w-full bg-white border border-slate-200 p-2 rounded-lg font-bold text-right text-emerald-600 ob-kredit outline-none" value="${defaultSide === "KREDIT" ? "" : "0"}" oninput="calcOpeningBalanceTotals()" />
            </div>
            <div class="col-span-1 text-center">
                <button type="button" onclick="removeOpeningBalanceRow('${rowId}')" class="text-slate-300 hover:text-rose-500 font-bold text-sm cursor-pointer">
                    <i class="fas fa-times-circle"></i>
                </button>
            </div>
        `;
        container.appendChild(div);
        calcOpeningBalanceTotals();
    }

    function removeOpeningBalanceRow(rowId) {
        const container = document.getElementById("obRowsContainer");
        if (!container || container.children.length <= 2) {
            Swal.fire("Perhatian", "Saldo Awal harus memiliki minimal 2 baris akun (Debet & Kredit).", "warning");
            return;
        }
        document.getElementById(rowId)?.remove();
        calcOpeningBalanceTotals();
    }

    function calcOpeningBalanceTotals() {
        let sumD = 0;
        let sumK = 0;
        document.querySelectorAll("#obRowsContainer .ob-debet").forEach((el) => {
            sumD += parseFloat(el.value) || 0;
        });
        document.querySelectorAll("#obRowsContainer .ob-kredit").forEach((el) => {
            sumK += parseFloat(el.value) || 0;
        });

        const elD = document.getElementById("obTotalDebet");
        const elK = document.getElementById("obTotalKredit");
        const statusEl = document.getElementById("obBalanceStatus");
        const btn = document.getElementById("btnSubmitOpeningBalance");

        if (elD) elD.innerText = fmtRp(sumD);
        if (elK) elK.innerText = fmtRp(sumK);

        const diff = Math.abs(sumD - sumK);
        if (sumD > 0 && diff < 0.01) {
            if (statusEl) {
                statusEl.className = "text-emerald-600 font-black flex items-center gap-1 text-xs";
                statusEl.innerHTML = `<i class="fas fa-check-circle"></i> Saldo Awal Seimbang (Balance)`;
            }
            if (btn) btn.disabled = false;
        } else {
            if (statusEl) {
                statusEl.className = "text-rose-600 font-black flex items-center gap-1 text-xs";
                statusEl.innerHTML = `<i class="fas fa-exclamation-triangle"></i> Belum Seimbang (Selisih: ${fmtRp(diff)})`;
            }
            if (btn) btn.disabled = true;
        }
    }

    async function saveOpeningBalance(e) {
        e.preventDefault();
        const date = document.getElementById("ob_date")?.value || "";
        const desc = (document.getElementById("ob_desc")?.value || "").trim();
        const location = getSelectedLocation() || "Toko Utama";

        const items = [];
        document.querySelectorAll("#obRowsContainer > div").forEach((row) => {
            const accId = parseInt(row.querySelector(".ob-account-id")?.value, 10);
            const debet = parseFloat(row.querySelector(".ob-debet")?.value) || 0;
            const kredit = parseFloat(row.querySelector(".ob-kredit")?.value) || 0;
            if (accId > 0 && (debet > 0 || kredit > 0)) {
                items.push({ account_id: accId, debet, kredit });
            }
        });

        if (items.length < 2) {
            Swal.fire("Perhatian", "Minimal 2 baris akun bernilai > 0 diperlukan untuk Saldo Awal.", "warning");
            return;
        }

        try {
            const res = await fetch(`${apiBase()}/api/accounting/opening-balance`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ date, description: desc, location, items }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                Swal.fire(
                    "Saldo Awal Tersimpan!",
                    `Jurnal Saldo Awal <b>${esc(data.entry_number || "OB")}</b> berhasil dibukukan.`,
                    "success",
                );
                closeOpeningBalanceModal();
                if (typeof window.fetchAccounts === "function") window.fetchAccounts();
                if (typeof window.fetchJournals === "function") window.fetchJournals();
            } else {
                Swal.fire("Gagal Menyimpan Saldo Awal", data.error || "Periksa keseimbangan Debet & Kredit", "error");
            }
        } catch (err) {
            Swal.fire("Error", "Koneksi ke server gagal", "error");
        }
    }

    // =========================================================================
    // 3. TAB LAPORAN KEUANGAN KOMERSIAL (SAK)
    // =========================================================================

    function switchReportSubTab(subTab) {
        currentReportSubTab = subTab;
        ["income", "balance", "cashflow", "equity"].forEach((k) => {
            const btn = document.getElementById(`btn-rep-${k}`);
            if (!btn) return;
            if (k === subTab) {
                btn.className =
                    "px-3.5 py-2 rounded-xl font-bold text-xs bg-blue-600 text-white shadow-sm flex items-center gap-1.5 transition-all cursor-pointer";
            } else {
                btn.className =
                    "px-3.5 py-2 rounded-xl font-bold text-xs bg-slate-100 text-slate-600 hover:bg-slate-200 flex items-center gap-1.5 transition-all cursor-pointer";
            }
        });

        const rangeBox = document.getElementById("repDateRangeBox");
        const asOfBox = document.getElementById("repAsOfBox");
        const cmpWrap = document.getElementById("repCompareWrapper");

        if (subTab === "balance") {
            rangeBox?.classList.add("hidden");
            asOfBox?.classList.remove("hidden");
            cmpWrap?.classList.add("hidden");
        } else {
            rangeBox?.classList.remove("hidden");
            asOfBox?.classList.add("hidden");
            if (subTab === "income") {
                cmpWrap?.classList.remove("hidden");
            } else {
                cmpWrap?.classList.add("hidden");
            }
        }

        fetchActiveFinancialReport();
    }

    function toggleReportCompareInputs() {
        const checked = !!document.getElementById("repCompareToggle")?.checked;
        const box = document.getElementById("repCompareDatesBox");
        if (box) {
            if (checked) box.classList.remove("hidden");
            else box.classList.add("hidden");
        }
        fetchActiveFinancialReport();
    }

    async function fetchActiveFinancialReport() {
        initFase1Dates();
        const container = document.getElementById("financialReportContent");
        if (!container) return;

        container.innerHTML = `<div class="py-16 text-center text-slate-400 text-sm font-medium"><i class="fas fa-circle-notch fa-spin mr-2 text-blue-500"></i>Menyusun laporan keuangan standar SAK...</div>`;

        const loc = getSelectedLocation();
        const start = document.getElementById("repStartDate")?.value || "";
        const end = document.getElementById("repEndDate")?.value || "";
        const asOf = document.getElementById("repAsOfDate")?.value || "";
        const costCenter = (document.getElementById("repCostCenter")?.value || "").trim();

        const params = new URLSearchParams();
        if (loc) params.append("location", loc);
        if (costCenter) params.append("cost_center", costCenter);

        let url = "";
        if (currentReportSubTab === "income") {
            if (start) params.append("start_date", start);
            if (end) params.append("end_date", end);
            if (document.getElementById("repCompareToggle")?.checked) {
                const cs = document.getElementById("repCompareStart")?.value || "";
                const ce = document.getElementById("repCompareEnd")?.value || "";
                if (cs && ce) {
                    params.append("compare_start", cs);
                    params.append("compare_end", ce);
                }
            }
            url = `${apiBase()}/api/accounting/reports/income-statement?${params.toString()}`;
        } else if (currentReportSubTab === "balance") {
            if (asOf) params.append("as_of_date", asOf);
            url = `${apiBase()}/api/accounting/reports/balance-sheet?${params.toString()}`;
        } else if (currentReportSubTab === "cashflow") {
            if (start) params.append("start_date", start);
            if (end) params.append("end_date", end);
            url = `${apiBase()}/api/accounting/reports/cash-flow?${params.toString()}`;
        } else {
            if (start) params.append("start_date", start);
            if (end) params.append("end_date", end);
            url = `${apiBase()}/api/accounting/reports/equity-changes?${params.toString()}`;
        }

        try {
            const res = await fetch(url);
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                container.innerHTML = `<div class="p-8 text-center text-rose-600 font-bold text-sm">Gagal memuat laporan: ${esc(data.error || "Server error")}</div>`;
                return;
            }
            if (currentReportSubTab === "income") renderIncomeStatement(container, data);
            else if (currentReportSubTab === "balance") renderBalanceSheet(container, data);
            else if (currentReportSubTab === "cashflow") renderCashFlow(container, data);
            else renderEquityChanges(container, data);
        } catch (err) {
            container.innerHTML = `<div class="p-8 text-center text-rose-600 font-bold text-sm">Koneksi ke API gagal.</div>`;
        }
    }

    function renderIncomeStatement(container, d) {
        const hasCmp = !!d.has_comparison;
        const renderSec = (sec, accent) => {
            const lines = sec?.lines || [];
            let rows = `
                <tr class="bg-slate-50/90 border-t border-slate-200">
                    <td colspan="${hasCmp ? 5 : 2}" class="px-5 py-3 font-extrabold text-xs uppercase tracking-wider ${accent}">${esc(sec?.title || "")}</td>
                </tr>
            `;
            if (lines.length === 0) {
                rows += `<tr><td colspan="${hasCmp ? 5 : 2}" class="px-8 py-2.5 text-xs italic text-slate-400">Tidak ada transaksi pada periode ini</td></tr>`;
            } else {
                lines.forEach((l) => {
                    const varColor = l.variance > 0 ? "text-emerald-600" : l.variance < 0 ? "text-rose-600" : "text-slate-400";
                    rows += `
                        <tr class="hover:bg-slate-50/60 border-b border-slate-100">
                            <td class="px-6 py-2.5 text-xs text-slate-700">
                                <span class="font-mono text-slate-400 mr-2">${esc(l.account_code)}</span>
                                <span class="font-semibold">${esc(l.account_name)}</span>
                            </td>
                            <td class="px-5 py-2.5 text-right font-mono font-bold text-xs text-slate-800">${fmtRp(l.amount)}</td>
                            ${
                                hasCmp
                                    ? `
                                <td class="px-5 py-2.5 text-right font-mono text-xs text-slate-500">${fmtRp(l.compare_amount)}</td>
                                <td class="px-5 py-2.5 text-right font-mono font-bold text-xs ${varColor}">${fmtSignedRp(l.variance)}</td>
                                <td class="px-5 py-2.5 text-right font-mono text-xs ${varColor}">${l.variance_percent ? l.variance_percent.toFixed(1) + "%" : "-"}</td>
                            `
                                    : ""
                            }
                        </tr>
                    `;
                });
            }
            rows += `
                <tr class="bg-slate-50 font-extrabold text-xs border-b-2 border-slate-200">
                    <td class="px-5 py-3 text-slate-700">Total ${esc(sec?.title || "")}</td>
                    <td class="px-5 py-3 text-right font-mono text-slate-900">${fmtRp(sec?.subtotal || 0)}</td>
                    ${
                        hasCmp
                            ? `
                        <td class="px-5 py-3 text-right font-mono text-slate-600">${fmtRp(sec?.compare_total || 0)}</td>
                        <td class="px-5 py-3 text-right font-mono text-slate-800">${fmtSignedRp(sec?.variance || 0)}</td>
                        <td class="px-5 py-3 text-right text-slate-400">—</td>
                    `
                            : ""
                    }
                </tr>
            `;
            return rows;
        };

        const renderSummaryRow = (label, val, cmpVal, bgClass, textClass) => {
            const diff = Number(val || 0) - Number(cmpVal || 0);
            return `
                <tr class="${bgClass} font-black text-xs sm:text-sm border-y-2 border-slate-200">
                    <td class="px-5 py-3.5 ${textClass}">${label}</td>
                    <td class="px-5 py-3.5 text-right font-mono ${textClass}">${fmtRp(val)}</td>
                    ${
                        hasCmp
                            ? `
                        <td class="px-5 py-3.5 text-right font-mono text-slate-600">${fmtRp(cmpVal)}</td>
                        <td class="px-5 py-3.5 text-right font-mono ${diff >= 0 ? "text-emerald-700" : "text-rose-700"}">${fmtSignedRp(diff)}</td>
                        <td class="px-5 py-3.5 text-right text-slate-400">—</td>
                    `
                            : ""
                    }
                </tr>
            `;
        };

        container.innerHTML = `
            <div class="space-y-5">
                <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                        <h4 class="text-base sm:text-lg font-extrabold text-slate-800">Laporan Laba Rugi (Income Statement — SAK)</h4>
                        <p class="text-xs text-slate-400">Periode ${esc(d.start_date)} s/d ${esc(d.end_date)} • Lokasi: <b>${esc(d.location || "Semua Toko")}</b>${d.cost_center ? ` • Cost Center: <b>${esc(d.cost_center)}</b>` : ""}</p>
                    </div>
                </div>

                <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div class="p-4 rounded-2xl bg-blue-50/70 border border-blue-100">
                        <p class="text-[10px] font-bold text-blue-600 uppercase tracking-wider">Pendapatan Bersih</p>
                        <p class="text-base sm:text-lg font-black text-slate-900 mt-1 font-mono">${fmtRp(d.revenue?.subtotal || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-indigo-50/70 border border-indigo-100">
                        <p class="text-[10px] font-bold text-indigo-600 uppercase tracking-wider">Laba Kotor (${Number(d.gross_margin_pct || 0).toFixed(1)}%)</p>
                        <p class="text-base sm:text-lg font-black text-slate-900 mt-1 font-mono">${fmtRp(d.gross_profit || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-amber-50/70 border border-amber-100">
                        <p class="text-[10px] font-bold text-amber-700 uppercase tracking-wider">Laba Operasional</p>
                        <p class="text-base sm:text-lg font-black text-slate-900 mt-1 font-mono">${fmtRp(d.operating_profit || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl ${d.net_profit >= 0 ? "bg-emerald-50 border-emerald-200" : "bg-rose-50 border-rose-200"} border">
                        <p class="text-[10px] font-bold ${d.net_profit >= 0 ? "text-emerald-700" : "text-rose-700"} uppercase tracking-wider">Laba/(Rugi) Bersih (${Number(d.net_margin_pct || 0).toFixed(1)}%)</p>
                        <p class="text-base sm:text-lg font-black ${d.net_profit >= 0 ? "text-emerald-700" : "text-rose-700"} mt-1 font-mono">${fmtRp(d.net_profit || 0)}</p>
                    </div>
                </div>

                <div class="overflow-x-auto rounded-2xl border border-slate-200">
                    <table class="w-full text-left border-collapse">
                        <thead class="bg-slate-100 text-[10px] uppercase tracking-wider text-slate-500 font-extrabold border-b border-slate-200">
                            <tr>
                                <th class="px-5 py-3">Pos Akun</th>
                                <th class="px-5 py-3 text-right">Periode Berjalan</th>
                                ${
                                    hasCmp
                                        ? `
                                    <th class="px-5 py-3 text-right">Pembanding (${esc(d.compare_start_date)} s/d ${esc(d.compare_end_date)})</th>
                                    <th class="px-5 py-3 text-right">Selisih (Rp)</th>
                                    <th class="px-5 py-3 text-right">%</th>
                                `
                                        : ""
                                }
                            </tr>
                        </thead>
                        <tbody>
                            ${renderSec(d.revenue, "text-blue-700")}
                            ${renderSec(d.cogs, "text-amber-700")}
                            ${renderSummaryRow("LABA KOTOR (GROSS PROFIT)", d.gross_profit, d.compare_gross_profit, "bg-indigo-50/70", "text-indigo-900")}
                            ${renderSec(d.operating_expenses, "text-rose-700")}
                            ${renderSummaryRow("LABA OPERASIONAL (EBIT)", d.operating_profit, d.compare_operating_profit, "bg-slate-100", "text-slate-900")}
                            ${renderSec(d.tax_expenses, "text-purple-700")}
                            ${renderSummaryRow("LABA / (RUGI) BERSIH", d.net_profit, d.compare_net_profit, d.net_profit >= 0 ? "bg-emerald-100/80" : "bg-rose-100/80", d.net_profit >= 0 ? "text-emerald-900" : "text-rose-900")}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    }

    function renderBalanceSheet(container, d) {
        const renderBSSec = (sec, color) => {
            const lines = sec?.lines || [];
            return `
                <div class="mb-4">
                    <div class="flex justify-between items-center bg-slate-50 px-4 py-2 rounded-xl border border-slate-100 mb-1.5">
                        <span class="text-xs font-extrabold uppercase tracking-wider ${color}">${esc(sec?.title || "")}</span>
                        <span class="text-xs font-mono font-black text-slate-800">${fmtRp(sec?.subtotal || 0)}</span>
                    </div>
                    ${
                        lines.length === 0
                            ? `<p class="px-4 py-1.5 text-xs italic text-slate-400">Tidak ada saldo</p>`
                            : `<div class="divide-y divide-slate-100">
                                ${lines
                                    .map(
                                        (l) => `
                                    <div class="flex justify-between items-center px-4 py-2 text-xs hover:bg-slate-50/60">
                                        <span class="text-slate-700"><span class="font-mono text-slate-400 mr-2">${esc(l.account_code)}</span><b>${esc(l.account_name)}</b></span>
                                        <span class="font-mono font-bold ${l.amount < 0 ? "text-rose-600" : "text-slate-800"}">${fmtRp(l.amount)}</span>
                                    </div>
                                `,
                                    )
                                    .join("")}
                            </div>`
                    }
                </div>
            `;
        };

        const balancedBadge = d.is_balanced
            ? `<span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold text-xs"><i class="fas fa-check-circle"></i> NERACA SEIMBANG (Aset = Liabilitas + Ekuitas)</span>`
            : `<span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 font-extrabold text-xs"><i class="fas fa-exclamation-triangle"></i> SELISIH NERACA: ${fmtRp(d.difference)}</span>`;

        container.innerHTML = `
            <div class="space-y-5">
                <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                    <div>
                        <h4 class="text-base sm:text-lg font-extrabold text-slate-800">Neraca / Laporan Posisi Keuangan (Balance Sheet — SAK)</h4>
                        <p class="text-xs text-slate-400">Per Tanggal: <b>${esc(d.as_of_date)}</b> • Lokasi: <b>${esc(d.location || "Semua Toko")}</b></p>
                    </div>
                    ${balancedBadge}
                </div>

                <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <!-- KIRI: ASET -->
                    <div class="rounded-2xl border border-slate-200 p-4 sm:p-5 bg-white flex flex-col justify-between">
                        <div>
                            <h5 class="text-sm font-black text-blue-700 uppercase tracking-wider pb-2 mb-3 border-b-2 border-blue-100 flex items-center gap-2">
                                <i class="fas fa-vault"></i> ASET (AKTIVA)
                            </h5>
                            ${renderBSSec(d.current_assets, "text-blue-700")}
                            ${renderBSSec(d.fixed_assets, "text-indigo-700")}
                            ${renderBSSec(d.other_assets, "text-sky-700")}
                        </div>
                        <div class="mt-4 p-4 rounded-xl bg-blue-600 text-white flex justify-between items-center font-black text-sm">
                            <span>TOTAL ASET</span>
                            <span class="font-mono">${fmtRp(d.total_assets || 0)}</span>
                        </div>
                    </div>

                    <!-- KANAN: LIABILITAS & EKUITAS -->
                    <div class="rounded-2xl border border-slate-200 p-4 sm:p-5 bg-white flex flex-col justify-between">
                        <div>
                            <h5 class="text-sm font-black text-emerald-700 uppercase tracking-wider pb-2 mb-3 border-b-2 border-emerald-100 flex items-center gap-2">
                                <i class="fas fa-scale-balanced"></i> LIABILITAS & EKUITAS (PASIVA)
                            </h5>
                            ${renderBSSec(d.current_liabilities, "text-rose-700")}
                            ${renderBSSec(d.long_term_liabilities, "text-orange-700")}
                            <div class="flex justify-between items-center px-4 py-2 mb-4 rounded-xl bg-rose-50/70 border border-rose-100 text-xs font-extrabold text-rose-800">
                                <span>Total Liabilitas</span>
                                <span class="font-mono">${fmtRp(d.total_liabilities || 0)}</span>
                            </div>
                            ${renderBSSec(d.equity, "text-emerald-700")}
                            <div class="flex justify-between items-center px-4 py-2.5 mb-2 rounded-xl bg-emerald-50/70 border border-emerald-100 text-xs font-bold text-emerald-900">
                                <span><i class="fas fa-chart-line mr-1.5"></i>Laba / (Rugi) Tahun Berjalan (Unclosed)</span>
                                <span class="font-mono font-black">${fmtRp(d.current_year_earnings || 0)}</span>
                            </div>
                            <div class="flex justify-between items-center px-4 py-2 mb-4 rounded-xl bg-emerald-100/70 text-xs font-extrabold text-emerald-900">
                                <span>Total Ekuitas</span>
                                <span class="font-mono">${fmtRp(d.total_equity || 0)}</span>
                            </div>
                        </div>
                        <div class="mt-4 p-4 rounded-xl bg-emerald-600 text-white flex justify-between items-center font-black text-sm">
                            <span>TOTAL LIABILITAS & EKUITAS</span>
                            <span class="font-mono">${fmtRp(d.total_liabilities_and_equity || 0)}</span>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    function renderCashFlow(container, d) {
        const renderCFSec = (sec, accent) => {
            const items = sec?.items || [];
            return `
                <div class="rounded-2xl border border-slate-200 overflow-hidden">
                    <div class="px-5 py-3 bg-slate-50 border-b border-slate-200 flex justify-between items-center">
                        <span class="text-xs font-extrabold uppercase tracking-wider ${accent}">${esc(sec?.title || "")}</span>
                        <span class="text-xs font-mono font-black ${(sec?.subtotal || 0) >= 0 ? "text-emerald-700" : "text-rose-700"}">${fmtRp(sec?.subtotal || 0)}</span>
                    </div>
                    ${
                        items.length === 0
                            ? `<p class="px-5 py-3 text-xs italic text-slate-400">Tidak ada arus kas pada aktivitas ini.</p>`
                            : `<div class="divide-y divide-slate-100">
                                ${items
                                    .map(
                                        (it) => `
                                    <div class="flex justify-between items-center px-5 py-2.5 text-xs hover:bg-slate-50/60">
                                        <span class="font-medium text-slate-700">${esc(it.label)}</span>
                                        <span class="font-mono font-bold ${it.amount >= 0 ? "text-emerald-700" : "text-rose-600"}">${fmtRp(it.amount)}</span>
                                    </div>
                                `,
                                    )
                                    .join("")}
                            </div>`
                    }
                </div>
            `;
        };

        const recBadge = d.reconciled
            ? `<span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold text-xs"><i class="fas fa-check-circle"></i> Rekonsiliasi Cocok dengan Buku Besar Kas/Bank</span>`
            : `<span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 font-extrabold text-xs"><i class="fas fa-exclamation-triangle"></i> Selisih Rekonsiliasi: ${fmtRp((d.ending_cash || 0) - (d.actual_ledger_cash || 0))}</span>`;

        container.innerHTML = `
            <div class="space-y-5">
                <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                    <div>
                        <h4 class="text-base sm:text-lg font-extrabold text-slate-800">Laporan Arus Kas (Cash Flow Statement — SAK)</h4>
                        <p class="text-xs text-slate-400">Periode ${esc(d.start_date)} s/d ${esc(d.end_date)} • Lokasi: <b>${esc(d.location || "Semua Toko")}</b></p>
                    </div>
                    ${recBadge}
                </div>

                <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div class="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                        <p class="text-[10px] font-bold text-slate-500 uppercase">Saldo Kas & Bank Awal</p>
                        <p class="text-base font-black text-slate-800 mt-1 font-mono">${fmtRp(d.beginning_cash || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl ${(d.net_cash_change || 0) >= 0 ? "bg-emerald-50 border-emerald-200" : "bg-rose-50 border-rose-200"} border">
                        <p class="text-[10px] font-bold ${(d.net_cash_change || 0) >= 0 ? "text-emerald-700" : "text-rose-700"} uppercase">Kenaikan/(Penurunan) Kas</p>
                        <p class="text-base font-black ${(d.net_cash_change || 0) >= 0 ? "text-emerald-700" : "text-rose-700"} mt-1 font-mono">${fmtSignedRp(d.net_cash_change || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-blue-50 border border-blue-200">
                        <p class="text-[10px] font-bold text-blue-700 uppercase">Saldo Kas & Bank Akhir</p>
                        <p class="text-base font-black text-blue-900 mt-1 font-mono">${fmtRp(d.ending_cash || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-indigo-50 border border-indigo-200">
                        <p class="text-[10px] font-bold text-indigo-700 uppercase">Saldo Aktual Buku Besar</p>
                        <p class="text-base font-black text-indigo-900 mt-1 font-mono">${fmtRp(d.actual_ledger_cash || 0)}</p>
                    </div>
                </div>

                <div class="space-y-4">
                    ${renderCFSec(d.operating, "text-blue-700")}
                    ${renderCFSec(d.investing, "text-purple-700")}
                    ${renderCFSec(d.financing, "text-emerald-700")}
                </div>
            </div>
        `;
    }

    function renderEquityChanges(container, d) {
        const comps = d.components || [];
        container.innerHTML = `
            <div class="space-y-5">
                <div class="pb-3 border-b border-slate-100">
                    <h4 class="text-base sm:text-lg font-extrabold text-slate-800">Laporan Perubahan Ekuitas (Statement of Changes in Equity)</h4>
                    <p class="text-xs text-slate-400">Periode ${esc(d.start_date)} s/d ${esc(d.end_date)} • Lokasi: <b>${esc(d.location || "Semua Toko")}</b></p>
                </div>

                <div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
                    <div class="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                        <p class="text-[10px] font-bold text-slate-500 uppercase">Ekuitas Awal</p>
                        <p class="text-sm sm:text-base font-black text-slate-800 mt-1 font-mono">${fmtRp(d.beginning_equity || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-blue-50 border border-blue-100">
                        <p class="text-[10px] font-bold text-blue-600 uppercase">Penambahan Modal</p>
                        <p class="text-sm sm:text-base font-black text-blue-800 mt-1 font-mono">${fmtRp(d.capital_additions || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-rose-50 border border-rose-100">
                        <p class="text-[10px] font-bold text-rose-600 uppercase">Prive / Penarikan</p>
                        <p class="text-sm sm:text-base font-black text-rose-700 mt-1 font-mono">(${fmtRp(Math.abs(d.drawings_prive || 0))})</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-indigo-50 border border-indigo-100">
                        <p class="text-[10px] font-bold text-indigo-600 uppercase">Laba/(Rugi) Periode</p>
                        <p class="text-sm sm:text-base font-black text-indigo-800 mt-1 font-mono">${fmtRp(d.net_profit_period || 0)}</p>
                    </div>
                    <div class="p-4 rounded-2xl bg-emerald-600 text-white">
                        <p class="text-[10px] font-bold text-emerald-100 uppercase">Ekuitas Akhir</p>
                        <p class="text-sm sm:text-base font-black mt-1 font-mono">${fmtRp(d.ending_equity || 0)}</p>
                    </div>
                </div>

                <div class="overflow-x-auto rounded-2xl border border-slate-200">
                    <table class="w-full text-left border-collapse">
                        <thead class="bg-slate-100 text-[10px] uppercase tracking-wider text-slate-500 font-extrabold border-b border-slate-200">
                            <tr>
                                <th class="px-5 py-3">Kode</th>
                                <th class="px-5 py-3">Komponen Ekuitas</th>
                                <th class="px-5 py-3 text-right">Saldo Awal</th>
                                <th class="px-5 py-3 text-right">Penambahan (Kredit)</th>
                                <th class="px-5 py-3 text-right">Pengurangan (Debet)</th>
                                <th class="px-5 py-3 text-right">Saldo Akhir</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100 text-xs">
                            ${comps
                                .map(
                                    (c) => `
                                <tr class="hover:bg-slate-50">
                                    <td class="px-5 py-3 font-mono font-bold text-slate-500">${esc(c.account_code)}</td>
                                    <td class="px-5 py-3 font-bold text-slate-800">${esc(c.account_name)}</td>
                                    <td class="px-5 py-3 text-right font-mono">${fmtRp(c.beginning_balance)}</td>
                                    <td class="px-5 py-3 text-right font-mono text-emerald-700">${fmtRp(c.additions)}</td>
                                    <td class="px-5 py-3 text-right font-mono text-rose-600">${fmtRp(c.deductions)}</td>
                                    <td class="px-5 py-3 text-right font-mono font-extrabold text-slate-900">${fmtRp(c.ending_balance)}</td>
                                </tr>
                            `,
                                )
                                .join("")}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    }

    // =========================================================================
    // 4. TAB GOVERNANCE: PERIODE & PERIOD LOCKING, SETTINGS, AUDIT TRAIL
    // =========================================================================

    const MONTH_NAMES_ID = [
        "",
        "Januari",
        "Februari",
        "Maret",
        "April",
        "Mei",
        "Juni",
        "Juli",
        "Agustus",
        "September",
        "Oktober",
        "November",
        "Desember",
    ];

    async function fetchGovernanceTab() {
        initFase1Dates();
        await Promise.all([fetchPeriods(), fetchAccountingSettings(), fetchAuditLogs()]);
    }

    async function fetchPeriods() {
        const year = parseInt(document.getElementById("periodYearSelect")?.value, 10) || new Date().getFullYear();
        const tbody = document.getElementById("periodsTableBody");
        if (!tbody) return;
        tbody.innerHTML = `<tr><td colspan="6" class="px-5 py-8 text-center text-slate-400 text-xs"><i class="fas fa-circle-notch fa-spin mr-1"></i>Memuat periode tahun buku ${year}...</td></tr>`;

        try {
            const res = await fetch(`${apiBase()}/api/accounting/periods?year=${year}`);
            const periods = await res.json();
            if (!res.ok || !Array.isArray(periods)) {
                tbody.innerHTML = `<tr><td colspan="6" class="px-5 py-8 text-center text-rose-500 text-xs font-bold">Gagal memuat periode akuntansi.</td></tr>`;
                return;
            }
            tbody.innerHTML = periods
                .map((p) => {
                    const isLocked = p.status === "LOCKED" || p.status === "CLOSED";
                    const badge = isLocked
                        ? `<span class="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-rose-50 text-rose-700 border border-rose-200"><i class="fas fa-lock mr-1"></i>${esc(p.status)}</span>`
                        : `<span class="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-emerald-50 text-emerald-700 border border-emerald-200"><i class="fas fa-lock-open mr-1"></i>OPEN</span>`;
                    const sd = p.start_date ? p.start_date.split("T")[0] : "-";
                    const ed = p.end_date ? p.end_date.split("T")[0] : "-";
                    const actorInfo = isLocked
                        ? p.locked_by
                            ? `Dikunci oleh <b>${esc(p.locked_by)}</b>`
                            : "-"
                        : p.unlocked_by
                          ? `Dibuka oleh <b>${esc(p.unlocked_by)}</b>`
                          : "-";
                    const actionBtn = isLocked
                        ? `<button type="button" onclick="unlockAccountingPeriod(${p.ID}, '${esc(p.period_code)}')" class="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-600 text-amber-700 hover:text-white border border-amber-200 font-bold text-[11px] transition-all cursor-pointer"><i class="fas fa-unlock mr-1"></i>Buka Kunci</button>`
                        : `<button type="button" onclick="lockAccountingPeriod(${p.ID}, '${esc(p.period_code)}')" class="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 font-bold text-[11px] transition-all cursor-pointer"><i class="fas fa-lock mr-1"></i>Kunci Periode</button>`;

                    return `
                        <tr class="hover:bg-slate-50/70">
                            <td class="px-5 py-3 font-mono font-extrabold text-slate-800 text-xs">${esc(p.period_code)}</td>
                            <td class="px-5 py-3 font-bold text-slate-700 text-xs">${MONTH_NAMES_ID[p.month] || p.month} ${p.fiscal_year}</td>
                            <td class="px-5 py-3 font-mono text-xs text-slate-500">${sd} s/d ${ed}</td>
                            <td class="px-5 py-3 text-center">${badge}</td>
                            <td class="px-5 py-3 text-xs text-slate-500">
                                <div>${actorInfo}</div>
                                ${p.notes ? `<div class="text-[11px] italic text-slate-400 mt-0.5">${esc(p.notes)}</div>` : ""}
                            </td>
                            <td class="px-5 py-3 text-center whitespace-nowrap">${actionBtn}</td>
                        </tr>
                    `;
                })
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="6" class="px-5 py-8 text-center text-rose-500 text-xs font-bold">Koneksi server terputus.</td></tr>`;
        }
    }

    async function generateFiscalYearPeriods() {
        const year = parseInt(document.getElementById("periodYearSelect")?.value, 10) || new Date().getFullYear();
        try {
            const res = await fetch(`${apiBase()}/api/accounting/periods/generate`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ fiscal_year: year }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                Swal.fire("Berhasil!", data.message || `12 periode Tahun Buku ${year} siap digunakan.`, "success");
                fetchPeriods();
                fetchAuditLogs();
            } else {
                Swal.fire("Gagal", data.error || "Gagal membuat periode tahun buku", "error");
            }
        } catch (e) {
            Swal.fire("Error", "Koneksi server terputus", "error");
        }
    }

    async function lockAccountingPeriod(id, code) {
        const res = await Swal.fire({
            title: `Kunci Periode ${code}?`,
            input: "text",
            inputLabel: "Catatan Penutupan / Audit (Opsional)",
            inputPlaceholder: "Contoh: Tutup buku bulanan setelah rekonsiliasi",
            html: `<p class="text-xs text-slate-500 mt-1">Setelah dikunci, tidak ada jurnal baru/edit/posting yang bisa dimasukkan ke bulan <b>${esc(code)}</b>.</p>`,
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#E11D48",
            confirmButtonText: '<i class="fas fa-lock mr-1"></i> Ya, Kunci Periode',
            cancelButtonText: "Batal",
        });
        if (!res.isConfirmed) return;

        try {
            const apiRes = await fetch(`${apiBase()}/api/accounting/periods/${id}/lock`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ notes: res.value || "" }),
            });
            const data = await apiRes.json().catch(() => ({}));
            if (apiRes.ok) {
                Swal.fire("Terkunci!", data.message || `Periode ${code} berhasil dikunci.`, "success");
                fetchPeriods();
                fetchAuditLogs();
            } else {
                Swal.fire("Gagal Mengunci", data.error || "Pastikan tidak ada jurnal DRAFT tersisa di periode ini.", "error");
            }
        } catch (e) {
            Swal.fire("Error", "Koneksi gagal", "error");
        }
    }

    async function unlockAccountingPeriod(id, code) {
        const res = await Swal.fire({
            title: `Buka Kunci Periode ${code}?`,
            input: "textarea",
            inputLabel: "Alasan Pembukaan Kunci (Wajib untuk Audit Trail — Khusus Super Admin)",
            inputPlaceholder: "Contoh: Koreksi jurnal penyesuaian atas temuan audit eksternal...",
            icon: "question",
            showCancelButton: true,
            confirmButtonColor: "#D97706",
            confirmButtonText: '<i class="fas fa-unlock mr-1"></i> Buka Kunci',
            cancelButtonText: "Batal",
            inputValidator: (v) => (!v || !v.trim() ? "Alasan wajib diisi!" : undefined),
        });
        if (!res.isConfirmed) return;

        try {
            const apiRes = await fetch(`${apiBase()}/api/accounting/periods/${id}/unlock`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reason: res.value.trim() }),
            });
            const data = await apiRes.json().catch(() => ({}));
            if (apiRes.ok) {
                Swal.fire("Dibuka Kembali!", data.message || `Periode ${code} kini berstatus OPEN.`, "success");
                fetchPeriods();
                fetchAuditLogs();
            } else {
                Swal.fire("Ditolak", data.error || "Hanya Super Admin yang dapat membuka kunci periode.", "error");
            }
        } catch (e) {
            Swal.fire("Error", "Koneksi gagal", "error");
        }
    }

    async function fetchAccountingSettings() {
        const container = document.getElementById("accountingSettingsFormBody");
        if (!container) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/settings`);
            const list = await res.json();
            if (!res.ok || !Array.isArray(list)) {
                container.innerHTML = `<p class="text-xs text-rose-500 font-bold">Gagal memuat pengaturan sistem.</p>`;
                return;
            }
            cachedSettings = list;
            const detailAccs = getDetailAccounts();

            container.innerHTML = list
                .map((s) => {
                    if (s.category === "DEFAULT_ACCOUNT") {
                        const opts = detailAccs
                            .map(
                                (a) =>
                                    `<option value="${a.ID}" ${s.account_id === a.ID ? "selected" : ""}>${esc(a.code)} - ${esc(a.name)}</option>`,
                            )
                            .join("");
                        return `
                            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1.5">
                                <label class="block text-xs font-extrabold text-slate-700">${esc(s.label)}</label>
                                <p class="text-[11px] text-slate-400">${esc(s.description || "")}</p>
                                <select data-setting-key="${esc(s.key)}" data-setting-cat="DEFAULT_ACCOUNT" class="setting-input w-full bg-white border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-700 outline-none focus:border-blue-400">
                                    <option value="">-- Pilih Akun Detail --</option>
                                    ${opts}
                                </select>
                            </div>
                        `;
                    }
                    if (s.key === "tax_scheme") {
                        return `
                            <div class="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1.5">
                                <label class="block text-xs font-extrabold text-amber-900"><i class="fas fa-landmark mr-1"></i>${esc(s.label)}</label>
                                <p class="text-[11px] text-amber-700">${esc(s.description || "")}</p>
                                <select data-setting-key="tax_scheme" data-setting-cat="TAX" class="setting-input w-full bg-white border border-amber-300 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none">
                                    <option value="GENERAL_22" ${s.value === "GENERAL_22" ? "selected" : ""}>PPh Badan Umum 22% / Fasilitas Pasal 31E (GENERAL_22)</option>
                                    <option value="UMKM_05" ${s.value === "UMKM_05" ? "selected" : ""}>PP Final UMKM 0,5% dari Omzet (UMKM_05)</option>
                                </select>
                            </div>
                        `;
                    }
                    return `
                        <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1.5">
                            <label class="block text-xs font-extrabold text-slate-700">${esc(s.label)}</label>
                            <p class="text-[11px] text-slate-400">${esc(s.description || "")}</p>
                            <input type="text" data-setting-key="${esc(s.key)}" data-setting-cat="${esc(s.category)}" value="${esc(s.value || "")}" class="setting-input w-full bg-white border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-700 outline-none focus:border-blue-400" />
                        </div>
                    `;
                })
                .join("");
        } catch (err) {
            container.innerHTML = `<p class="text-xs text-rose-500 font-bold">Koneksi server gagal.</p>`;
        }
    }

    async function saveAccountingSettings() {
        const inputs = document.querySelectorAll("#accountingSettingsFormBody .setting-input");
        const payload = [];
        inputs.forEach((el) => {
            const key = el.getAttribute("data-setting-key");
            const cat = el.getAttribute("data-setting-cat");
            if (!key) return;
            if (cat === "DEFAULT_ACCOUNT") {
                const aid = parseInt(el.value, 10);
                if (aid > 0) payload.push({ key, account_id: aid });
            } else {
                payload.push({ key, value: el.value });
            }
        });

        try {
            const res = await fetch(`${apiBase()}/api/accounting/settings`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ settings: payload }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                Swal.fire("Tersimpan!", data.message || "Konfigurasi default akuntansi & pajak diperbarui.", "success");
                fetchAccountingSettings();
                fetchAuditLogs();
            } else {
                Swal.fire("Gagal", data.error || "Gagal menyimpan pengaturan", "error");
            }
        } catch (e) {
            Swal.fire("Error", "Koneksi server terputus", "error");
        }
    }

    async function fetchAuditLogs() {
        const tbody = document.getElementById("auditLogsTableBody");
        if (!tbody) return;
        const entityType = document.getElementById("auditEntityFilter")?.value || "";
        const action = document.getElementById("auditActionFilter")?.value || "";

        const params = new URLSearchParams({ limit: "80" });
        if (entityType) params.append("entity_type", entityType);
        if (action) params.append("action", action);

        try {
            const res = await fetch(`${apiBase()}/api/accounting/audit-logs?${params.toString()}`);
            const logs = await res.json();
            if (!res.ok || !Array.isArray(logs)) {
                tbody.innerHTML = `<tr><td colspan="5" class="px-5 py-8 text-center text-rose-500 text-xs">Gagal memuat audit log.</td></tr>`;
                return;
            }
            if (logs.length === 0) {
                tbody.innerHTML = `<tr><td colspan="5" class="px-5 py-8 text-center text-slate-400 italic text-xs">Belum ada catatan aktivitas audit yang cocok.</td></tr>`;
                return;
            }

            const actionColors = {
                POST: "bg-emerald-50 text-emerald-700 border-emerald-200",
                VOID: "bg-rose-50 text-rose-700 border-rose-200",
                LOCK: "bg-rose-50 text-rose-700 border-rose-200",
                UNLOCK: "bg-amber-50 text-amber-800 border-amber-200",
                CREATE: "bg-blue-50 text-blue-700 border-blue-200",
                UPDATE: "bg-indigo-50 text-indigo-700 border-indigo-200",
                DELETE: "bg-slate-100 text-slate-600 border-slate-200",
            };

            tbody.innerHTML = logs
                .map((l) => {
                    const ts = l.CreatedAt
                        ? new Date(l.CreatedAt).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })
                        : "-";
                    const cls = actionColors[l.action] || "bg-slate-100 text-slate-700 border-slate-200";
                    return `
                        <tr class="hover:bg-slate-50/70">
                            <td class="px-4 py-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">${esc(ts)}</td>
                            <td class="px-4 py-3 text-xs whitespace-nowrap">
                                <span class="font-bold text-slate-800">${esc(l.actor_name || "System")}</span>
                                <span class="ml-1 px-1.5 py-0.5 rounded bg-slate-100 text-[9px] font-bold uppercase text-slate-500">${esc(l.actor_role || "")}</span>
                            </td>
                            <td class="px-4 py-3 text-center whitespace-nowrap">
                                <span class="px-2 py-0.5 rounded-md text-[10px] font-black uppercase border ${cls}">${esc(l.action)}</span>
                            </td>
                            <td class="px-4 py-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                                <span class="font-bold text-slate-800">${esc(l.entity_type)}</span> • ${esc(l.entity_id)}
                            </td>
                            <td class="px-4 py-3 text-xs text-slate-600">${esc(l.summary)}</td>
                        </tr>
                    `;
                })
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="5" class="px-5 py-8 text-center text-rose-500 text-xs">Koneksi terputus.</td></tr>`;
        }
    }

    function populateParentAccountDropdown(selectedParentId = "") {
        const sel = document.getElementById("acc_parent_id");
        if (!sel) return;
        const headers = getHeaderAccounts();
        sel.innerHTML =
            `<option value="">— Tanpa Induk (Top Level) —</option>` +
            headers
                .map(
                    (h) =>
                        `<option value="${h.ID}" ${String(h.ID) === String(selectedParentId) ? "selected" : ""}>${esc(h.code)} - ${esc(h.name)}</option>`,
                )
                .join("");
    }

    // Export public API to window
    window.initFase1Dates = initFase1Dates;
    window.postJournal = postJournal;
    window.voidJournal = voidJournal;
    window.openOpeningBalanceModal = openOpeningBalanceModal;
    window.closeOpeningBalanceModal = closeOpeningBalanceModal;
    window.addOpeningBalanceRow = addOpeningBalanceRow;
    window.removeOpeningBalanceRow = removeOpeningBalanceRow;
    window.calcOpeningBalanceTotals = calcOpeningBalanceTotals;
    window.saveOpeningBalance = saveOpeningBalance;
    window.switchReportSubTab = switchReportSubTab;
    window.toggleReportCompareInputs = toggleReportCompareInputs;
    window.fetchActiveFinancialReport = fetchActiveFinancialReport;
    window.fetchGovernanceTab = fetchGovernanceTab;
    window.fetchPeriods = fetchPeriods;
    window.generateFiscalYearPeriods = generateFiscalYearPeriods;
    window.lockAccountingPeriod = lockAccountingPeriod;
    window.unlockAccountingPeriod = unlockAccountingPeriod;
    window.fetchAccountingSettings = fetchAccountingSettings;
    window.saveAccountingSettings = saveAccountingSettings;
    window.fetchAuditLogs = fetchAuditLogs;
    window.populateParentAccountDropdown = populateParentAccountDropdown;
})();
