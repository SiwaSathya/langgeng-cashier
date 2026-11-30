/**
 * SMARTPOS Akuntansi — Fase 3 (Fiskal, Perpajakan, Coretax DJP, & Tutup Buku) Controller
 * Mencakup:
 *  1. Kertas Kerja Rekonsiliasi Fiskal (Otomatis + Selisih Penyusutan + Manual) & Estimasi PPh Badan (Pasal 31E / 22% / UMKM 0,5%)
 *  2. Rekap Pajak Bulanan (PPN Masukan vs Keluaran, Bukti Potong PPh 21/22/23/4(2)) & Ekspor Coretax CSV/XML
 *  3. Tutup Buku Bulanan (Auto Penyusutan + Period Locking) & Tutup Buku Tahunan (Jurnal Penutup ke Laba Ditahan)
 *  4. Master Tarif Pajak & Master Kontak Pajak (NPWP / NIK / Status PKP)
 */

(function () {
    "use strict";

    let currentFiscalSubTab = "recon";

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
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    }

    function currentMonthISO() {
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

    function initFase3Defaults() {
        const y = String(new Date().getFullYear());
        const m = currentMonthISO();
        const setIfEmpty = (id, val) => {
            const el = document.getElementById(id);
            if (el && !el.value) el.value = val;
        };
        setIfEmpty("fiscalYearInput", y);
        setIfEmpty("taxRecapPeriodInput", m);
        setIfEmpty("closeMonthInput", m);
        setIfEmpty("closeYearInput", y);
    }

    // =========================================================================
    // NAVIGASI SUB-TAB FISKAL & PAJAK (TAB 9)
    // =========================================================================

    function switchFiscalSubTab(subTab) {
        currentFiscalSubTab = subTab || "recon";
        const subs = ["recon", "monthly", "closing", "master"];
        subs.forEach((s) => {
            const panel = document.getElementById(`fisc-sub-${s}`);
            const btn = document.getElementById(`btn-fisc-sub-${s}`);
            if (panel) panel.classList.toggle("hidden", s !== currentFiscalSubTab);
            if (btn) {
                if (s === currentFiscalSubTab) {
                    btn.className =
                        "px-3.5 py-2 rounded-xl font-bold text-xs bg-slate-900 text-white shadow-sm flex items-center gap-1.5 cursor-pointer transition-all whitespace-nowrap";
                } else {
                    btn.className =
                        "px-3.5 py-2 rounded-xl font-bold text-xs bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center gap-1.5 cursor-pointer transition-all whitespace-nowrap";
                }
            }
        });
        fetchFiscalTab();
    }

    async function fetchFiscalTab() {
        initFase3Defaults();
        await ensureAccountsLoaded();
        if (currentFiscalSubTab === "recon") {
            await fetchFiscalReconciliation();
        } else if (currentFiscalSubTab === "monthly") {
            await fetchMonthlyTaxRecap();
        } else if (currentFiscalSubTab === "master") {
            await Promise.all([fetchTaxRates(), fetchTaxContacts()]);
        }
    }

    // =========================================================================
    // 1. REKONSILIASI FISKAL & ESTIMASI PPH BADAN
    // =========================================================================

    async function fetchFiscalReconciliation() {
        const tbody = document.getElementById("fiscalReconTableBody");
        const manBody = document.getElementById("manualFiscalTableBody");
        if (!tbody) return;
        tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Menyusun Kertas Kerja Rekonsiliasi Fiskal...</td></tr>`;
        try {
            const year = document.getElementById("fiscalYearInput")?.value || String(new Date().getFullYear());
            const scheme = document.getElementById("fiscalTaxSchemeSelect")?.value || "PASAL_31E";
            const loc = getSelectedLocation();

            const qs = new URLSearchParams({
                fiscal_year: year,
                tax_scheme: scheme,
            });
            if (loc) qs.set("location", loc);

            const res = await fetch(`${apiBase()}/api/accounting/reports/fiscal-reconciliation?${qs.toString()}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal memuat rekonsiliasi fiskal");
            const d = json.data || {};
            const est = d.tax_estimation || {};

            const setTxt = (id, v) => {
                const el = document.getElementById(id);
                if (el) el.textContent = v;
            };
            setTxt("fiscCardCommProfit", fmtRp(d.commercial_profit || 0));
            setTxt("fiscCardCorrPos", `+${fmtRp(d.total_positive_correction || 0)}`);
            setTxt("fiscCardCorrNeg", `-${fmtRp(d.total_negative_correction || 0)}`);
            setTxt("fiscCardFiscalProfit", fmtRp(d.fiscal_profit || 0));
            setTxt("fiscCardPKP", `PKP Dibulatkan: ${fmtRp(est.taxable_income_rounded || 0)}`);
            setTxt("fiscCardEstTax", fmtRp(est.estimated_income_tax || 0));
            setTxt("fiscCardNetTax", `${est.net_tax_payable_or_refund >= 0 ? "Kurang Bayar (PPh 29)" : "Lebih Bayar (PPh 28A)"}: ${fmtRp(Math.abs(est.net_tax_payable_or_refund || 0))}`);

            const noteEl = document.getElementById("fiscTaxSchemeDetailBox");
            if (noteEl) {
                noteEl.innerHTML = `
                    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                            <span class="font-extrabold text-indigo-800">${esc(est.scheme_label || scheme)}</span>
                            <span class="text-slate-500 ml-2">Omzet Bruto: <strong class="font-mono text-slate-800">${fmtRp(est.gross_revenue || 0)}</strong></span>
                            <span class="text-slate-500 ml-2">Tarif Efektif: <strong class="font-mono text-indigo-700">${Number(est.effective_rate_percent || 0).toFixed(2)}%</strong></span>
                        </div>
                        <div class="text-[11px] text-slate-600">
                            Kredit Pajak (PPh 22/23/25): <strong class="font-mono text-emerald-700">${fmtRp(est.total_tax_credits || 0)}</strong>
                        </div>
                    </div>
                    <div class="text-[11px] text-slate-500 mt-1">${esc(est.notes || "")}</div>`;
            }

            const rows = d.rows || [];
            if (rows.length === 0) {
                tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400 font-bold text-xs">Belum ada transaksi Laba Rugi untuk tahun pajak ${esc(year)}.</td></tr>`;
            } else {
                tbody.innerHTML = rows
                    .map((r) => {
                        const rowBg =
                            r.source === "DEPRECIATION"
                                ? "bg-indigo-50/40"
                                : r.source === "MANUAL"
                                  ? "bg-amber-50/40"
                                  : "";
                        const clsBadge =
                            r.fiscal_classification === "NON_DEDUCTIBLE"
                                ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-black bg-rose-100 text-rose-700">NON-DEDUCTIBLE</span>`
                                : r.fiscal_classification === "FINAL_TAX"
                                  ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-black bg-sky-100 text-sky-700">FINAL TAX</span>`
                                  : `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 text-slate-600">${esc(r.fiscal_classification || "DEDUCTIBLE")}</span>`;
                        return `
                        <tr class="hover:bg-slate-50 ${rowBg}">
                            <td class="px-4 py-2.5">
                                <div class="font-mono font-bold text-[11px] text-blue-700">${esc(r.account_code)}</div>
                                <div class="font-bold text-xs text-slate-800">${esc(r.account_name)}</div>
                            </td>
                            <td class="px-4 py-2.5 text-center">${clsBadge}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-xs">${fmtRp(r.commercial_balance)}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-xs font-bold ${r.positive_correction > 0 ? "text-rose-700" : "text-slate-300"}">${r.positive_correction > 0 ? `+${fmtRp(r.positive_correction)}` : "-"}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-xs font-bold ${r.negative_correction > 0 ? "text-emerald-700" : "text-slate-300"}">${r.negative_correction > 0 ? `-${fmtRp(r.negative_correction)}` : "-"}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-xs font-extrabold text-slate-900">${fmtRp(r.fiscal_balance)}</td>
                            <td class="px-4 py-2.5 text-[11px] text-slate-500">${esc(r.notes || "-")}</td>
                        </tr>`;
                    })
                    .join("");
            }

            if (manBody) {
                const manuals = d.manual_adjustments || [];
                if (manuals.length === 0) {
                    manBody.innerHTML = `<tr><td colspan="5" class="px-4 py-5 text-center text-slate-400 text-xs">Belum ada koreksi fiskal manual untuk tahun ${esc(year)}.</td></tr>`;
                } else {
                    manBody.innerHTML = manuals
                        .map(
                            (m) => `
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2.5 text-xs font-bold text-slate-800">
                                    <div>${esc(m.description)}</div>
                                    ${m.notes ? `<div class="text-[10px] text-slate-400 font-normal">${esc(m.notes)}</div>` : ""}
                                </td>
                                <td class="px-4 py-2.5 text-center">
                                    <span class="px-2 py-0.5 rounded-full text-[9px] font-black ${m.adjustment_type === "POSITIVE" ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"}">${m.adjustment_type === "POSITIVE" ? "KOREKSI POSITIF" : "KOREKSI NEGATIF"}</span>
                                </td>
                                <td class="px-4 py-2.5 text-center text-[11px] font-bold text-slate-600">${m.category === "TEMPORARY" ? "Beda Waktu" : "Beda Tetap"}</td>
                                <td class="px-4 py-2.5 text-right font-mono font-extrabold text-xs">${fmtRp(m.amount)}</td>
                                <td class="px-4 py-2.5 text-center">
                                    <button type="button" onclick="deleteManualFiscalAdjustment(${m.ID})" class="w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white inline-flex items-center justify-center cursor-pointer"><i class="fas fa-trash text-[10px]"></i></button>
                                </td>
                            </tr>`,
                        )
                        .join("");
                }
            }
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-rose-500 font-bold text-xs">Gagal memuat rekonsiliasi fiskal: ${esc(err.message)}</td></tr>`;
        }
    }

    async function openManualFiscalAdjModal() {
        await ensureAccountsLoaded();
        const year = Number(document.getElementById("fiscalYearInput")?.value || new Date().getFullYear());
        const accOpts =
            `<option value="">— Tanpa Akun Spesifik —</option>` +
            getDetailAccounts()
                .filter((a) => a.type === "REVENUE" || a.type === "EXPENSE")
                .map((a) => `<option value="${a.ID}">${esc(a.code)} — ${esc(a.name)}</option>`)
                .join("");

        const { value: form } = await Swal.fire({
            title: `Koreksi Fiskal Manual (${year})`,
            html: `
            <div class="text-left space-y-3 text-xs">
                <p class="text-[11px] text-slate-500 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                    Disimpan di tabel terpisah tanpa mengubah jurnal atau laporan komersial.
                </p>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Uraian Koreksi Fiskal</label>
                    <input type="text" id="sw_mf_desc" placeholder="Contoh: Biaya Entertainment tanpa Daftar Nominatif" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Arah Koreksi</label>
                        <select id="sw_mf_type" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">
                            <option value="POSITIVE">Koreksi Positif (+ Laba Fiskal)</option>
                            <option value="NEGATIVE">Koreksi Negatif (- Laba Fiskal)</option>
                        </select>
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Sifat Koreksi</label>
                        <select id="sw_mf_cat" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">
                            <option value="PERMANENT">Beda Tetap (Permanent)</option>
                            <option value="TEMPORARY">Beda Waktu (Temporary)</option>
                        </select>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Nominal (Rp)</label>
                        <input type="number" id="sw_mf_amt" min="1" placeholder="1500000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Terkait Akun COA (Opsional)</label>
                        <select id="sw_mf_acc" class="w-full border border-slate-200 rounded-xl px-2 py-2 text-[11px]">${accOpts}</select>
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Dasar Hukum / Catatan</label>
                    <input type="text" id="sw_mf_notes" placeholder="Pasal 9 ayat (1) UU PPh / SE-27/PJ.22/1986" class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Simpan Koreksi",
            preConfirm: () => {
                const desc = document.getElementById("sw_mf_desc").value.trim();
                const amt = Number(document.getElementById("sw_mf_amt").value || 0);
                if (!desc) {
                    Swal.showValidationMessage("Uraian koreksi wajib diisi");
                    return false;
                }
                if (amt <= 0) {
                    Swal.showValidationMessage("Nominal harus > 0");
                    return false;
                }
                const accVal = document.getElementById("sw_mf_acc").value;
                return {
                    fiscal_year: year,
                    description: desc,
                    adjustment_type: document.getElementById("sw_mf_type").value,
                    category: document.getElementById("sw_mf_cat").value,
                    amount: amt,
                    account_id: accVal ? Number(accVal) : null,
                    location: getSelectedLocation(),
                    notes: document.getElementById("sw_mf_notes").value.trim(),
                };
            },
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/fiscal-adjustments`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menyimpan koreksi fiskal");
            Swal.fire("Tersimpan", "Koreksi fiskal manual berhasil ditambahkan.", "success");
            fetchFiscalReconciliation();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function deleteManualFiscalAdjustment(id) {
        const ok = await Swal.fire({
            title: "Hapus koreksi fiskal manual ini?",
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Hapus",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/fiscal-adjustments/${id}`, { method: "DELETE" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menghapus koreksi");
            fetchFiscalReconciliation();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    // =========================================================================
    // 2. REKAP PAJAK BULANAN (PPN & BUKTI POTONG PPH) + EKSPOR CORETAX
    // =========================================================================

    async function fetchMonthlyTaxRecap() {
        const sumBody = document.getElementById("monthlyTaxSummaryBody");
        const recBody = document.getElementById("taxRecordsTableBody");
        if (!sumBody) return;
        sumBody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400 font-bold text-xs">Memuat rekap pajak bulanan...</td></tr>`;
        try {
            const pCode = document.getElementById("taxRecapPeriodInput")?.value || currentMonthISO();
            const loc = getSelectedLocation();
            const qs = new URLSearchParams({ period_code: pCode });
            if (loc) qs.set("location", loc);

            const res = await fetch(`${apiBase()}/api/accounting/reports/monthly-tax?${qs.toString()}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal memuat rekap pajak");
            const d = json.data || {};

            const setTxt = (id, v) => {
                const el = document.getElementById(id);
                if (el) el.textContent = v;
            };
            const ppnOut = Number(d.ppn_keluaran_records || 0) || Number(d.ppn_keluaran_gl || 0);
            const ppnIn = Number(d.ppn_masukan_records || 0) || Number(d.ppn_masukan_gl || 0);
            setTxt("taxCardPPNOut", fmtRp(ppnOut));
            setTxt("taxCardPPNIn", fmtRp(ppnIn));
            setTxt("taxCardPPNNet", `${fmtRp(Math.abs(d.ppn_net_payable || 0))} (${(d.ppn_status || "NIHIL").replace("_", " ")})`);
            setTxt("taxCardPPhTotal", fmtRp(d.total_pph_bulanan || 0));

            const lines = d.summary_lines || [];
            sumBody.innerHTML = lines
                .map(
                    (l) => `
                    <tr class="hover:bg-slate-50">
                        <td class="px-4 py-2.5 font-bold text-xs text-slate-800">${esc(l.label)}</td>
                        <td class="px-4 py-2.5 font-mono text-xs text-blue-700 font-bold">${esc(l.account_code)}</td>
                        <td class="px-4 py-2.5 text-right font-mono text-xs">${fmtRp(l.gl_amount)}</td>
                        <td class="px-4 py-2.5 text-center font-bold text-xs">${l.record_count} dok</td>
                        <td class="px-4 py-2.5 text-right font-mono text-xs text-slate-600">${fmtRp(l.record_dpp)}</td>
                        <td class="px-4 py-2.5 text-right font-mono text-xs font-extrabold text-slate-900">${fmtRp(l.record_amount)}</td>
                    </tr>`,
                )
                .join("");

            if (recBody) {
                const recs = d.records || [];
                if (recs.length === 0) {
                    recBody.innerHTML = `<tr><td colspan="8" class="px-4 py-6 text-center text-slate-400 text-xs">Belum ada Faktur Pajak / Bukti Potong untuk masa ${esc(pCode)}. Klik "+ Catat Faktur / Bupot".</td></tr>`;
                } else {
                    recBody.innerHTML = recs
                        .map(
                            (r) => `
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2.5 whitespace-nowrap text-xs">
                                    <span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-blue-50 text-blue-700">${esc(r.tax_type)}</span>
                                    <div class="text-[10px] text-slate-400 mt-0.5">${fmtDate(r.tx_date)}</div>
                                </td>
                                <td class="px-4 py-2.5 font-mono text-xs font-bold text-slate-800">
                                    <div>${esc(r.document_number || "-")}</div>
                                    ${r.tax_object_code ? `<div class="text-[10px] text-slate-400">Objek: ${esc(r.tax_object_code)}</div>` : ""}
                                </td>
                                <td class="px-4 py-2.5 text-xs">
                                    <div class="font-bold text-slate-800">${esc(r.counterparty_name)}</div>
                                    <div class="text-[10px] font-mono text-slate-500">NPWP: ${esc(r.counterparty_npwp || "-")}</div>
                                </td>
                                <td class="px-4 py-2.5 text-right font-mono text-xs">${fmtRp(r.dpp)}</td>
                                <td class="px-4 py-2.5 text-center font-mono text-xs">${Number(r.tax_rate_percent || 0)}%</td>
                                <td class="px-4 py-2.5 text-right font-mono text-xs font-extrabold text-slate-900">${fmtRp(r.tax_amount)}</td>
                                <td class="px-4 py-2.5 text-center"><span class="px-2 py-0.5 rounded text-[9px] font-black bg-emerald-50 text-emerald-700">${esc(r.status)}</span></td>
                                <td class="px-4 py-2.5 text-center">
                                    <button type="button" onclick="deleteTaxRecord(${r.ID})" class="w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white inline-flex items-center justify-center cursor-pointer"><i class="fas fa-trash text-[10px]"></i></button>
                                </td>
                            </tr>`,
                        )
                        .join("");
                }
            }
        } catch (err) {
            sumBody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-rose-500 font-bold text-xs">Gagal memuat rekap pajak: ${esc(err.message)}</td></tr>`;
        }
    }

    async function openCreateTaxRecordModal() {
        const pCode = document.getElementById("taxRecapPeriodInput")?.value || currentMonthISO();
        const { value: form } = await Swal.fire({
            title: "Catat Faktur Pajak / Bukti Potong",
            width: "580px",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Jenis Pajak</label>
                        <select id="sw_tr_type" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">
                            <option value="PPN_KELUARAN">PPN Keluaran (Faktur Penjualan)</option>
                            <option value="PPN_MASUKAN">PPN Masukan (Faktur Pembelian)</option>
                            <option value="PPH21">Bukti Potong PPh 21</option>
                            <option value="PPH23">Bukti Potong PPh 23 (Jasa 2%)</option>
                            <option value="PPH4_2">Bukti Potong PPh 4(2) Final</option>
                            <option value="PPH22">Bukti Pungut PPh 22</option>
                        </select>
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tanggal Dokumen</label>
                        <input type="date" id="sw_tr_date" value="${todayISO()}" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">No. Faktur Pajak / No. Bupot</label>
                        <input type="text" id="sw_tr_doc" placeholder="010.000-26.00000001" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Kode Objek / Transaksi DJP</label>
                        <input type="text" id="sw_tr_obj" placeholder="010 atau 24-104-01" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Nama Lawan Transaksi / Penerima</label>
                    <input type="text" id="sw_tr_party" placeholder="PT Mitra Elektronik" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">NPWP (15/16 digit)</label>
                        <input type="text" id="sw_tr_npwp" placeholder="01.234.567.8-901.000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">NIK (Jika OP / Non-NPWP)</label>
                        <input type="text" id="sw_tr_nik" placeholder="5171..." class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                </div>
                <div class="grid grid-cols-3 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">DPP (Rp)</label>
                        <input type="number" id="sw_tr_dpp" min="0" placeholder="10000000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tarif (%)</label>
                        <input type="number" id="sw_tr_rate" value="11" step="0.1" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Pajak (Auto jika 0)</label>
                        <input type="number" id="sw_tr_amt" value="0" min="0" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                </div>
            </div>`,
            didOpen: () => {
                const sel = document.getElementById("sw_tr_type");
                const rateEl = document.getElementById("sw_tr_rate");
                const objEl = document.getElementById("sw_tr_obj");
                sel.addEventListener("change", () => {
                    if (sel.value === "PPN_KELUARAN" || sel.value === "PPN_MASUKAN") {
                        rateEl.value = "11";
                        objEl.value = "010";
                    } else if (sel.value === "PPH23") {
                        rateEl.value = "2";
                        objEl.value = "24-104-01";
                    } else if (sel.value === "PPH4_2") {
                        rateEl.value = "0.5";
                        objEl.value = "28-423-01";
                    } else if (sel.value === "PPH21") {
                        rateEl.value = "5";
                        objEl.value = "21-100-01";
                    }
                });
            },
            showCancelButton: true,
            confirmButtonText: "Simpan Dokumen Pajak",
            preConfirm: () => {
                const party = document.getElementById("sw_tr_party").value.trim();
                if (!party) {
                    Swal.showValidationMessage("Nama lawan transaksi wajib diisi");
                    return false;
                }
                return {
                    period_code: pCode,
                    tx_date: document.getElementById("sw_tr_date").value,
                    tax_type: document.getElementById("sw_tr_type").value,
                    document_number: document.getElementById("sw_tr_doc").value.trim(),
                    tax_object_code: document.getElementById("sw_tr_obj").value.trim(),
                    counterparty_name: party,
                    counterparty_npwp: document.getElementById("sw_tr_npwp").value.trim(),
                    counterparty_nik: document.getElementById("sw_tr_nik").value.trim(),
                    dpp: Number(document.getElementById("sw_tr_dpp").value || 0),
                    tax_rate_percent: Number(document.getElementById("sw_tr_rate").value || 0),
                    tax_amount: Number(document.getElementById("sw_tr_amt").value || 0),
                    location: getSelectedLocation() || "Toko Utama",
                };
            },
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-records`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menyimpan dokumen pajak");
            Swal.fire("Tersimpan", "Faktur Pajak / Bukti Potong berhasil dicatat.", "success");
            fetchMonthlyTaxRecap();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function deleteTaxRecord(id) {
        const ok = await Swal.fire({
            title: "Hapus dokumen pajak ini?",
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Hapus",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-records/${id}`, { method: "DELETE" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menghapus dokumen");
            fetchMonthlyTaxRecap();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function exportCoretaxFile(format) {
        const pCode = document.getElementById("taxRecapPeriodInput")?.value || currentMonthISO();
        const category = document.getElementById("coretaxCategorySelect")?.value || "ALL";
        const loc = getSelectedLocation();
        const qs = new URLSearchParams({
            period_code: pCode,
            category,
            format: format === "xml" ? "xml" : "csv",
        });
        if (loc) qs.set("location", loc);

        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-export/coretax?${qs.toString()}`);
            if (!res.ok) {
                const j = await res.json().catch(() => ({}));
                throw new Error(j.error || "Gagal mengekspor file Coretax");
            }
            const blob = await res.blob();
            const ext = format === "xml" ? "xml" : "csv";
            const filename = `Coretax_${category}_${pCode}.${ext}`;
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (err) {
            Swal.fire("Gagal Ekspor", err.message, "error");
        }
    }

    // =========================================================================
    // 3. TUTUP BUKU BULANAN & TAHUNAN (CLOSING)
    // =========================================================================

    async function runMonthlyClosingUI() {
        const pCode = document.getElementById("closeMonthInput")?.value || currentMonthISO();
        const runDep = !!document.getElementById("closeMonthRunDep")?.checked;
        const notes = document.getElementById("closeMonthNotes")?.value.trim() || "";

        const ok = await Swal.fire({
            title: `Jalankan Tutup Buku Bulanan ${pCode}?`,
            html: `<p class="text-xs text-slate-600">Periode <strong>${esc(pCode)}</strong> akan dikunci (LOCKED)${runDep ? " setelah menjalankan penyusutan aset tetap bulanan otomatis" : ""}.</p>`,
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#0f172a",
            confirmButtonText: "Ya, Tutup Buku Bulanan",
        });
        if (!ok.isConfirmed) return;

        try {
            const res = await fetch(`${apiBase()}/api/accounting/closing/monthly`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ period_code: pCode, run_depreciation: runDep, notes }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal tutup buku bulanan");
            const box = document.getElementById("closingResultBox");
            if (box) {
                box.classList.remove("hidden");
                box.innerHTML = `<div class="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-bold">
                    <i class="fas fa-check-circle mr-1"></i> ${esc(json.data?.message || "Tutup Buku Bulanan selesai.")}
                </div>`;
            }
            Swal.fire("Tutup Buku Bulanan Selesai", json.data?.message || "", "success");
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function runAnnualClosingUI() {
        const year = Number(document.getElementById("closeYearInput")?.value || new Date().getFullYear());
        const lockAll = !!document.getElementById("closeYearLockAll")?.checked;
        const notes = document.getElementById("closeYearNotes")?.value.trim() || "";

        const ok = await Swal.fire({
            title: `Jalankan Tutup Buku Tahunan ${year}?`,
            html: `<p class="text-xs text-slate-600">Sistem akan membuat Jurnal Penutup <strong>JV-CLOSE-${year}</strong> yang men-nol-kan seluruh akun Pendapatan &amp; Beban tahun ${year} dan memindahkan Laba/Rugi Bersih ke akun <strong>Laba Ditahan (3103)</strong>.</p>`,
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Ya, Tutup Buku Tahunan",
        });
        if (!ok.isConfirmed) return;

        try {
            const res = await fetch(`${apiBase()}/api/accounting/closing/annual`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ fiscal_year: year, lock_all_periods: lockAll, notes }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal tutup buku tahunan");
            const d = json.data || {};
            const box = document.getElementById("closingResultBox");
            if (box) {
                box.classList.remove("hidden");
                box.innerHTML = `<div class="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-1">
                    <div class="font-extrabold"><i class="fas fa-award mr-1"></i> ${esc(d.message || "Tutup Buku Tahunan selesai.")}</div>
                    <div>Jurnal Penutup: <strong class="font-mono">${esc(d.closing_journal_number)}</strong> | Pendapatan Ditutup: <strong class="font-mono">${fmtRp(d.total_revenue_closed)}</strong> | Beban Ditutup: <strong class="font-mono">${fmtRp(d.total_expense_closed)}</strong> | Transfer ke ${esc(d.retained_earnings_code)}: <strong class="font-mono">${fmtSignedRp(d.net_income_transferred)}</strong></div>
                </div>`;
            }
            Swal.fire("Tutup Buku Tahunan Selesai", d.message || "", "success");
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    // =========================================================================
    // 4. MASTER TARIF PAJAK & MASTER KONTAK PAJAK (NPWP / PKP)
    // =========================================================================

    async function fetchTaxRates() {
        const tbody = document.getElementById("taxRatesTableBody");
        if (!tbody) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-rates`);
            const json = await res.json();
            const list = json.data || [];
            tbody.innerHTML = list
                .map(
                    (r) => `
                    <tr class="hover:bg-slate-50">
                        <td class="px-4 py-2.5 font-mono font-extrabold text-xs text-blue-700">${esc(r.code)}</td>
                        <td class="px-4 py-2.5 text-xs font-bold text-slate-800">${esc(r.name)}</td>
                        <td class="px-4 py-2.5 text-center"><span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-slate-100 text-slate-700">${esc(r.tax_type)}</span></td>
                        <td class="px-4 py-2.5 text-right font-mono font-extrabold text-xs">${Number(r.rate_percent || 0)}%</td>
                        <td class="px-4 py-2.5 font-mono text-xs text-slate-600">${esc(r.account_code || "-")} ${r.account ? `— ${esc(r.account.name)}` : ""}</td>
                        <td class="px-4 py-2.5 font-mono text-xs text-slate-500">${esc(r.object_code || "-")}</td>
                        <td class="px-4 py-2.5 text-center">
                            <button type="button" onclick="deleteTaxRate(${r.ID})" class="w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white inline-flex items-center justify-center cursor-pointer"><i class="fas fa-trash text-[10px]"></i></button>
                        </td>
                    </tr>`,
                )
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-5 text-center text-rose-500 text-xs">Gagal memuat tarif pajak: ${esc(err.message)}</td></tr>`;
        }
    }

    async function openCreateTaxRateModal() {
        await ensureAccountsLoaded();
        const accOpts = getDetailAccounts()
            .map((a) => `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`)
            .join("");
        const { value: form } = await Swal.fire({
            title: "Tambah Master Tarif Pajak",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Kode Tarif</label>
                        <input type="text" id="sw_rate_code" placeholder="PPN_12" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono uppercase" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Jenis Pajak</label>
                        <select id="sw_rate_type" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">
                            <option value="PPN">PPN</option>
                            <option value="PPH21">PPh 21</option>
                            <option value="PPH22">PPh 22</option>
                            <option value="PPH23">PPh 23</option>
                            <option value="PPH4_2">PPh 4(2) Final</option>
                            <option value="PPH25">PPh 25</option>
                        </select>
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Nama Tarif Pajak</label>
                    <input type="text" id="sw_rate_name" placeholder="PPN 12% Barang Mewah" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tarif (%)</label>
                        <input type="number" id="sw_rate_pct" value="11" step="0.1" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Kode Objek Pajak DJP</label>
                        <input type="text" id="sw_rate_obj" placeholder="010 / 24-104-01" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Akun COA Tujuan</label>
                    <select id="sw_rate_acc" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">${accOpts}</select>
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Simpan Tarif",
            preConfirm: () => {
                const code = document.getElementById("sw_rate_code").value.trim();
                const name = document.getElementById("sw_rate_name").value.trim();
                if (!code || !name) {
                    Swal.showValidationMessage("Kode dan nama tarif wajib diisi");
                    return false;
                }
                return {
                    code,
                    name,
                    tax_type: document.getElementById("sw_rate_type").value,
                    rate_percent: Number(document.getElementById("sw_rate_pct").value || 0),
                    object_code: document.getElementById("sw_rate_obj").value.trim(),
                    account_code: document.getElementById("sw_rate_acc").value,
                };
            },
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-rates`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menyimpan tarif pajak");
            fetchTaxRates();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function deleteTaxRate(id) {
        const ok = await Swal.fire({
            title: "Hapus tarif pajak ini?",
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Hapus",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-rates/${id}`, { method: "DELETE" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menghapus tarif");
            fetchTaxRates();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function fetchTaxContacts() {
        const tbody = document.getElementById("taxContactsTableBody");
        if (!tbody) return;
        try {
            const search = document.getElementById("taxContactSearchInput")?.value || "";
            const qs = new URLSearchParams();
            if (search) qs.set("search", search);
            const res = await fetch(`${apiBase()}/api/accounting/tax-contacts?${qs.toString()}`);
            const json = await res.json();
            const list = json.data || [];
            if (list.length === 0) {
                tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400 text-xs">Belum ada kontak pajak (NPWP/NIK/PKP). Klik "+ Kontak Pajak".</td></tr>`;
                return;
            }
            tbody.innerHTML = list
                .map(
                    (c) => `
                    <tr class="hover:bg-slate-50">
                        <td class="px-4 py-2.5 text-xs font-bold text-slate-800">
                            <div>${esc(c.name)}</div>
                            ${c.address ? `<div class="text-[10px] text-slate-400 font-normal">${esc(c.address)}</div>` : ""}
                        </td>
                        <td class="px-4 py-2.5 text-center"><span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-slate-100 text-slate-700">${esc(c.contact_type)}</span></td>
                        <td class="px-4 py-2.5 font-mono text-xs">${esc(c.npwp || "-")}</td>
                        <td class="px-4 py-2.5 font-mono text-xs text-slate-500">${esc(c.nik || "-")}</td>
                        <td class="px-4 py-2.5 text-center">${c.is_pkp ? `<span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-emerald-100 text-emerald-700">PKP</span>` : `<span class="px-2 py-0.5 rounded-full text-[9px] font-bold bg-slate-100 text-slate-500">Non-PKP</span>`}</td>
                        <td class="px-4 py-2.5 text-center">
                            <button type="button" onclick="deleteTaxContact(${c.ID})" class="w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white inline-flex items-center justify-center cursor-pointer"><i class="fas fa-trash text-[10px]"></i></button>
                        </td>
                    </tr>`,
                )
                .join("");
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-5 text-center text-rose-500 text-xs">Gagal memuat kontak pajak: ${esc(err.message)}</td></tr>`;
        }
    }

    async function openCreateTaxContactModal() {
        const { value: form } = await Swal.fire({
            title: "Tambah Kontak Pajak (NPWP / PKP)",
            html: `
            <div class="text-left space-y-3 text-xs">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">Tipe Kontak</label>
                        <select id="sw_tc_type" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold">
                            <option value="CUSTOMER">Customer / Pelanggan</option>
                            <option value="VENDOR">Vendor / Supplier</option>
                            <option value="BOTH">Customer &amp; Vendor</option>
                        </select>
                    </div>
                    <div class="flex items-end pb-1.5">
                        <label class="inline-flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
                            <input type="checkbox" id="sw_tc_pkp" class="w-4 h-4 rounded" /> Status Pengusaha Kena Pajak (PKP)
                        </label>
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Nama Badan / Wajib Pajak</label>
                    <input type="text" id="sw_tc_name" placeholder="PT Langgeng Mitra Sejahtera" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold" />
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">NPWP (15/16 Digit)</label>
                        <input type="text" id="sw_tc_npwp" placeholder="01.234.567.8-901.000" class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                    <div>
                        <label class="block font-bold text-slate-600 mb-1">NIK (16 Digit)</label>
                        <input type="text" id="sw_tc_nik" placeholder="5171..." class="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono" />
                    </div>
                </div>
                <div>
                    <label class="block font-bold text-slate-600 mb-1">Alamat Faktur Pajak</label>
                    <input type="text" id="sw_tc_addr" placeholder="Jl. Sudirman No. 10 Denpasar" class="w-full border border-slate-200 rounded-xl px-3 py-2" />
                </div>
            </div>`,
            showCancelButton: true,
            confirmButtonText: "Simpan Kontak",
            preConfirm: () => {
                const name = document.getElementById("sw_tc_name").value.trim();
                if (!name) {
                    Swal.showValidationMessage("Nama kontak wajib diisi");
                    return false;
                }
                return {
                    contact_type: document.getElementById("sw_tc_type").value,
                    name,
                    npwp: document.getElementById("sw_tc_npwp").value.trim(),
                    nik: document.getElementById("sw_tc_nik").value.trim(),
                    is_pkp: !!document.getElementById("sw_tc_pkp").checked,
                    address: document.getElementById("sw_tc_addr").value.trim(),
                };
            },
        });
        if (!form) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-contacts`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(form),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menyimpan kontak pajak");
            fetchTaxContacts();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    async function deleteTaxContact(id) {
        const ok = await Swal.fire({
            title: "Hapus kontak pajak ini?",
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#e11d48",
            confirmButtonText: "Hapus",
        });
        if (!ok.isConfirmed) return;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/tax-contacts/${id}`, { method: "DELETE" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Gagal menghapus kontak");
            fetchTaxContacts();
        } catch (err) {
            Swal.fire("Gagal", err.message, "error");
        }
    }

    // =========================================================================
    // 5. SYNC-ALL AKUNTANSI REAL-TIME (KHUSUS SUPERADMIN — SSE PROGRESS BAR)
    // =========================================================================

    const SYNC_STEP_LABELS = [
        { step: 1, label: "Perlindungan Data Manual & Jurnal Sistem (Penyusutan, Closing, Opname)" },
        { step: 2, label: "Master 69 COA, 11 Header Hierarkis, Default Settings & 8 Tarif Pajak" },
        { step: 3, label: "Sinkronisasi Penjualan POS & Piutang Dagang (Lokasi + Jatuh Tempo AR Aging)" },
        { step: 4, label: "Sinkronisasi Retur Penjualan & Penyesuaian Piutang" },
        { step: 5, label: "Sinkronisasi Pembelian & Utang Dagang (AP + AP Aging)" },
        { step: 6, label: "Sinkronisasi Pengeluaran Operasional" },
        { step: 7, label: "Sinkronisasi Stock Opname Completed (Selisih Persediaan)" },
        { step: 8, label: "Periode Tahun Buku Historis & Audit Trail" },
    ];

    let syncAllRunning = false;

    function isCurrentUserSuperAdmin() {
        try {
            const u = typeof window.getUserDataFromToken === "function" ? window.getUserDataFromToken() : null;
            const norm = String((u && u.role) || "").toLowerCase().replace(/[-_\s]/g, "");
            return norm === "superadmin";
        } catch (_) {
            return false;
        }
    }

    function ensureSyncAllModalDOM() {
        let modal = document.getElementById("syncAllProgressModal");
        if (modal) return modal;
        modal = document.createElement("div");
        modal.id = "syncAllProgressModal";
        modal.className = "fixed inset-0 z-[100] hidden items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4";
        modal.innerHTML = `
            <div class="bg-white w-full max-w-2xl rounded-3xl shadow-2xl border border-slate-200 overflow-hidden animate-fade-in">
                <div class="px-6 py-5 text-white flex items-center justify-between gap-3" style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); color: #ffffff;">
                    <div class="flex items-center gap-3 min-w-0">
                        <div id="syncModalIconWrap" class="w-11 h-11 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300 shrink-0">
                            <i id="syncModalIcon" class="fas fa-sync-alt fa-spin text-lg"></i>
                        </div>
                        <div class="min-w-0">
                            <div class="flex items-center gap-2">
                                <h3 class="font-extrabold text-base tracking-tight">Sync-All Akuntansi (Fase 1–3)</h3>
                                <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-400/30">Superadmin</span>
                            </div>
                            <p id="syncModalSubtitle" class="text-xs text-slate-300 truncate mt-0.5">Menghubungkan ke server sinkronisasi real-time...</p>
                        </div>
                    </div>
                    <div class="text-right shrink-0">
                        <div id="syncModalPercent" class="text-2xl font-black font-mono text-amber-300 leading-none">0%</div>
                        <div id="syncModalStepBadge" class="text-[10px] font-bold text-slate-400 uppercase mt-1">Tahap 0 / 8</div>
                    </div>
                </div>

                <div class="p-6 space-y-5 max-h-[75vh] overflow-y-auto custom-scroll">
                    <!-- Live Progress Bar -->
                    <div>
                        <div class="w-full h-3.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200/80 shadow-inner">
                            <div id="syncModalProgressBar" class="h-full rounded-full transition-all duration-300 ease-out" style="width: 0%; background: linear-gradient(90deg, #f59e0b 0%, #2563eb 55%, #10b981 100%);"></div>
                        </div>
                        <div id="syncModalLiveMsg" class="mt-2 text-xs font-bold text-slate-700 bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-2.5 flex items-center gap-2">
                            <i class="fas fa-circle-notch fa-spin text-blue-600 text-xs shrink-0"></i>
                            <span>Mempersiapkan transaksi database...</span>
                        </div>
                    </div>

                    <!-- Live 8-Step Checklist -->
                    <div id="syncModalStepList" class="space-y-1.5"></div>

                    <!-- Summary Panel (ditampilkan saat 100% selesai / error) -->
                    <div id="syncModalSummaryBox" class="hidden"></div>
                </div>

                <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
                    <span id="syncModalFooterNote" class="text-[11px] font-semibold text-slate-500">
                        <i class="fas fa-shield-alt text-emerald-600 mr-1"></i> Data manual & jurnal Penyusutan/Closing/Opname dilindungi.
                    </span>
                    <button
                        type="button"
                        id="syncModalCloseBtn"
                        onclick="closeSyncAllModal()"
                        disabled
                        class="px-5 py-2.5 rounded-xl font-bold text-xs cursor-not-allowed transition-all" style="background-color: #e2e8f0; color: #64748b;"
                    >
                        Sedang Berjalan...
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        return modal;
    }

    function renderSyncStepList(currentStep, isDone, hasError) {
        const box = document.getElementById("syncModalStepList");
        if (!box) return;
        box.innerHTML = SYNC_STEP_LABELS.map((s) => {
            let state = "pending";
            if (isDone && !hasError) state = "done";
            else if (hasError && s.step === currentStep) state = "error";
            else if (s.step < currentStep) state = "done";
            else if (s.step === currentStep) state = "active";

            const rowCls =
                state === "done"
                    ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                    : state === "active"
                      ? "bg-blue-50 border-blue-200 text-blue-900 shadow-sm"
                      : state === "error"
                        ? "bg-rose-50 border-rose-200 text-rose-900"
                        : "bg-white border-slate-100 text-slate-400";

            const iconHtml =
                state === "done"
                    ? '<i class="fas fa-check-circle text-emerald-600 text-sm"></i>'
                    : state === "active"
                      ? '<i class="fas fa-spinner fa-spin text-blue-600 text-sm"></i>'
                      : state === "error"
                        ? '<i class="fas fa-times-circle text-rose-600 text-sm"></i>'
                        : '<i class="far fa-circle text-slate-300 text-sm"></i>';

            return `
                <div class="flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${rowCls}">
                    <span class="shrink-0 w-4 text-center">${iconHtml}</span>
                    <span class="font-mono text-[10px] font-black opacity-70 w-4">${s.step}.</span>
                    <span class="flex-1">${esc(s.label)}</span>
                </div>
            `;
        }).join("");
    }

    function updateSyncProgressUI(evt) {
        const pct = Math.max(0, Math.min(100, Number(evt.percent || 0)));
        const step = Number(evt.step || 0);
        const totalSteps = Number(evt.total_steps || 8);
        const isDone = Boolean(evt.done);
        const hasError = Boolean(evt.error);

        const bar = document.getElementById("syncModalProgressBar");
        const pctEl = document.getElementById("syncModalPercent");
        const stepBadge = document.getElementById("syncModalStepBadge");
        const liveMsg = document.getElementById("syncModalLiveMsg");
        const subtitle = document.getElementById("syncModalSubtitle");
        const icon = document.getElementById("syncModalIcon");
        const iconWrap = document.getElementById("syncModalIconWrap");
        const closeBtn = document.getElementById("syncModalCloseBtn");
        const summaryBox = document.getElementById("syncModalSummaryBox");

        if (bar) {
            bar.style.width = `${pct}%`;
            if (hasError) {
                bar.style.background = "#e11d48";
            } else if (isDone) {
                bar.style.background = "#059669";
            } else {
                bar.style.background = "linear-gradient(90deg, #f59e0b 0%, #2563eb 55%, #10b981 100%)";
            }
        }
        if (pctEl) {
            pctEl.textContent = `${pct}%`;
            pctEl.className = `text-2xl font-black font-mono leading-none ${hasError ? "text-rose-400" : isDone ? "text-emerald-400" : "text-amber-300"}`;
        }
        if (stepBadge) stepBadge.textContent = `Tahap ${step} / ${totalSteps}`;
        if (subtitle) subtitle.textContent = hasError ? "Sinkronisasi dihentikan karena error" : isDone ? "Seluruh data akuntansi berhasil disinkronkan!" : "Memproses sinkronisasi database secara real-time...";

        if (liveMsg) {
            const msgIcon = hasError
                ? '<i class="fas fa-exclamation-triangle text-rose-600 text-xs shrink-0"></i>'
                : isDone
                  ? '<i class="fas fa-check-circle text-emerald-600 text-xs shrink-0"></i>'
                  : '<i class="fas fa-circle-notch fa-spin text-blue-600 text-xs shrink-0"></i>';
            liveMsg.className = `mt-2 text-xs font-bold rounded-xl px-3.5 py-2.5 flex items-center gap-2 border ${
                hasError
                    ? "bg-rose-50 border-rose-200 text-rose-800"
                    : isDone
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-slate-50 border-slate-200/80 text-slate-700"
            }`;
            liveMsg.innerHTML = `${msgIcon}<span>${esc(evt.message || "")}</span>`;
        }

        renderSyncStepList(step, isDone, hasError);

        if (isDone) {
            if (icon && iconWrap) {
                if (hasError) {
                    icon.className = "fas fa-exclamation-triangle text-lg";
                    iconWrap.className = "w-11 h-11 rounded-2xl bg-rose-500/20 border border-rose-400/40 flex items-center justify-center text-rose-300 shrink-0";
                } else {
                    icon.className = "fas fa-check-circle text-lg";
                    iconWrap.className = "w-11 h-11 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300 shrink-0";
                }
            }
            if (closeBtn) {
                closeBtn.disabled = false;
                closeBtn.className = "px-5 py-2.5 rounded-xl font-bold text-xs cursor-pointer transition-all shadow-sm";
                closeBtn.style.backgroundColor = hasError ? "#dc2626" : "#059669";
                closeBtn.style.color = "#ffffff";
                closeBtn.innerHTML = hasError ? '<i class="fas fa-times mr-1"></i> Tutup' : '<i class="fas fa-check mr-1"></i> Selesai & Muat Ulang Data';
            }

            if (summaryBox && !hasError && evt.summary) {
                const s = evt.summary;
                summaryBox.classList.remove("hidden");
                summaryBox.innerHTML = `
                    <div class="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-3">
                        <div class="text-xs font-extrabold text-emerald-900 flex items-center gap-1.5">
                            <i class="fas fa-clipboard-check text-emerald-600"></i> Ringkasan Hasil Sinkronisasi Lengkap
                        </div>
                        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                            <div class="bg-white rounded-xl p-2.5 border border-emerald-100">
                                <div class="text-[10px] font-bold text-slate-400 uppercase">Jurnal Baru</div>
                                <div class="text-base font-black text-blue-700 font-mono">${Number(s.total_new_journals || 0)}</div>
                            </div>
                            <div class="bg-white rounded-xl p-2.5 border border-emerald-100">
                                <div class="text-[10px] font-bold text-slate-400 uppercase">Piutang (AR)</div>
                                <div class="text-base font-black text-emerald-700 font-mono">${Number(s.piutang_synced || 0)}</div>
                            </div>
                            <div class="bg-white rounded-xl p-2.5 border border-emerald-100">
                                <div class="text-[10px] font-bold text-slate-400 uppercase">Utang Baru (AP)</div>
                                <div class="text-base font-black text-amber-700 font-mono">${Number(s.utang_synced || 0)}</div>
                            </div>
                            <div class="bg-white rounded-xl p-2.5 border border-emerald-100">
                                <div class="text-[10px] font-bold text-slate-400 uppercase">Periode & Pajak</div>
                                <div class="text-base font-black text-purple-700 font-mono">${Number(s.periods_ensured || 0)} / ${Number(s.tax_rates_ensured || 0)}</div>
                            </div>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-700">
                            <div class="bg-white/90 rounded-xl p-2.5 border border-slate-200/70 space-y-0.5">
                                <div class="font-extrabold text-slate-800 mb-1">Rincian Transaksi Tersinkron:</div>
                                <div>• Penjualan (Sales): <strong class="font-mono">${Number(s.sales_synced || 0)}</strong> nota</div>
                                <div>• Retur Penjualan: <strong class="font-mono">${Number(s.retur_synced || 0)}</strong> transaksi</div>
                                <div>• Pembelian (Purchase): <strong class="font-mono">${Number(s.purchases_synced || 0)}</strong> nota</div>
                                <div>• Pengeluaran (Expense): <strong class="font-mono">${Number(s.expenses_synced || 0)}</strong> catatan</div>
                                <div>• Stock Opname Completed: <strong class="font-mono">${Number(s.opname_synced || 0)}</strong> sesi</div>
                            </div>
                            <div class="bg-white/90 rounded-xl p-2.5 border border-slate-200/70 space-y-0.5">
                                <div class="font-extrabold text-emerald-800 mb-1"><i class="fas fa-shield-alt mr-1"></i> Data Aman Dilindungi:</div>
                                <div>• Akun COA Manual: <strong class="font-mono">${Number(s.preserved_manual_accounts || 0)}</strong> akun</div>
                                <div>• Jurnal Manual Akuntan: <strong class="font-mono">${Number(s.preserved_manual_journals || 0)}</strong> jurnal</div>
                                <div>• Jurnal Sistem Fase 2–3: <strong class="font-mono">${Number(s.preserved_system_journals || 0)}</strong> (Susut/Closing/Opname)</div>
                                <div>• Piutang / Utang Manual: <strong class="font-mono">${Number(s.preserved_manual_piutang || 0)}</strong> / <strong class="font-mono">${Number(s.preserved_manual_utang || 0)}</strong></div>
                            </div>
                        </div>
                    </div>
                `;
            }
        }
    }

    function closeSyncAllModal() {
        if (syncAllRunning) return;
        const modal = document.getElementById("syncAllProgressModal");
        if (modal) {
            modal.classList.add("hidden");
            modal.classList.remove("flex");
        }
        // Muat ulang seluruh tampilan akuntansi agar data sinkron langsung muncul
        if (typeof window.fetchAccounts === "function") window.fetchAccounts();
        if (typeof window.fetchJournals === "function") window.fetchJournals();
        if (typeof window.onStoreFilterChanged === "function") window.onStoreFilterChanged();
    }

    async function startSuperAdminSyncAll() {
        if (!isCurrentUserSuperAdmin()) {
            Swal.fire(
                "Akses Ditolak",
                "Fitur Sync-All Akuntansi hanya dapat dieksekusi oleh akun Superadmin.",
                "error",
            );
            return;
        }
        if (syncAllRunning) return;

        const confirm = await Swal.fire({
            title: "Jalankan Sync-All Akuntansi?",
            html: `<div class="text-left text-xs text-slate-600 space-y-2">
                <p>Proses ini akan menyinkronkan ulang seluruh data transaksi operasional POS ke sistem akuntansi (Fase 1–3):</p>
                <ul class="list-disc pl-5 space-y-1">
                    <li>69 Bagan Akun (COA), 11 Header, Default Settings & 8 Master Tarif Pajak</li>
                    <li>Penjualan (BRI/BNI/Mandiri + PPN), Retur, Pembelian, Pengeluaran, & Stock Opname</li>
                    <li>Piutang Dagang (lengkap Lokasi & Jatuh Tempo AR Aging) & Utang Dagang (AP Aging)</li>
                    <li>Periode Tahun Buku historis (12 bulan per tahun transaksi)</li>
                </ul>
                <p class="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold">
                    <i class="fas fa-shield-alt mr-1"></i> Seluruh data manual (COA, Jurnal, Piutang, Utang) serta jurnal Penyusutan, Tutup Buku, dan Stock Opname tetap dilindungi 100%.
                </p>
            </div>`,
            icon: "question",
            showCancelButton: true,
            confirmButtonColor: "#d97706",
            confirmButtonText: "Ya, Mulai Sync-All",
            cancelButtonText: "Batal",
        });
        if (!confirm.isConfirmed) return;

        syncAllRunning = true;
        const modal = ensureSyncAllModalDOM();
        // Reset modal state
        const summaryBox = document.getElementById("syncModalSummaryBox");
        if (summaryBox) {
            summaryBox.classList.add("hidden");
            summaryBox.innerHTML = "";
        }
        const bar = document.getElementById("syncModalProgressBar");
        if (bar) {
            bar.style.background = "linear-gradient(90deg, #f59e0b 0%, #2563eb 55%, #10b981 100%)";
            bar.style.width = "2%";
        }
        const closeBtn = document.getElementById("syncModalCloseBtn");
        if (closeBtn) {
            closeBtn.disabled = true;
            closeBtn.className = "px-5 py-2.5 rounded-xl font-bold text-xs cursor-not-allowed transition-all";
            closeBtn.style.backgroundColor = "#e2e8f0";
            closeBtn.style.color = "#64748b";
            closeBtn.textContent = "Sedang Berjalan...";
        }
        const icon = document.getElementById("syncModalIcon");
        const iconWrap = document.getElementById("syncModalIconWrap");
        if (icon && iconWrap) {
            icon.className = "fas fa-sync-alt fa-spin text-lg";
            iconWrap.className = "w-11 h-11 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300 shrink-0";
        }
        renderSyncStepList(1, false, false);

        modal.classList.remove("hidden");
        modal.classList.add("flex");

        let lastStep = 1;
        let lastPercent = 5;
        try {
            const res = await fetch(`${apiBase()}/api/accounting/sync-all/stream`, {
                method: "POST",
                headers: { Accept: "text/event-stream" },
            });

            if (!res.ok) {
                let errMsg = `Gagal menjalankan Sync-All (HTTP ${res.status})`;
                if (res.status === 405) {
                    errMsg = "Endpoint Sync-All Stream belum aktif di server backend (HTTP 405). Pastikan server Go backend sudah di-restart.";
                }
                try {
                    const errJson = await res.json();
                    if (errJson && errJson.error) errMsg = errJson.error;
                } catch (_) {}
                throw new Error(errMsg);
            }

            if (!res.body || typeof res.body.getReader !== "function") {
                throw new Error("Browser tidak mendukung streaming progress real-time");
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder("utf-8");
            let buffer = "";
            let receivedDone = false;

            const processSSEBlock = (block) => {
                const lines = block.split(/\r?\n/);
                const dataLines = [];
                for (const line of lines) {
                    if (line.startsWith("data:")) {
                        dataLines.push(line.slice(5).trim());
                    }
                }
                if (dataLines.length === 0) return;
                try {
                    const evt = JSON.parse(dataLines.join("\n"));
                    if (evt.step) lastStep = Number(evt.step);
                    if (evt.percent != null) lastPercent = Number(evt.percent);
                    if (evt.done) receivedDone = true;
                    updateSyncProgressUI(evt);
                } catch (e) {
                    console.warn("[Sync-All SSE] Gagal parse chunk:", e);
                }
            };

            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const blocks = buffer.split(/\r?\n\r?\n/);
                buffer = blocks.pop() || "";
                for (const blk of blocks) {
                    if (blk.trim()) processSSEBlock(blk);
                }
            }
            if (buffer.trim()) processSSEBlock(buffer);

            if (!receivedDone) {
                throw new Error("Koneksi streaming terputus sebelum sinkronisasi selesai");
            }
        } catch (err) {
            updateSyncProgressUI({
                step: lastStep,
                total_steps: 8,
                percent: lastPercent,
                stage: "error",
                message: err.message || "Terjadi kesalahan saat sinkronisasi",
                done: true,
                error: err.message || "Terjadi kesalahan",
            });
        } finally {
            syncAllRunning = false;
        }
    }

    // =========================================================================
    // EKSPOR GLOBAL KE WINDOW
    // =========================================================================
    window.switchFiscalSubTab = switchFiscalSubTab;
    window.fetchFiscalTab = fetchFiscalTab;
    window.fetchFiscalReconciliation = fetchFiscalReconciliation;
    window.openManualFiscalAdjModal = openManualFiscalAdjModal;
    window.deleteManualFiscalAdjustment = deleteManualFiscalAdjustment;
    window.fetchMonthlyTaxRecap = fetchMonthlyTaxRecap;
    window.openCreateTaxRecordModal = openCreateTaxRecordModal;
    window.deleteTaxRecord = deleteTaxRecord;
    window.exportCoretaxFile = exportCoretaxFile;
    window.runMonthlyClosingUI = runMonthlyClosingUI;
    window.runAnnualClosingUI = runAnnualClosingUI;
    window.fetchTaxRates = fetchTaxRates;
    window.openCreateTaxRateModal = openCreateTaxRateModal;
    window.deleteTaxRate = deleteTaxRate;
    window.fetchTaxContacts = fetchTaxContacts;
    window.openCreateTaxContactModal = openCreateTaxContactModal;
    window.deleteTaxContact = deleteTaxContact;
    window.startSuperAdminSyncAll = startSuperAdminSyncAll;
    window.closeSyncAllModal = closeSyncAllModal;
})();
