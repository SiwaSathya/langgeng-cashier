/**
 * SMARTPOS Akuntansi — Fase 2 (Modul Operasional / Sub-Ledger) Enterprise Controller
 * Mencakup:
 *  1. Kas & Bank (Penerimaan, Pengeluaran, Transfer Antar Kas/Bank, Void) + Rekonsiliasi Bank
 *  2. Pembayaran Parsial AR/AP, Utang Dagang (AP) + Sync Pembelian, Laporan Umur AR & AP Aging
 *  3. Aset Tetap (Dual Penyusutan Komersial vs Fiskal UU PPh Ps. 11 & Pelepasan Aset)
 *  4. Valuasi Persediaan (Average HPP vs GL 1115) & Auto-Journal Stock Opname
 */

(function () {
    "use strict";

    let currentOpSubTab = "treasury";
    let currentAgingMode = "ar"; // "ar" | "ap"
    let activeReconId = null;
    let cachedReconDetail = null;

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
        const formatted = new Intl.NumberFormat("id-ID", {
            style: "currency",
            currency: "IDR",
            maximumFractionDigits: 0,
        }).format(Math.abs(num));
        return num < 0 ? `(${formatted})` : formatted;
    }

    function fmtSignedRp(val) {
        const num = Number(val || 0);
        if (Math.abs(num) < 0.5) return "Rp 0";
        const abs = new Intl.NumberFormat("id-ID", {
            style: "currency",
            currency: "IDR",
            maximumFractionDigits: 0,
        }).format(Math.abs(num));
        return num < 0 ? `-${abs}` : `+${abs}`;
    }

    function fmtDate(iso) {
        if (!iso) return "-";
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso).slice(0, 10);
        return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
    }

    function todayISO() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, "0");
        const d = String(now.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
    }

    function currentPeriodCode() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    }

    function getSelectedLocation() {
        const loc = document.getElementById("globalStoreFilter")?.value || "";
        return loc && loc !== "Semua Toko" ? loc : "";
    }

    function getDetailAccounts() {
        return (window.accountsList || []).filter((a) => !a.is_header);
    }

    function isCashBankAcc(acc) {
        if (!acc || acc.is_header) return false;
        const code = String(acc.code || "").trim();
        const name = String(acc.name || "").toLowerCase();
        if (acc.cash_flow_category === "CASH") return true;
        if (code === "1101" || (code >= "1107" && code <= "1113")) return true;
        return name.includes("kas") || name.includes("bank") || name.includes("bri") || name.includes("bni") || name.includes("bca") || name.includes("mandiri");
    }

    function getCashBankAccounts() {
        return getDetailAccounts().filter(isCashBankAcc);
    }

    function buildAccountOptions(accounts, selectedId = 0, defaultCode = "") {
        return accounts
            .map((a) => {
                const sel =
                    (selectedId && Number(a.ID) === Number(selectedId)) ||
                    (!selectedId && defaultCode && a.code === defaultCode)
                        ? "selected"
                        : "";
                return `<option value="${a.ID}" ${sel}>${esc(a.code)} — ${esc(a.name)}</option>`;
            })
            .join("");
    }

    async function ensureAccountsLoaded() {
        if (Array.isArray(window.accountsList) && window.accountsList.length > 0) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/accounts`);
            const data = await res.json();
            if (Array.isArray(data)) window.accountsList = data;
        } catch (e) {
            console.warn("Gagal memuat COA:", e);
        }
    }

    function initFase2Defaults() {
        const setIfEmpty = (id, val) => {
            const el = document.getElementById(id);
            if (el && !el.value) el.value = val;
        };
        setIfEmpty("agingAsOfDate", todayISO());
        setIfEmpty("depPeriodCodeInput", currentPeriodCode());
    }

    // =========================================================================
    // NAVIGASI SUB-TAB OPERASIONAL (TAB 8)
    // =========================================================================

    function switchOperationalSubTab(subTab) {
        currentOpSubTab = subTab || "treasury";
        const subs = ["treasury", "arap", "assets", "inventory"];
        subs.forEach((s) => {
            const panel = document.getElementById(`op-sub-${s}`);
            const btn = document.getElementById(`btn-op-sub-${s}`);
            if (panel) panel.classList.toggle("hidden", s !== currentOpSubTab);
            if (btn) {
                if (s === currentOpSubTab) {
                    btn.className =
                        "px-3.5 py-2 rounded-xl font-bold text-xs bg-slate-900 text-white shadow-sm flex items-center gap-1.5 cursor-pointer transition-all whitespace-nowrap";
                } else {
                    btn.className =
                        "px-3.5 py-2 rounded-xl font-bold text-xs bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center gap-1.5 cursor-pointer transition-all whitespace-nowrap";
                }
            }
        });
        fetchOperationalTab();
    }

    async function fetchOperationalTab() {
        initFase2Defaults();
        await ensureAccountsLoaded();
        if (currentOpSubTab === "treasury") {
            await Promise.all([fetchCashBankTransactions(), fetchBankReconciliations()]);
        } else if (currentOpSubTab === "arap") {
            await Promise.all([fetchAgingReport(), fetchUtangList()]);
        } else if (currentOpSubTab === "assets") {
            await Promise.all([fetchFixedAssets(), fetchDepreciationLogs()]);
        } else if (currentOpSubTab === "inventory") {
            await fetchInventoryValuation();
        }
    }

    // =========================================================================
    // 1. KAS & BANK + REKONSILIASI BANK
    // =========================================================================

    async function fetchCashBankTransactions() {
        const tbody = document.getElementById("cashBankTableBody");
        if (!tbody) return;
        tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Memuat transaksi kas &amp; bank...</td></tr>`;
        try {
            const txType = document.getElementById("cashBankTypeFilter")?.value || "";
            const loc = getSelectedLocation();
            const qs = new URLSearchParams({ limit: "60" });
            if (txType) qs.set("tx_type", txType);
            if (loc) qs.set("location", loc);

            const res = await fetch(`${apiBase()}/api/accounting/cash-bank?${qs.toString()}`);
            const json = await res.json();
            const list = json.data || [];

            if (list.length === 0) {
                tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Belum ada transaksi Kas &amp; Bank. Klik "Transaksi Baru" untuk mencatat Penerimaan, Pengeluaran, atau Transfer.</td></tr>`;
                return;
            }

            tbody.innerHTML = list
                .map((tx) => {
                    const typeBadge =
                        tx.tx_type === "RECEIPT"
                            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-700">PENERIMAAN</span>`
                            : tx.tx_type === "PAYMENT"
                              ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-700">PENGELUARAN</span>`
                              : `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-100 text-blue-700">TRANSFER</span>`;
                    const isVoid = tx.status === "VOIDED";
                    const statusBadge = isVoid
                        ? `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-slate-200 text-slate-600 line-through">VOIDED</span>`
                        : `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-emerald-50 text-emerald-700 border border-emerald-200">POSTED</span>`;

                    const cashName = tx.cash_account ? `${tx.cash_account.code} ${tx.cash_account.name}` : `#${tx.cash_account_id}`;
                    const counterName = tx.counter_account ? `${tx.counter_account.code} ${tx.counter_account.name}` : `#${tx.counter_account_id}`;

                    return `
                    <tr class="hover:bg-slate-50 ${isVoid ? "opacity-60" : ""}">
                        <td class="px-4 py-3 whitespace-nowrap">
                            <div class="font-mono font-extrabold text-xs text-slate-800">${esc(tx.tx_number)}</div>
                            <div class="text-[10px] text-slate-400">${fmtDate(tx.date)}</div>
                        </td>
                        <td class="px-4 py-3 text-center">${typeBadge}</td>
                        <td class="px-4 py-3 text-xs">
                            <div class="font-bold text-slate-800">${esc(cashName)}</div>
                            <div class="text-[11px] text-slate-500"><i class="fas fa-arrow-right text-[9px] mr-1"></i>${esc(counterName)}</div>
                        </td>
                        <td class="px-4 py-3 text-xs text-slate-700">
                            <div class="font-semibold">${esc(tx.description)}</div>
                            ${tx.reference ? `<div class="text-[10px] font-mono text-blue-600">Ref: ${esc(tx.reference)}</div>` : ""}
                        </td>
                        <td class="px-4 py-3 text-right font-mono font-extrabold text-xs ${tx.tx_type === "RECEIPT" ? "text-emerald-700" : tx.tx_type === "PAYMENT" ? "text-rose-700" : "text-blue-700"}">
                            ${fmtRp(tx.amount)}
                        </td>
                        <td class="px-4 py-3 text-center">${statusBadge}</td>
                        <td class="px-4 py-3 text-center whitespace-nowrap">
                            ${
                                !isVoid
                                    ? `<button type="button" onclick="voidCashBankTx(${tx.ID}, '${esc(tx.tx_number)}')" class="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white font-bold text-[11px] transition-all cursor-pointer" title="Batalkan dengan Jurnal Pembalik"><i class="fas fa-ban mr-1"></i>Void</button>`
                                    : `<span class="text-[10px] text-slate-400 italic">${esc(tx.void_reason || "Dibatalkan")}</span>`
                            }
                        </td>
                    </tr>`;
                })
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-rose-500 font-bold text-xs">Gagal memuat transaksi: ${esc(err.message)}</td></tr>`;
        }
    }

    async function openCashBankModal() {
        await ensureAccountsLoaded();
        const cashAccs = getCashBankAccounts();
        const allDetail = getDetailAccounts();
        if (cashAccs.length === 0) {
            Swal.fire("COA Kosong", "Akun Kas/Bank belum tersedia.", "warning");
            return;
        }

        const cashOpts = buildAccountOptions(cashAccs, 0, "1101");
        const detailOpts = buildAccountOptions(allDetail, 0, "6102");
        const cashDestOpts = buildAccountOptions(cashAccs, 0, "1112");

        const { value: form } = await Swal.fire({
            title: "Transaksi Kas & Bank",
            width: "560px",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tipe Transaksi</label>
                        <select id="sw_cb_type" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">
                            <option value="RECEIPT">Penerimaan Kas / Bank</option>
                            <option value="PAYMENT">Pengeluaran Kas / Bank</option>
                            <option value="TRANSFER">Transfer Antar Kas / Bank</option>
                        </select>
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tanggal</label>
                        <input type="date" id="sw_cb_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                </div>
                <div>
                    <label id="sw_cb_cash_label" class="block font-bold text-slate-600 mb-1">Akun Kas / Bank Utama</label>
                    <select id="sw_cb_cash" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">${cashOpts}</select>
                </div>
                <div>
                    <label id="sw_cb_counter_label" class="block font-bold text-slate-600 mb-1">Akun Lawan (Pendapatan / Beban / Lainnya)</label>
                    <select id="sw_cb_counter" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">${detailOpts}</select>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Nominal (Rp)</label>
                        <input type="number" id="sw_cb_amount" min="1" step="1" placeholder="500000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">No. Referensi / Bukti</label>
                        <input type="text" id="sw_cb_ref" placeholder="BKM/BKK/TRF-001" class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Keterangan</label>
                    <input type="text" id="sw_cb_desc" placeholder="Uraian transaksi kas / bank..." class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            didOpen: () => {
                const typeSel = document.getElementById("sw_cb_type");
                const cashLbl = document.getElementById("sw_cb_cash_label");
                const counterLbl = document.getElementById("sw_cb_counter_label");
                const counterSel = document.getElementById("sw_cb_counter");
                const syncLabels = () => {
                    const t = typeSel.value;
                    if (t === "TRANSFER") {
                        cashLbl.textContent = "Akun Kas / Bank Sumber (Kredit)";
                        counterLbl.textContent = "Akun Kas / Bank Tujuan (Debet)";
                        counterSel.innerHTML = cashDestOpts;
                    } else if (t === "RECEIPT") {
                        cashLbl.textContent = "Akun Kas / Bank Penerima (Debet)";
                        counterLbl.textContent = "Akun Lawan / Sumber Dana (Kredit)";
                        counterSel.innerHTML = detailOpts;
                    } else {
                        cashLbl.textContent = "Akun Kas / Bank Pembayar (Kredit)";
                        counterLbl.textContent = "Akun Lawan / Tujuan Biaya (Debet)";
                        counterSel.innerHTML = detailOpts;
                    }
                };
                typeSel.addEventListener("change", syncLabels);
                syncLabels();
            },
            showCancelButton: true,
            confirmButtonText: "Simpan & Posting Jurnal",
            cancelButtonText: "Batal",
            preConfirm: () => {
                const amount = Number(document.getElementById("sw_cb_amount").value || 0);
                const cashId = Number(document.getElementById("sw_cb_cash").value || 0);
                const counterId = Number(document.getElementById("sw_cb_counter").value || 0);
                if (amount <= 0) {
                    Swal.showValidationMessage("Nominal harus lebih dari 0");
                    return false;
                }
                if (cashId === counterId) {
                    Swal.showValidationMessage("Akun kas/bank dan akun lawan tidak boleh sama");
                    return false;
                }
                return {
                    tx_type: document.getElementById("sw_cb_type").value,
                    date: document.getElementById("sw_cb_date").value,
                    cash_account_id: cashId,
                    counter_account_id: counterId,
                    amount,
                    reference: document.getElementById("sw_cb_ref").value.trim(),
                    description: document.getElementById("sw_cb_desc").value.trim(),
                    location: getSelectedLocation() || "Toko Utama",
                };
            },
        });

        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/cash-bank`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menyimpan transaksi kas/bank");
            Swal.fire("Berhasil", `Transaksi ${json.data?.tx_number || ""} berhasil diposting ke Buku Besar.`, "success");
            fetchCashBankTransactions();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function voidCashBankTx(id, txNo) {
        const { value: reason } = await Swal.fire({
            title: `Void Transaksi ${txNo}?`,
            text: "Sistem akan otomatis membuat Jurnal Pembalik (Reversing Entry) di Buku Besar.",
            input: "text",
            inputPlaceholder: "Alasan pembatalan (misal: salah nominal/bank)...",
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Ya, Void & Buat Jurnal Pembalik",
            cancelButtonText: "Batal",
        });
        if (reason === undefined) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/cash-bank/${id}/void`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reason: reason || "Pembatalan transaksi kas/bank" }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal void transaksi");
            Swal.fire("Berhasil", "Transaksi dibatalkan & jurnal pembalik telah dibuat.", "success");
            fetchCashBankTransactions();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    // --- REKONSILIASI BANK ---

    async function fetchBankReconciliations() {
        const container = document.getElementById("bankReconListContainer");
        if (!container) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations`);
            const json = await res.json();
            const list = json.data || [];
            if (list.length === 0) {
                container.innerHTML = `<div class="text-xs text-slate-400 font-semibold py-4 text-center">Belum ada sesi rekonsiliasi bank. Klik "Sesi Rekonsiliasi Baru" untuk memulai.</div>`;
                const ws = document.getElementById("bankReconWorkspace");
                if (ws) ws.classList.add("hidden");
                return;
            }
            container.innerHTML = list
                .map((r) => {
                    const activeCls = Number(activeReconId) === Number(r.ID) ? "ring-2 ring-blue-600 bg-blue-50/50" : "bg-slate-50 hover:bg-slate-100";
                    const accLbl = r.account ? `${r.account.code} - ${r.account.name}` : `Akun #${r.account_id}`;
                    const badge =
                        r.status === "RECONCILED"
                            ? `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-emerald-100 text-emerald-700">RECONCILED</span>`
                            : `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-amber-100 text-amber-700">DRAFT</span>`;
                    return `
                    <button type="button" onclick="openBankReconDetail(${r.ID})" class="text-left p-3 rounded-xl border border-slate-200 transition-all cursor-pointer ${activeCls}">
                        <div class="flex items-center justify-between gap-2">
                            <span class="font-extrabold text-xs text-slate-800">${esc(accLbl)}</span>
                            ${badge}
                        </div>
                        <div class="text-[11px] text-slate-500 mt-1">Per ${fmtDate(r.statement_date)} | Saldo RK: <span class="font-mono font-bold text-slate-700">${fmtRp(r.statement_ending_balance)}</span></div>
                        <div class="text-[10px] mt-0.5 font-mono ${Math.abs(r.difference) < 0.01 ? "text-emerald-600 font-bold" : "text-rose-600 font-bold"}">
                            Selisih: ${fmtRp(r.difference)}
                        </div>
                    </button>`;
                })
                .join("");

            if (activeReconId) {
                await openBankReconDetail(activeReconId);
            }
        } catch (err) {
            container.innerHTML = `<div class="text-xs text-rose-500 font-bold py-3">Gagal memuat rekonsiliasi: ${esc(err.message)}</div>`;
        }
    }

    async function openCreateBankReconModal() {
        await ensureAccountsLoaded();
        const bankAccs = getCashBankAccounts();
        const { value: form } = await Swal.fire({
            title: "Sesi Rekonsiliasi Bank Baru",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Akun Bank / Kas</label>
                    <select id="sw_rec_acc" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">${buildAccountOptions(bankAccs, 0, "1112")}</select>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tanggal Rekening Koran</label>
                        <input type="date" id="sw_rec_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Saldo Akhir Rekening Koran (Rp)</label>
                        <input type="number" id="sw_rec_bal" value="0" step="1" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Catatan</label>
                    <input type="text" id="sw_rec_notes" placeholder="Rekonsiliasi bulanan..." class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Buat Sesi",
            cancelButtonText: "Batal",
            preConfirm: () => ({
                account_id: Number(document.getElementById("sw_rec_acc").value),
                statement_date: document.getElementById("sw_rec_date").value,
                statement_ending_balance: Number(document.getElementById("sw_rec_bal").value || 0),
                notes: document.getElementById("sw_rec_notes").value.trim(),
            }),
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal membuat sesi rekonsiliasi");
            activeReconId = json.data?.reconciliation?.ID || null;
            await fetchBankReconciliations();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function openBankReconDetail(id) {
        activeReconId = id;
        const ws = document.getElementById("bankReconWorkspace");
        if (!ws) return;
        ws.classList.remove("hidden");
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations/${id}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Sesi tidak ditemukan");
            cachedReconDetail = json.data;
            renderBankReconWorkspace(json.data);
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    function renderBankReconWorkspace(detail) {
        const rec = detail.reconciliation;
        const books = detail.book_lines || [];
        const lines = rec.lines || [];
        const isFinal = rec.status === "RECONCILED";

        const headerEl = document.getElementById("bankReconHeaderInfo");
        if (headerEl) {
            const accLbl = rec.account ? `${rec.account.code} - ${rec.account.name}` : `#${rec.account_id}`;
            headerEl.innerHTML = `
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <div class="text-sm font-extrabold text-slate-800">${esc(accLbl)} — Per ${fmtDate(rec.statement_date)}</div>
                        <div class="text-xs text-slate-500 mt-0.5">
                            Saldo RK: <strong class="font-mono text-slate-800">${fmtRp(rec.statement_ending_balance)}</strong> |
                            Saldo Buku GL: <strong class="font-mono text-slate-800">${fmtRp(rec.book_ending_balance)}</strong> |
                            Selisih: <strong class="font-mono ${detail.is_balanced ? "text-emerald-600" : "text-rose-600"}">${fmtRp(rec.difference)}</strong>
                            ${detail.is_balanced ? `<span class="ml-1 px-2 py-0.5 rounded-full text-[9px] font-black bg-emerald-100 text-emerald-700">SEIMBANG</span>` : ""}
                        </div>
                    </div>
                    <div class="flex flex-wrap gap-2">
                        ${
                            !isFinal
                                ? `<button type="button" onclick="openAddBankLineModal()" class="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs cursor-pointer"><i class="fas fa-plus mr-1"></i>Baris Rekening Koran</button>
                                   <button type="button" onclick="runAutoMatchBankRecon()" class="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs cursor-pointer"><i class="fas fa-wand-magic-sparkles mr-1"></i>Auto-Match</button>
                                   <button type="button" onclick="finalizeBankRecon()" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer"><i class="fas fa-check-double mr-1"></i>Finalisasi</button>`
                                : `<span class="px-3 py-1.5 rounded-xl bg-emerald-100 text-emerald-800 font-black text-xs"><i class="fas fa-lock mr-1"></i>TEREKONSILIASI (${esc(rec.reconciled_by || "-")})</span>`
                        }
                    </div>
                </div>`;
        }

        const stmtBody = document.getElementById("bankReconStmtBody");
        if (stmtBody) {
            if (lines.length === 0) {
                stmtBody.innerHTML = `<tr><td colspan="4" class="px-3 py-6 text-center text-slate-400 text-xs">Belum ada mutasi rekening koran. Klik "+ Baris Rekening Koran".</td></tr>`;
            } else {
                stmtBody.innerHTML = lines
                    .map((l) => {
                        const matchBtn = isFinal
                            ? l.is_matched
                                ? `<span class="text-emerald-600 font-bold text-[10px]">Matched</span>`
                                : `<span class="text-slate-400 text-[10px]">-</span>`
                            : l.is_matched
                              ? `<button type="button" onclick="unmatchBankLine(${l.ID})" class="px-2 py-0.5 rounded bg-amber-100 text-amber-700 font-bold text-[10px] cursor-pointer">Unmatch</button>`
                              : `<button type="button" onclick="promptMatchBankLine(${l.ID}, ${l.amount})" class="px-2 py-0.5 rounded bg-blue-100 text-blue-700 font-bold text-[10px] cursor-pointer">Match</button>
                                 <button type="button" onclick="deleteBankLine(${l.ID})" class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-600 font-bold text-[10px] cursor-pointer ml-1"><i class="fas fa-trash"></i></button>`;
                        return `
                        <tr class="${l.is_matched ? "bg-emerald-50/40" : ""}">
                            <td class="px-3 py-2 text-[11px] whitespace-nowrap">${fmtDate(l.tx_date)}</td>
                            <td class="px-3 py-2 text-[11px]">
                                <div class="font-bold text-slate-700">${esc(l.description)}</div>
                                ${l.reference ? `<div class="text-[10px] font-mono text-slate-400">${esc(l.reference)}</div>` : ""}
                            </td>
                            <td class="px-3 py-2 text-right font-mono font-bold text-[11px] ${l.amount >= 0 ? "text-emerald-700" : "text-rose-700"}">${fmtSignedRp(l.amount)}</td>
                            <td class="px-3 py-2 text-center whitespace-nowrap">${matchBtn}</td>
                        </tr>`;
                    })
                    .join("");
            }
        }

        const bookBody = document.getElementById("bankReconBookBody");
        if (bookBody) {
            if (books.length === 0) {
                bookBody.innerHTML = `<tr><td colspan="4" class="px-3 py-6 text-center text-slate-400 text-xs">Tidak ada mutasi GL buku bank hingga tanggal ini.</td></tr>`;
            } else {
                bookBody.innerHTML = books
                    .map(
                        (b) => `
                        <tr class="${b.is_matched ? "bg-emerald-50/40" : ""}">
                            <td class="px-3 py-2 text-[11px] whitespace-nowrap">${fmtDate(b.date)}</td>
                            <td class="px-3 py-2 text-[11px]">
                                <div class="font-mono font-bold text-slate-700">${esc(b.entry_number)}</div>
                                <div class="text-[10px] text-slate-500">${esc(b.description)}</div>
                            </td>
                            <td class="px-3 py-2 text-right font-mono font-bold text-[11px] ${b.signed_amount >= 0 ? "text-emerald-700" : "text-rose-700"}">${fmtSignedRp(b.signed_amount)}</td>
                            <td class="px-3 py-2 text-center">
                                ${b.is_matched ? `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-emerald-100 text-emerald-700">MATCHED</span>` : `<span class="px-2 py-0.5 rounded-full text-[9px] font-bold bg-slate-100 text-slate-500">OPEN</span>`}
                            </td>
                        </tr>`,
                    )
                    .join("");
            }
        }
    }

    async function openAddBankLineModal() {
        if (!activeReconId) return;
        const { value: form } = await Swal.fire({
            title: "Tambah Mutasi Rekening Koran",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tanggal Mutasi</label>
                        <input type="date" id="sw_bl_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Nominal (+ Setor / - Tarik)</label>
                        <input type="number" id="sw_bl_amt" placeholder="1500000 atau -400000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Keterangan Rekening Koran</label>
                    <input type="text" id="sw_bl_desc" placeholder="CR TRF / DB BIAYA LISTRIK..." class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Referensi (Opsional)</label>
                    <input type="text" id="sw_bl_ref" placeholder="REF-001" class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Tambah",
            preConfirm: () => {
                const amount = Number(document.getElementById("sw_bl_amt").value || 0);
                if (amount === 0) {
                    Swal.showValidationMessage("Nominal tidak boleh 0 (isi positif untuk uang masuk, negatif untuk uang keluar)");
                    return false;
                }
                return {
                    tx_date: document.getElementById("sw_bl_date").value,
                    amount,
                    description: document.getElementById("sw_bl_desc").value.trim() || "Mutasi Rekening Koran",
                    reference: document.getElementById("sw_bl_ref").value.trim(),
                };
            },
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations/${activeReconId}/lines`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menambah baris");
            cachedReconDetail = json.data;
            renderBankReconWorkspace(json.data);
            fetchBankReconciliations();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function deleteBankLine(lineId) {
        if (!activeReconId) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations/${activeReconId}/lines/${lineId}`, {
                method: "DELETE",
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal hapus baris");
            cachedReconDetail = json.data;
            renderBankReconWorkspace(json.data);
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function promptMatchBankLine(lineId, amount) {
        if (!activeReconId || !cachedReconDetail) return;
        const openBooks = (cachedReconDetail.book_lines || []).filter((b) => !b.is_matched);
        if (openBooks.length === 0) {
            Swal.fire("Tidak Ada Kandidat", "Seluruh baris buku bank sudah cocok atau belum ada mutasi.", "info");
            return;
        }
        const opts = openBooks
            .map(
                (b) =>
                    `<option value="${b.journal_item_id}">${esc(b.entry_number)} | ${fmtDate(b.date)} | ${fmtSignedRp(b.signed_amount)} — ${esc(b.description)}</option>`,
            )
            .join("");

        const { value: jItemId } = await Swal.fire({
            title: "Cocokkan dengan Buku Bank",
            html: `<div class="text-left text-xs space-y-2">
                <div>Nominal Rekening Koran: <strong class="font-mono">${fmtSignedRp(amount)}</strong></div>
                <select id="sw_match_jitem" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">${opts}</select>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Cocokkan",
            preConfirm: () => Number(document.getElementById("sw_match_jitem").value),
        });
        if (!jItemId) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations/${activeReconId}/match`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ statement_line_id: lineId, journal_item_id: jItemId }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal mencocokkan");
            cachedReconDetail = json.data;
            renderBankReconWorkspace(json.data);
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function unmatchBankLine(lineId) {
        if (!activeReconId) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations/${activeReconId}/match`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ statement_line_id: lineId, journal_item_id: null }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal unmatch");
            cachedReconDetail = json.data;
            renderBankReconWorkspace(json.data);
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function runAutoMatchBankRecon() {
        if (!activeReconId) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations/${activeReconId}/auto-match`, {
                method: "POST",
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal auto-match");
            cachedReconDetail = json.data;
            renderBankReconWorkspace(json.data);
            Swal.fire("Auto-Match Selesai", `${json.matched_count || 0} baris rekening koran dicocokkan otomatis.`, "success");
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function finalizeBankRecon() {
        if (!activeReconId) return;
        const ok = await Swal.fire({
            title: "Finalisasi Rekonsiliasi Bank?",
            text: "Pastikan selisih saldo sudah Rp 0. Setelah difinalisasi sesi akan terkunci.",
            icon: "question",
            showCancelButton: true,
            confirmButtonText: "Ya, Finalisasi",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/bank-reconciliations/${activeReconId}/finalize`, {
                method: "POST",
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal finalisasi");
            cachedReconDetail = json.data;
            renderBankReconWorkspace(json.data);
            fetchBankReconciliations();
            Swal.fire("Terekonsiliasi", "Rekonsiliasi bank berhasil difinalisasi.", "success");
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    // =========================================================================
    // 2. AR/AP AGING + UTANG DAGANG + PEMBAYARAN PARSIAL
    // =========================================================================

    function setAgingMode(mode) {
        currentAgingMode = mode === "ap" ? "ap" : "ar";
        const arBtn = document.getElementById("btnAgingModeAR");
        const apBtn = document.getElementById("btnAgingModeAP");
        if (arBtn) {
            arBtn.className =
                currentAgingMode === "ar"
                    ? "px-3.5 py-2 rounded-xl font-bold text-xs bg-blue-600 text-white cursor-pointer"
                    : "px-3.5 py-2 rounded-xl font-bold text-xs bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer";
        }
        if (apBtn) {
            apBtn.className =
                currentAgingMode === "ap"
                    ? "px-3.5 py-2 rounded-xl font-bold text-xs bg-blue-600 text-white cursor-pointer"
                    : "px-3.5 py-2 rounded-xl font-bold text-xs bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer";
        }
        fetchAgingReport();
    }

    async function fetchAgingReport() {
        const partyBody = document.getElementById("agingPartyTableBody");
        const detailBody = document.getElementById("agingDetailTableBody");
        if (!partyBody) return;
        partyBody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400 text-xs font-bold">Menghitung umur ${currentAgingMode === "ar" ? "piutang" : "utang"}...</td></tr>`;
        try {
            const asOf = document.getElementById("agingAsOfDate")?.value || todayISO();
            const loc = getSelectedLocation();
            const qs = new URLSearchParams({ as_of_date: asOf });
            if (loc) qs.set("location", loc);

            const ep = currentAgingMode === "ap" ? "ap-aging" : "ar-aging";
            const res = await fetch(`${apiBase()}/api/accounting/reports/${ep}?${qs.toString()}`);
            const json = await res.json();
            const r = json.data || {};

            const setTxt = (id, v) => {
                const el = document.getElementById(id);
                if (el) el.textContent = v;
            };
            setTxt("agingCard0_30", fmtRp(r.bucket_0_30 || 0));
            setTxt("agingCard31_60", fmtRp(r.bucket_31_60 || 0));
            setTxt("agingCard61_90", fmtRp(r.bucket_61_90 || 0));
            setTxt("agingCardOver90", fmtRp(r.bucket_over_90 || 0));
            setTxt("agingCardTotal", fmtRp(r.total_outstanding || 0));

            const parties = r.by_party || [];
            if (parties.length === 0) {
                partyBody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400 text-xs font-bold">Tidak ada saldo ${currentAgingMode === "ar" ? "piutang" : "utang"} yang belum lunas.</td></tr>`;
            } else {
                partyBody.innerHTML = parties
                    .map(
                        (p) => `
                        <tr class="hover:bg-slate-50">
                            <td class="px-4 py-2.5 font-bold text-slate-800">${esc(p.party_name)} <span class="text-[10px] text-slate-400 font-normal">(${p.invoice_count} faktur)</span></td>
                            <td class="px-4 py-2.5 text-right font-mono">${fmtRp(p.bucket_0_30)}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-amber-700">${fmtRp(p.bucket_31_60)}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-orange-700">${fmtRp(p.bucket_61_90)}</td>
                            <td class="px-4 py-2.5 text-right font-mono font-bold text-rose-700">${fmtRp(p.bucket_over_90)}</td>
                            <td class="px-4 py-2.5 text-right font-mono font-extrabold text-slate-900">${fmtRp(p.total_outstanding)}</td>
                        </tr>`,
                    )
                    .join("");
            }

            if (detailBody) {
                const details = r.details || [];
                if (details.length === 0) {
                    detailBody.innerHTML = `<tr><td colspan="6" class="px-4 py-5 text-center text-slate-400 text-xs">Tidak ada rincian faktur.</td></tr>`;
                } else {
                    detailBody.innerHTML = details
                        .map((d) => {
                            const bCls =
                                d.bucket === ">90"
                                    ? "bg-rose-100 text-rose-700"
                                    : d.bucket === "61-90"
                                      ? "bg-orange-100 text-orange-700"
                                      : d.bucket === "31-60"
                                        ? "bg-amber-100 text-amber-700"
                                        : "bg-emerald-100 text-emerald-700";
                            return `
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-bold text-slate-700">${esc(d.party_name)}</td>
                                <td class="px-4 py-2 font-mono text-blue-600 font-bold">${esc(d.invoice_no || "-")}</td>
                                <td class="px-4 py-2 whitespace-nowrap">${esc(d.invoice_date)}</td>
                                <td class="px-4 py-2 text-center font-bold">${d.age_days} hr</td>
                                <td class="px-4 py-2 text-center"><span class="px-2 py-0.5 rounded-full text-[10px] font-black ${bCls}">${esc(d.bucket)} hr</span></td>
                                <td class="px-4 py-2 text-right font-mono font-extrabold text-slate-800">${fmtRp(d.outstanding)}</td>
                            </tr>`;
                        })
                        .join("");
                }
            }
        } catch (err) {
            partyBody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-rose-500 text-xs font-bold">Gagal memuat laporan aging: ${esc(err.message)}</td></tr>`;
        }
    }

    async function fetchUtangList() {
        const tbody = document.getElementById("utangTableBody");
        if (!tbody) return;
        tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Memuat data utang dagang...</td></tr>`;
        try {
            const search = document.getElementById("utangSearchInput")?.value || "";
            const status = document.getElementById("utangStatusFilter")?.value || "";
            const loc = getSelectedLocation();
            const qs = new URLSearchParams({ limit: "100" });
            if (search) qs.set("search", search);
            if (status) qs.set("status", status);
            if (loc) qs.set("location", loc);

            const res = await fetch(`${apiBase()}/api/accounting/utang?${qs.toString()}`);
            const json = await res.json();
            const list = json.data || [];

            if (list.length === 0) {
                tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Belum ada data Utang Dagang. Gunakan "Sync Pembelian Tempo" atau "Tambah Utang Manual".</td></tr>`;
                return;
            }

            tbody.innerHTML = list
                .map((u) => {
                    const isLunas = u.status === "Lunas" || Number(u.saldo_akhir || 0) <= 0.01;
                    return `
                    <tr class="hover:bg-slate-50">
                        <td class="px-4 py-2.5 whitespace-nowrap">
                            <div class="font-bold text-slate-700">${fmtDate(u.tanggal)}</div>
                            ${u.due_date ? `<div class="text-[10px] text-slate-400">JT: ${fmtDate(u.due_date)}</div>` : ""}
                        </td>
                        <td class="px-4 py-2.5 font-bold text-slate-800">
                            <div>${esc(u.supplier_name)}</div>
                            ${u.keterangan ? `<div class="text-[10px] text-slate-400 font-normal italic">${esc(u.keterangan)}</div>` : ""}
                        </td>
                        <td class="px-4 py-2.5 font-mono text-xs font-bold text-blue-600">${esc(u.purchase_nota || "-")}</td>
                        <td class="px-4 py-2.5 text-right font-mono text-rose-700 font-bold">${fmtRp(u.kredit)}</td>
                        <td class="px-4 py-2.5 text-right font-mono text-emerald-700 font-bold">${fmtRp(u.debet)}</td>
                        <td class="px-4 py-2.5 text-right font-mono font-extrabold text-slate-900">${fmtRp(u.saldo_akhir)}</td>
                        <td class="px-4 py-2.5 text-center">
                            <div class="flex flex-col items-center gap-1">
                                <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${isLunas ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}">${esc(u.status)}</span>
                                ${u.is_manual ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-black bg-purple-50 text-purple-700 border border-purple-200">Manual</span>` : `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-sky-50 text-sky-700 border border-sky-200">Otomatis</span>`}
                            </div>
                        </td>
                        <td class="px-4 py-2.5 text-center whitespace-nowrap">
                            <div class="inline-flex items-center gap-1">
                                ${
                                    !isLunas
                                        ? `<button type="button" onclick="openAPPaymentModal(${u.ID}, '${esc(u.supplier_name)}', ${Number(u.saldo_akhir || 0)})" class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white font-bold text-[11px] cursor-pointer transition-all" title="Bayar Utang (Parsial / Lunas)"><i class="fas fa-money-bill-wave mr-1"></i>Bayar</button>`
                                        : ""
                                }
                                <button type="button" onclick="deleteUtangItem(${u.ID})" class="w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white inline-flex items-center justify-center cursor-pointer transition-all" title="Hapus"><i class="fas fa-trash text-[10px]"></i></button>
                            </div>
                        </td>
                    </tr>`;
                })
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-6 text-center text-rose-500 font-bold text-xs">Gagal memuat utang: ${esc(err.message)}</td></tr>`;
        }
    }

    async function syncUtangFromPurchases() {
        try {
            const res = await fetch(`${apiBase()}/api/accounting/utang/sync`, { method: "POST" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal sinkronisasi utang");
            Swal.fire("Sync Utang Selesai", `${json.synced_count || 0} faktur pembelian tempo disinkronkan (data manual tetap aman).`, "success");
            fetchUtangList();
            if (currentAgingMode === "ap") fetchAgingReport();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function openCreateUtangModal() {
        const { value: form } = await Swal.fire({
            title: "Tambah Utang Dagang Manual",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Nama Supplier / Vendor</label>
                    <input type="text" id="sw_ap_sup" placeholder="PT Distributor Elektronik" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">No. Faktur / Nota</label>
                        <input type="text" id="sw_ap_nota" placeholder="INV-SUP-001" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Total Utang (Rp)</label>
                        <input type="number" id="sw_ap_amt" min="1" placeholder="5000000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tanggal Faktur</label>
                        <input type="date" id="sw_ap_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Jatuh Tempo (Opsional)</label>
                        <input type="date" id="sw_ap_due" class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Keterangan</label>
                    <input type="text" id="sw_ap_notes" placeholder="Pembelian tempo 30 hari..." class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Simpan Utang",
            preConfirm: () => {
                const sup = document.getElementById("sw_ap_sup").value.trim();
                const amt = Number(document.getElementById("sw_ap_amt").value || 0);
                if (!sup) {
                    Swal.showValidationMessage("Nama supplier wajib diisi");
                    return false;
                }
                if (amt <= 0) {
                    Swal.showValidationMessage("Nominal utang harus > 0");
                    return false;
                }
                return {
                    supplier_name: sup,
                    purchase_nota: document.getElementById("sw_ap_nota").value.trim(),
                    tanggal: document.getElementById("sw_ap_date").value,
                    due_date: document.getElementById("sw_ap_due").value,
                    kredit: amt,
                    location: getSelectedLocation() || "Toko Utama",
                    keterangan: document.getElementById("sw_ap_notes").value.trim(),
                };
            },
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/utang`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menyimpan utang");
            Swal.fire("Berhasil", "Utang dagang manual tersimpan.", "success");
            fetchUtangList();
            if (currentAgingMode === "ap") fetchAgingReport();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function deleteUtangItem(id) {
        const ok = await Swal.fire({
            title: "Hapus data utang dagang ini?",
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Hapus",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/utang/${id}`, { method: "DELETE" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menghapus utang");
            fetchUtangList();
            if (currentAgingMode === "ap") fetchAgingReport();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function openSubLedgerPaymentModal(kind, id, partyName, remaining) {
        await ensureAccountsLoaded();
        const cashAccs = getCashBankAccounts();
        const isAR = kind === "AR";
        const { value: form } = await Swal.fire({
            title: isAR ? `Terima Pembayaran Piutang` : `Bayar Utang Dagang`,
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <div class="font-extrabold text-slate-800">${esc(partyName)}</div>
                    <div class="text-slate-500 mt-0.5">Sisa Tagihan: <strong class="font-mono text-rose-600">${fmtRp(remaining)}</strong></div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tanggal Bayar</label>
                        <input type="date" id="sw_pay_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Nominal Bayar (Parsial/Lunas)</label>
                        <input type="number" id="sw_pay_amt" value="${Math.round(remaining)}" min="1" max="${Math.ceil(remaining)}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">${isAR ? "Masuk ke Akun Kas / Bank (Debet)" : "Bayar dari Akun Kas / Bank (Kredit)"}</label>
                    <select id="sw_pay_acc" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">${buildAccountOptions(cashAccs, 0, "1101")}</select>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Catatan / Bukti Transfer</label>
                    <input type="text" id="sw_pay_notes" placeholder="Cicilan / Pelunasan..." class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Catat Pembayaran & Posting Jurnal",
            preConfirm: () => {
                const amount = Number(document.getElementById("sw_pay_amt").value || 0);
                if (amount <= 0) {
                    Swal.showValidationMessage("Nominal pembayaran harus > 0");
                    return false;
                }
                return {
                    date: document.getElementById("sw_pay_date").value,
                    amount,
                    cash_account_id: Number(document.getElementById("sw_pay_acc").value),
                    notes: document.getElementById("sw_pay_notes").value.trim(),
                    location: getSelectedLocation() || "Toko Utama",
                };
            },
        });
        if (!form) return;
        try {
            const ep = isAR ? `piutang/${id}/payment` : `utang/${id}/payment`;
            const res = await fetch(`${apiBase()}/api/accounting/${ep}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal mencatat pembayaran");
            Swal.fire(
                "Pembayaran Tercatat",
                `Jurnal otomatis ${json.journal?.entry_number || ""} telah diposting ke Buku Besar.`,
                "success",
            );
            if (isAR && typeof window.fetchPiutang === "function") window.fetchPiutang();
            if (!isAR) fetchUtangList();
            fetchAgingReport();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    function openARPaymentModal(id, name, remaining) {
        return openSubLedgerPaymentModal("AR", id, name, remaining);
    }

    function openAPPaymentModal(id, name, remaining) {
        return openSubLedgerPaymentModal("AP", id, name, remaining);
    }

    // =========================================================================
    // 3. ASET TETAP (DUAL PENYUSUTAN KOMERSIAL VS FISKAL & PELEPASAN)
    // =========================================================================

    async function fetchFixedAssets() {
        const tbody = document.getElementById("fixedAssetsTableBody");
        if (!tbody) return;
        tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Memuat daftar aset tetap...</td></tr>`;
        try {
            const loc = getSelectedLocation();
            const qs = new URLSearchParams();
            if (loc) qs.set("location", loc);

            const res = await fetch(`${apiBase()}/api/accounting/fixed-assets?${qs.toString()}`);
            const json = await res.json();
            const list = json.data || [];

            let totCost = 0,
                totNBVComm = 0,
                totNBVFisc = 0,
                totAccum = 0;
            list.forEach((a) => {
                if (a.status === "ACTIVE") {
                    totCost += Number(a.acquisition_cost || 0);
                    totNBVComm += Number(a.book_value_commercial || 0);
                    totNBVFisc += Number(a.book_value_fiscal || 0);
                    totAccum += Number(a.accumulated_commercial_dep || 0);
                }
            });
            const setTxt = (id, v) => {
                const el = document.getElementById(id);
                if (el) el.textContent = v;
            };
            setTxt("faCardCost", fmtRp(totCost));
            setTxt("faCardNBVComm", fmtRp(totNBVComm));
            setTxt("faCardNBVFisc", fmtRp(totNBVFisc));
            setTxt("faCardAccum", fmtRp(totAccum));

            if (list.length === 0) {
                tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Belum ada aset tetap terdaftar. Klik "Registrasi Aset Tetap".</td></tr>`;
                return;
            }

            tbody.innerHTML = list
                .map((a) => {
                    const isDisposed = a.status === "DISPOSED";
                    return `
                    <tr class="hover:bg-slate-50 ${isDisposed ? "opacity-65 bg-slate-50/50" : ""}">
                        <td class="px-4 py-2.5">
                            <div class="font-mono font-extrabold text-xs text-blue-700">${esc(a.asset_code)}</div>
                            <div class="font-bold text-slate-800 text-xs">${esc(a.name)}</div>
                            <div class="text-[10px] text-slate-400">${esc(a.category)} • Perolehan ${fmtDate(a.acquisition_date)}</div>
                        </td>
                        <td class="px-4 py-2.5 text-[11px]">
                            <div class="font-bold text-slate-700">${a.commercial_method === "DECLINING_BALANCE" ? "Saldo Menurun" : "Garis Lurus"}</div>
                            <div class="text-slate-400">${a.commercial_useful_life_months} bln (Residu ${fmtRp(a.residual_value)})</div>
                        </td>
                        <td class="px-4 py-2.5 text-[11px]">
                            <div class="font-bold text-indigo-700">${esc(a.fiscal_group)}</div>
                            <div class="text-slate-400">${a.fiscal_method === "DECLINING_BALANCE" ? "Saldo Menurun" : "Garis Lurus"} • ${a.fiscal_useful_life_months} bln</div>
                        </td>
                        <td class="px-4 py-2.5 text-right font-mono font-bold text-xs">${fmtRp(a.acquisition_cost)}</td>
                        <td class="px-4 py-2.5 text-right font-mono font-extrabold text-xs text-slate-900">${fmtRp(a.book_value_commercial)}</td>
                        <td class="px-4 py-2.5 text-right font-mono font-bold text-xs text-indigo-700">${fmtRp(a.book_value_fiscal)}</td>
                        <td class="px-4 py-2.5 text-center">
                            ${
                                isDisposed
                                    ? `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-slate-200 text-slate-700">DISPOSED</span>
                                       <div class="text-[10px] font-mono mt-0.5 ${a.disposal_gain_loss >= 0 ? "text-emerald-600" : "text-rose-600"}">L/R: ${fmtSignedRp(a.disposal_gain_loss)}</div>`
                                    : `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-emerald-100 text-emerald-700">ACTIVE</span>`
                            }
                        </td>
                        <td class="px-4 py-2.5 text-center whitespace-nowrap">
                            ${
                                !isDisposed
                                    ? `<button type="button" onclick="openDisposeAssetModal(${a.ID}, '${esc(a.name)}', ${Number(a.book_value_commercial || 0)})" class="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-600 text-amber-700 hover:text-white font-bold text-[11px] cursor-pointer transition-all" title="Pelepasan / Penjualan Aset"><i class="fas fa-handshake-slash mr-1"></i>Lepas</button>
                                       <button type="button" onclick="deleteFixedAsset(${a.ID})" class="w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white inline-flex items-center justify-center cursor-pointer ml-1" title="Hapus"><i class="fas fa-trash text-[10px]"></i></button>`
                                    : `<span class="text-[10px] text-slate-400">${fmtDate(a.disposal_date)}</span>`
                            }
                        </td>
                    </tr>`;
                })
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-6 text-center text-rose-500 font-bold text-xs">Gagal memuat aset: ${esc(err.message)}</td></tr>`;
        }
    }

    async function fetchDepreciationLogs() {
        const tbody = document.getElementById("depLogsTableBody");
        if (!tbody) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/fixed-assets/depreciation-logs`);
            const json = await res.json();
            const logs = json.data || [];
            if (logs.length === 0) {
                tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400 text-xs">Belum ada log penyusutan bulanan. Pilih periode YYYY-MM lalu klik "Jalankan Penyusutan".</td></tr>`;
                return;
            }
            tbody.innerHTML = logs
                .map((l) => {
                    const diff = Number(l.fiscal_difference || 0);
                    const diffTag =
                        diff > 0.5
                            ? `<span class="text-rose-600 font-extrabold">${fmtSignedRp(diff)} (Koreksi +)</span>`
                            : diff < -0.5
                              ? `<span class="text-emerald-600 font-extrabold">${fmtSignedRp(diff)} (Koreksi -)</span>`
                              : `<span class="text-slate-400">Rp 0</span>`;
                    return `
                    <tr class="hover:bg-slate-50">
                        <td class="px-4 py-2 font-mono font-bold text-xs">${esc(l.period_code)}</td>
                        <td class="px-4 py-2 text-xs font-bold text-slate-700">${esc(l.fixed_asset ? `${l.fixed_asset.asset_code} — ${l.fixed_asset.name}` : `#${l.fixed_asset_id}`)}</td>
                        <td class="px-4 py-2 text-right font-mono text-xs font-bold text-slate-800">${fmtRp(l.commercial_amount)}</td>
                        <td class="px-4 py-2 text-right font-mono text-xs font-bold text-indigo-700">${fmtRp(l.fiscal_amount)}</td>
                        <td class="px-4 py-2 text-right font-mono text-xs">${diffTag}</td>
                        <td class="px-4 py-2 font-mono text-[11px] text-blue-600">${esc(l.journal_entry?.entry_number || "-")}</td>
                    </tr>`;
                })
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-5 text-center text-rose-500 text-xs">Gagal memuat log penyusutan: ${esc(err.message)}</td></tr>`;
        }
    }

    async function openFixedAssetModal() {
        await ensureAccountsLoaded();
        const allDetail = getDetailAccounts();
        const { value: form } = await Swal.fire({
            title: "Registrasi Aset Tetap (Dual Penyusutan)",
            width: "620px",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Kode Aset (Opsional, auto jika kosong)</label>
                        <input type="text" id="sw_fa_code" placeholder="FA-2026-001" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Kategori</label>
                        <select id="sw_fa_cat" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">
                            <option value="Inventaris">Inventaris / Peralatan</option>
                            <option value="Kendaraan">Kendaraan</option>
                            <option value="Bangunan">Bangunan</option>
                        </select>
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Nama Aset Tetap</label>
                    <input type="text" id="sw_fa_name" placeholder="Contoh: Mobil Pick-Up Operasional / Rak Display" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                </div>
                <div class="grid grid-cols-3 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tgl Perolehan</label>
                        <input type="date" id="sw_fa_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Harga Perolehan (Rp)</label>
                        <input type="number" id="sw_fa_cost" min="1" placeholder="12000000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Nilai Residu (Komersial)</label>
                        <input type="number" id="sw_fa_res" value="0" min="0" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                </div>
                <div class="p-3 rounded-xl bg-blue-50/60 border border-blue-100 grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-blue-800 mb-1">Metode Komersial</label>
                        <select id="sw_fa_cmethod" class="w-full border border-blue-200 bg-white rounded-xl px-3 py-2 font-bold">
                            <option value="STRAIGHT_LINE">Garis Lurus (Straight Line)</option>
                            <option value="DECLINING_BALANCE">Saldo Menurun (Double Declining)</option>
                        </select>
                    </div>
                    <div>
                        <label class="block font-bold text-blue-800 mb-1">Umur Ekonomis Komersial (Bulan)</label>
                        <input type="number" id="sw_fa_clife" value="60" min="1" class="w-full border border-blue-200 bg-white rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                </div>
                <div class="p-3 rounded-xl bg-indigo-50/60 border border-indigo-100 grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-indigo-800 mb-1">Kelompok Fiskal (UU PPh Ps. 11)</label>
                        <select id="sw_fa_fgroup" class="w-full border border-indigo-200 bg-white rounded-xl px-3 py-2 font-bold">
                            <option value="KELOMPOK_1">Kelompok 1 — 4 Thn (48 bln)</option>
                            <option value="KELOMPOK_2">Kelompok 2 — 8 Thn (96 bln)</option>
                            <option value="KELOMPOK_3">Kelompok 3 — 16 Thn (192 bln)</option>
                            <option value="KELOMPOK_4">Kelompok 4 — 20 Thn (240 bln)</option>
                            <option value="BANGUNAN_PERMANEN">Bangunan Permanen — 20 Thn</option>
                            <option value="BANGUNAN_NON_PERMANEN">Bangunan Non-Permanen — 10 Thn</option>
                        </select>
                    </div>
                    <div>
                        <label class="block font-bold text-indigo-800 mb-1">Metode Fiskal</label>
                        <select id="sw_fa_fmethod" class="w-full border border-indigo-200 bg-white rounded-xl px-3 py-2 font-bold">
                            <option value="STRAIGHT_LINE">Garis Lurus</option>
                            <option value="DECLINING_BALANCE">Saldo Menurun</option>
                        </select>
                    </div>
                </div>
                <div class="grid grid-cols-3 gap-2">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Akun Aset</label>
                        <select id="sw_fa_aacc" class="w-full border border-slate-200 rounded-xl px-2 py-1.5 text-[11px]">${buildAccountOptions(allDetail, 0, "1201")}</select>
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Akun Akum. Susut</label>
                        <select id="sw_fa_accdep" class="w-full border border-slate-200 rounded-xl px-2 py-1.5 text-[11px]">${buildAccountOptions(allDetail, 0, "1203")}</select>
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Akun Beban Susut</label>
                        <select id="sw_fa_expacc" class="w-full border border-slate-200 rounded-xl px-2 py-1.5 text-[11px]">${buildAccountOptions(allDetail, 0, "6132")}</select>
                    </div>
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Daftarkan Aset",
            preConfirm: () => {
                const name = document.getElementById("sw_fa_name").value.trim();
                const cost = Number(document.getElementById("sw_fa_cost").value || 0);
                if (!name) {
                    Swal.showValidationMessage("Nama aset tetap wajib diisi");
                    return false;
                }
                if (cost <= 0) {
                    Swal.showValidationMessage("Harga perolehan harus > 0");
                    return false;
                }
                return {
                    asset_code: document.getElementById("sw_fa_code").value.trim(),
                    name,
                    category: document.getElementById("sw_fa_cat").value,
                    location: getSelectedLocation() || "Toko Utama",
                    acquisition_date: document.getElementById("sw_fa_date").value,
                    acquisition_cost: cost,
                    residual_value: Number(document.getElementById("sw_fa_res").value || 0),
                    commercial_method: document.getElementById("sw_fa_cmethod").value,
                    commercial_useful_life_months: Number(document.getElementById("sw_fa_clife").value || 48),
                    fiscal_group: document.getElementById("sw_fa_fgroup").value,
                    fiscal_method: document.getElementById("sw_fa_fmethod").value,
                    asset_account_id: Number(document.getElementById("sw_fa_aacc").value),
                    accum_dep_account_id: Number(document.getElementById("sw_fa_accdep").value),
                    dep_expense_account_id: Number(document.getElementById("sw_fa_expacc").value),
                };
            },
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/fixed-assets`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal mendaftarkan aset");
            Swal.fire("Berhasil", `Aset ${json.data?.asset_code || ""} berhasil terdaftar.`, "success");
            fetchFixedAssets();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function runMonthlyDepreciation() {
        const periodCode = document.getElementById("depPeriodCodeInput")?.value.trim() || currentPeriodCode();
        const ok = await Swal.fire({
            title: `Jalankan Penyusutan ${periodCode}?`,
            text: "Sistem akan menghitung penyusutan Komersial & Fiskal untuk seluruh aset ACTIVE (aman & idempotent — aset yang sudah disusutkan pada periode ini akan dilewati) serta memposting 1 jurnal konsolidasi.",
            icon: "question",
            showCancelButton: true,
            confirmButtonText: "Jalankan Penyusutan",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/fixed-assets/depreciate`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ period_code: periodCode }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menjalankan penyusutan");
            const d = json.data || {};
            Swal.fire(
                "Penyusutan Selesai",
                `Diproses: ${d.processed_assets || 0} aset (Skip: ${d.skipped_assets || 0}) | Komersial: ${fmtRp(d.total_commercial_dep || 0)} | Fiskal: ${fmtRp(d.total_fiscal_dep || 0)} | Jurnal: ${d.journal_entry_number || "-"}`,
                "success",
            );
            fetchFixedAssets();
            fetchDepreciationLogs();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function openDisposeAssetModal(id, name, nbv) {
        await ensureAccountsLoaded();
        const cashAccs = getCashBankAccounts();
        const { value: form } = await Swal.fire({
            title: `Pelepasan / Penjualan Aset`,
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="p-3 rounded-xl bg-amber-50 border border-amber-200">
                    <div class="font-extrabold text-slate-800">${esc(name)}</div>
                    <div class="text-slate-600 mt-0.5">Nilai Buku Komersial (NBV): <strong class="font-mono">${fmtRp(nbv)}</strong></div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tanggal Pelepasan</label>
                        <input type="date" id="sw_disp_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Harga Jual / Hasil (Rp, 0 jika rusak/hapus buku)</label>
                        <input type="number" id="sw_disp_proc" value="0" min="0" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Akun Kas / Bank Penerima (jika hasil > 0)</label>
                    <select id="sw_disp_cash" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">${buildAccountOptions(cashAccs, 0, "1101")}</select>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Catatan Pelepasan</label>
                    <input type="text" id="sw_disp_notes" placeholder="Dijual / Rusak total..." class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonColor: "#d97706",
            confirmButtonText: "Proses Pelepasan & Posting Jurnal",
            preConfirm: () => ({
                disposal_date: document.getElementById("sw_disp_date").value,
                disposal_proceeds: Number(document.getElementById("sw_disp_proc").value || 0),
                cash_account_id: Number(document.getElementById("sw_disp_cash").value),
                notes: document.getElementById("sw_disp_notes").value.trim(),
            }),
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/fixed-assets/${id}/dispose`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal melepas aset");
            Swal.fire(
                "Aset Dilepas",
                `Laba/Rugi Pelepasan: ${fmtSignedRp(json.data?.disposal_gain_loss || 0)} | Jurnal: ${json.journal?.entry_number || "-"}`,
                "success",
            );
            fetchFixedAssets();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function deleteFixedAsset(id) {
        const ok = await Swal.fire({
            title: "Hapus aset tetap ini?",
            text: "Hanya aset yang belum memiliki riwayat penyusutan yang dapat dihapus.",
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Hapus",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/fixed-assets/${id}`, { method: "DELETE" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menghapus aset");
            fetchFixedAssets();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    // =========================================================================
    // 4. PERSEDIAAN (AVERAGE HPP VALUATION & AUTO-JOURNAL STOCK OPNAME)
    // =========================================================================

    async function fetchInventoryValuation() {
        const opBody = document.getElementById("invOpnameTableBody");
        const topBody = document.getElementById("invTopItemsTableBody");
        if (!opBody) return;
        opBody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400 font-bold text-xs">Menghitung valuasi persediaan (Average HPP)...</td></tr>`;
        try {
            const loc = getSelectedLocation();
            const qs = new URLSearchParams();
            if (loc) qs.set("location", loc);

            const res = await fetch(`${apiBase()}/api/accounting/inventory/valuation?${qs.toString()}`);
            const json = await res.json();
            const d = json.data || {};

            const setTxt = (id, v) => {
                const el = document.getElementById(id);
                if (el) el.textContent = v;
            };
            setTxt("invCardSKUs", `${Number(d.total_skus || 0).toLocaleString("id-ID")} SKU (${Number(d.total_qty || 0).toLocaleString("id-ID")} unit)`);
            setTxt("invCardStockVal", fmtRp(d.total_stock_value || 0));
            setTxt("invCardGLVal", fmtRp(d.gl_inventory_balance || 0));
            setTxt("invCardVariance", fmtSignedRp(d.variance_vs_gl || 0));

            const opnames = d.completed_opnames || [];
            if (opnames.length === 0) {
                opBody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400 text-xs">Belum ada sesi Stock Opname berstatus Completed.</td></tr>`;
            } else {
                opBody.innerHTML = opnames
                    .map((o) => {
                        const diffVal = Number(o.total_diff_value || 0);
                        const actionHtml = o.journal_posted
                            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-700 font-mono">${esc(o.journal_number)}</span>`
                            : Math.abs(diffVal) < 0.01
                              ? `<span class="text-[10px] text-slate-400 italic">Selisih Rp 0</span>`
                              : `<button type="button" onclick="postOpnameJournal(${o.opname_id}, '${esc(o.opname_no)}')" class="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold text-[11px] cursor-pointer"><i class="fas fa-book-medical mr-1"></i>Posting Jurnal</button>`;
                        return `
                        <tr class="hover:bg-slate-50">
                            <td class="px-4 py-2.5 font-mono font-extrabold text-xs text-slate-800">${esc(o.opname_no)}</td>
                            <td class="px-4 py-2.5 text-xs font-bold text-slate-600">${esc(o.location)}</td>
                            <td class="px-4 py-2.5 text-xs text-slate-500">${fmtDate(o.completed_at)}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-xs font-bold ${o.total_diff_qty >= 0 ? "text-emerald-700" : "text-rose-700"}">${o.total_diff_qty > 0 ? "+" : ""}${o.total_diff_qty}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-xs font-extrabold ${diffVal >= 0 ? "text-emerald-700" : "text-rose-700"}">${fmtSignedRp(diffVal)}</td>
                            <td class="px-4 py-2.5 text-center">${actionHtml}</td>
                        </tr>`;
                    })
                    .join("");
            }

            if (topBody) {
                const items = d.top_items || [];
                if (items.length === 0) {
                    topBody.innerHTML = `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400 text-xs">Tidak ada stok aktif untuk lokasi ini.</td></tr>`;
                } else {
                    topBody.innerHTML = items
                        .map(
                            (it) => `
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-mono text-xs font-bold text-blue-700">${esc(it.product_code)}</td>
                                <td class="px-4 py-2 text-xs font-bold text-slate-800">${esc(it.product_name)}</td>
                                <td class="px-4 py-2 text-right font-mono text-xs">${Number(it.qty || 0).toLocaleString("id-ID")}</td>
                                <td class="px-4 py-2 text-right font-mono text-xs text-slate-600">${fmtRp(it.average_hpp)}</td>
                                <td class="px-4 py-2 text-right font-mono text-xs font-extrabold text-slate-900">${fmtRp(it.total_value)}</td>
                            </tr>`,
                        )
                        .join("");
                }
            }
        } catch (err) {
            opBody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-rose-500 font-bold text-xs">Gagal memuat valuasi persediaan: ${esc(err.message)}</td></tr>`;
        }
    }

    async function postOpnameJournal(sessionId, opnameNo) {
        const ok = await Swal.fire({
            title: `Posting Jurnal Selisih ${opnameNo}?`,
            text: "Defisit akan menjurnal Debet 5104 HPP vs Kredit 1115 Persediaan; Surplus akan menjurnal Debet 1115 Persediaan vs Kredit 4103 Pendapatan Lain-Lain.",
            icon: "question",
            showCancelButton: true,
            confirmButtonText: "Posting Sekarang",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/inventory/opname-journal/${sessionId}`, {
                method: "POST",
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal posting jurnal opname");
            Swal.fire("Jurnal Diposting", `Nomor Jurnal: ${json.data?.entry_number || "-"}`, "success");
            fetchInventoryValuation();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    // =========================================================================
    // EKSPOR GLOBAL KE WINDOW
    // =========================================================================
    window.switchOperationalSubTab = switchOperationalSubTab;
    window.fetchOperationalTab = fetchOperationalTab;
    window.fetchCashBankTransactions = fetchCashBankTransactions;
    window.openCashBankModal = openCashBankModal;
    window.voidCashBankTx = voidCashBankTx;
    window.fetchBankReconciliations = fetchBankReconciliations;
    window.openCreateBankReconModal = openCreateBankReconModal;
    window.openBankReconDetail = openBankReconDetail;
    window.openAddBankLineModal = openAddBankLineModal;
    window.deleteBankLine = deleteBankLine;
    window.promptMatchBankLine = promptMatchBankLine;
    window.unmatchBankLine = unmatchBankLine;
    window.runAutoMatchBankRecon = runAutoMatchBankRecon;
    window.finalizeBankRecon = finalizeBankRecon;
    window.setAgingMode = setAgingMode;
    window.fetchAgingReport = fetchAgingReport;
    window.fetchUtangList = fetchUtangList;
    window.syncUtangFromPurchases = syncUtangFromPurchases;
    window.openCreateUtangModal = openCreateUtangModal;
    window.deleteUtangItem = deleteUtangItem;
    window.openARPaymentModal = openARPaymentModal;
    window.openAPPaymentModal = openAPPaymentModal;
    window.fetchFixedAssets = fetchFixedAssets;
    window.fetchDepreciationLogs = fetchDepreciationLogs;
    window.openFixedAssetModal = openFixedAssetModal;
    window.runMonthlyDepreciation = runMonthlyDepreciation;
    window.openDisposeAssetModal = openDisposeAssetModal;
    window.deleteFixedAsset = deleteFixedAsset;
    window.fetchInventoryValuation = fetchInventoryValuation;
    window.postOpnameJournal = postOpnameJournal;
})();
