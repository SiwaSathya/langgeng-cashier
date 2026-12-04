/**
 * SmartPOS - Modul Inbox Persetujuan Penghapusan Pengeluaran
 * Alur kerja setara dengan Inbox Persetujuan Hapus Penjualan (riwayat.html) & Edit Produk (product.html):
 * - Kasir / Super-Kasir mengajukan penghapusan pengeluaran -> Status Pending di Inbox
 * - Admin / Super Admin meninjau, menyetujui (hapus pengeluaran + jurnal atomik) atau menolak
 * - Pengaju dapat membatalkan pengajuan miliknya sendiri selama masih Pending
 */

(function () {
    const getApiBase = () => {
        const base = window.BASE_URL || "http://127.0.0.1:4000";
        return window.API_URL || base + "/api";
    };

    const getAuthHeaders = (json = false) => {
        const headers = {};
        if (json) headers["Content-Type"] = "application/json";
        const token = localStorage.getItem("token");
        if (token) headers["Authorization"] = `Bearer ${token}`;
        return headers;
    };

    const esc = (val) => {
        if (typeof window.escapeHTML === "function") return window.escapeHTML(val);
        return String(val ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    };

    const getCurUser = () => {
        if (typeof window.getUserDataFromToken === "function") {
            return window.getUserDataFromToken() || {};
        }
        return {};
    };

    const getNormRole = () => {
        const u = getCurUser();
        return String(u.role || "")
            .toLowerCase()
            .trim()
            .replace(/[-_]/g, "");
    };

    const getActorId = () => {
        const u = getCurUser();
        return String(u.user_id || u.id || u.ID || u.userID || "").trim();
    };

    const isApproverRole = () => {
        const r = getNormRole();
        return r === "admin" || r === "superadmin";
    };

    const canRequestDeleteRole = () => {
        const r = getNormRole();
        return r === "kasir" || r === "superkasir" || r === "supersubkasir";
    };

    const formatRupiah = (val) => {
        return new Intl.NumberFormat("id-ID", {
            style: "currency",
            currency: "IDR",
            maximumFractionDigits: 0,
        }).format(Number(val || 0));
    };

    const formatDateTime = (dt) => {
        if (!dt) return "-";
        try {
            return new Date(dt).toLocaleString("id-ID", {
                day: "2-digit",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
            });
        } catch (_) {
            return "-";
        }
    };

    const formatDateOnly = (dt) => {
        if (!dt) return "-";
        try {
            return new Date(dt).toLocaleDateString("id-ID", {
                day: "numeric",
                month: "short",
                year: "numeric",
            });
        } catch (_) {
            return "-";
        }
    };

    // State global untuk sinkronisasi badge & status pending per baris pengeluaran
    window.activeExpenseTab = "list";
    window.pendingExpenseDeleteIdSet = new Set();
    let inboxItemsCache = [];
    let inboxSummaryCache = {
        pending_count: 0,
        approved_count: 0,
        rejected_count: 0,
        cancelled_count: 0,
        total_count: 0,
    };

    function updateExpenseApprovalBadgeUI(count) {
        const badge = document.getElementById("expensePendingApprovalBadge");
        if (!badge) return;
        const num = Number(count || 0);
        if (num > 0) {
            badge.innerText = num > 99 ? "99+" : String(num);
            badge.classList.remove("hidden");
        } else {
            badge.classList.add("hidden");
        }
    }

    function updateExpenseApprovalHintUI() {
        const hintEl = document.getElementById("expenseApprovalQuickHintText");
        if (!hintEl) return;
        const r = getNormRole();
        if (r === "admin" || r === "superadmin") {
            hintEl.innerText =
                "Tinjau pengajuan hapus pengeluaran dari Kasir / Super-Kasir atau hapus langsung dari daftar";
        } else if (r === "akuntan") {
            hintEl.innerText =
                "Mode baca saja — pantau daftar pengeluaran & riwayat persetujuan penghapusan";
        } else {
            hintEl.innerText =
                "Penghapusan pengeluaran oleh Kasir / Super-Kasir memerlukan persetujuan Admin / Super Admin";
        }
    }

    async function fetchExpenseDeletePendingBadge() {
        updateExpenseApprovalHintUI();
        try {
            const res = await fetch(
                `${getApiBase()}/expenses/delete-requests?status=Pending&limit=200`,
                { headers: getAuthHeaders() },
            );
            if (!res.ok) return;
            const payload = await res.json().catch(() => ({}));
            const list = Array.isArray(payload.data) ? payload.data : [];
            const summary = payload.summary || {};

            window.pendingExpenseDeleteIdSet = new Set(
                list
                    .map((item) => Number(item.expense_id || 0))
                    .filter((id) => id > 0),
            );
            updateExpenseApprovalBadgeUI(
                summary.pending_count ?? list.length ?? 0,
            );
        } catch (err) {
            console.warn("Gagal memuat ringkasan approval hapus pengeluaran:", err);
        }
    }

    function switchExpenseTab(tab) {
        window.activeExpenseTab = tab === "approvals" ? "approvals" : "list";
        const listCard = document.getElementById("expenseListCard");
        const inboxSec = document.getElementById("expenseApprovalInboxSection");
        const btnList = document.getElementById("tabBtnExpenses");
        const btnApp = document.getElementById("tabBtnExpenseApprovals");

        const activeCls =
            "flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-5 py-2 sm:py-2.5 rounded-lg sm:rounded-xl text-xs sm:text-sm font-extrabold transition-all cursor-pointer bg-blue-600 text-white shadow-sm";
        const inactiveCls =
            "flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-5 py-2 sm:py-2.5 rounded-lg sm:rounded-xl text-xs sm:text-sm font-extrabold transition-all cursor-pointer text-slate-600 hover:bg-slate-50";

        if (window.activeExpenseTab === "approvals") {
            listCard?.classList.add("hidden");
            inboxSec?.classList.remove("hidden");
            if (btnList) btnList.className = inactiveCls;
            if (btnApp) btnApp.className = activeCls;

            const titleEl = document.getElementById("expInboxHeadingTitle");
            const subEl = document.getElementById("expInboxHeadingSubtitle");
            if (isApproverRole()) {
                if (titleEl) titleEl.innerText = "Inbox Persetujuan Hapus Pengeluaran";
                if (subEl)
                    subEl.innerText =
                        "Tinjau pengajuan hapus data pengeluaran dari Kasir / Super-Kasir sebelum data & jurnal akuntansi dihapus.";
            } else if (getNormRole() === "akuntan") {
                if (titleEl) titleEl.innerText = "Riwayat Persetujuan Hapus Pengeluaran";
                if (subEl)
                    subEl.innerText =
                        "Pantau pengajuan penghapusan pengeluaran beserta jejak persetujuan Admin / Super Admin.";
            } else {
                if (titleEl) titleEl.innerText = "Status Pengajuan Hapus Pengeluaran";
                if (subEl)
                    subEl.innerText =
                        "Pantau status persetujuan Admin / Super Admin atas pengajuan hapus pengeluaran Anda.";
            }

            fetchExpenseApprovalInbox();
        } else {
            listCard?.classList.remove("hidden");
            inboxSec?.classList.add("hidden");
            if (btnList) btnList.className = activeCls;
            if (btnApp) btnApp.className = inactiveCls;
        }
    }

    function setExpenseInboxStatusFilter(statusVal) {
        const sel = document.getElementById("expInboxStatusFilter");
        if (sel) sel.value = statusVal;
        renderExpenseApprovalInbox();
    }

    async function fetchExpenseApprovalInbox() {
        const listEl = document.getElementById("expenseApprovalInboxList");
        if (listEl) {
            listEl.innerHTML = `
                <div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-400">
                    <i class="fas fa-spinner fa-spin text-blue-500 text-2xl mb-2"></i>
                    <p class="text-xs font-bold">Memuat data pengajuan hapus pengeluaran...</p>
                </div>
            `;
        }

        try {
            const res = await fetch(
                `${getApiBase()}/expenses/delete-requests?status=all&limit=200`,
                { headers: getAuthHeaders() },
            );
            const payload = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(payload.error || payload.message || "Gagal memuat inbox persetujuan");
            }

            inboxItemsCache = Array.isArray(payload.data) ? payload.data : [];
            inboxSummaryCache = payload.summary || {
                pending_count: 0,
                approved_count: 0,
                rejected_count: 0,
                cancelled_count: 0,
                total_count: inboxItemsCache.length,
            };

            window.pendingExpenseDeleteIdSet = new Set(
                inboxItemsCache
                    .filter((item) => item.status === "Pending")
                    .map((item) => Number(item.expense_id || 0))
                    .filter((id) => id > 0),
            );

            // Update KPI Cards & Badge
            const elPending = document.getElementById("expInboxStatPending");
            const elApproved = document.getElementById("expInboxStatApproved");
            const elRejected = document.getElementById("expInboxStatRejected");
            const elTotal = document.getElementById("expInboxStatTotal");

            if (elPending) elPending.innerText = String(inboxSummaryCache.pending_count || 0);
            if (elApproved) elApproved.innerText = String(inboxSummaryCache.approved_count || 0);
            if (elRejected) elRejected.innerText = String(inboxSummaryCache.rejected_count || 0);
            if (elTotal) elTotal.innerText = String(inboxSummaryCache.total_count || 0);

            updateExpenseApprovalBadgeUI(inboxSummaryCache.pending_count || 0);
            renderExpenseApprovalInbox();
        } catch (err) {
            if (listEl) {
                listEl.innerHTML = `
                    <div class="bg-white rounded-2xl border border-rose-200 p-8 text-center text-rose-500">
                        <i class="fas fa-exclamation-triangle text-2xl mb-2"></i>
                        <p class="text-xs font-bold">${esc(err.message || "Gagal memuat data inbox")}</p>
                    </div>
                `;
            }
        }
    }

    function renderExpenseApprovalInbox() {
        const listEl = document.getElementById("expenseApprovalInboxList");
        if (!listEl) return;

        const statusFilter =
            document.getElementById("expInboxStatusFilter")?.value || "Pending";
        const q = (
            document.getElementById("expInboxSearchInput")?.value || ""
        )
            .toLowerCase()
            .trim();
        const isApprover = isApproverRole();
        const actorId = getActorId();

        const filtered = inboxItemsCache.filter((item) => {
            if (statusFilter !== "all" && item.status !== statusFilter) {
                return false;
            }
            if (!q) return true;
            const hay = [
                item.request_no,
                item.nota,
                item.deskripsi,
                item.kategori,
                item.location,
                item.reason,
                item.requested_by_name,
                item.reviewed_by_name,
                item.review_note,
                String(item.expense_id || ""),
            ]
                .join(" ")
                .toLowerCase();
            return hay.includes(q);
        });

        if (filtered.length === 0) {
            listEl.innerHTML = `
                <div class="bg-white rounded-2xl border border-slate-200 p-10 sm:p-14 text-center">
                    <div class="w-14 h-14 mx-auto rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-center text-slate-300 text-2xl mb-3">
                        <i class="fas fa-inbox"></i>
                    </div>
                    <p class="font-extrabold text-slate-700 text-sm">Tidak ada pengajuan untuk filter ini</p>
                    <p class="text-xs text-slate-400 font-medium mt-1">Ubah filter status atau kata kunci pencarian untuk melihat riwayat lainnya.</p>
                </div>
            `;
            return;
        }

        listEl.innerHTML = filtered
            .map((item) => {
                const reqId = item.ID ?? item.id;
                const status = item.status || "Pending";
                const isPending = status === "Pending";
                const isApproved = status === "Approved";
                const isRejected = status === "Rejected";
                const isOwner =
                    actorId !== "" &&
                    String(item.requested_by_id || "") === actorId;

                let statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-slate-100 text-slate-500 border border-slate-200"><i class="fas fa-ban"></i> Dibatalkan</span>`;
                if (isPending) {
                    statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-amber-50 text-amber-700 border border-amber-300"><i class="fas fa-clock animate-pulse"></i> Menunggu Approval</span>`;
                } else if (isApproved) {
                    statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-emerald-50 text-emerald-700 border border-emerald-200"><i class="fas fa-check-circle"></i> ${item.is_auto_approved ? "Auto-Approved" : "Disetujui"}</span>`;
                } else if (isRejected) {
                    statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-rose-50 text-rose-700 border border-rose-200"><i class="fas fa-times-circle"></i> Ditolak</span>`;
                }

                const shiftVal = item.shift;
                const shiftLabel =
                    shiftVal && Number(shiftVal) > 0
                        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">Shift ${Number(shiftVal)}</span>`
                        : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">Belum Tutup Shift</span>`;

                let actionButtons = "";
                if (isPending) {
                    if (isApprover) {
                        actionButtons = `
                            <div class="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                                <button type="button" onclick="reviewExpenseDeleteRequest(${reqId}, 'approve')" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition-all cursor-pointer">
                                    <i class="fas fa-check-circle"></i> Setujui &amp; Hapus
                                </button>
                                <button type="button" onclick="reviewExpenseDeleteRequest(${reqId}, 'reject')" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-extrabold transition-all cursor-pointer">
                                    <i class="fas fa-times-circle"></i> Tolak Pengajuan
                                </button>
                            </div>
                        `;
                    } else if (isOwner) {
                        actionButtons = `
                            <div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                                <button type="button" onclick="cancelExpenseDeleteRequest(${reqId})" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-600 border border-slate-200 hover:border-rose-200 text-xs font-bold transition-all cursor-pointer">
                                    <i class="fas fa-undo"></i> Batalkan Pengajuan
                                </button>
                            </div>
                        `;
                    }
                }

                const reviewBlock =
                    !isPending && (item.reviewed_by_name || item.review_note)
                        ? `
                    <div class="mt-2.5 p-2.5 sm:p-3 rounded-xl border ${
                        isApproved
                            ? "bg-emerald-50/60 border-emerald-200 text-emerald-900"
                            : isRejected
                              ? "bg-rose-50/60 border-rose-200 text-rose-900"
                              : "bg-slate-50 border-slate-200 text-slate-700"
                    } text-xs">
                        <div class="flex flex-wrap items-center justify-between gap-1.5 font-bold text-[11px]">
                            <span><i class="fas fa-user-shield mr-1"></i>${
                                isApproved
                                    ? "Disetujui oleh"
                                    : isRejected
                                      ? "Ditolak oleh"
                                      : "Dibatalkan oleh"
                            }: ${esc(item.reviewed_by_name || "-")} ${
                                item.reviewed_by_role
                                    ? `<span class="uppercase text-[10px] opacity-75">(${esc(item.reviewed_by_role)})</span>`
                                    : ""
                            }</span>
                            <span class="text-[10px] opacity-75 font-mono">${esc(formatDateTime(item.reviewed_at))}</span>
                        </div>
                        ${
                            item.review_note
                                ? `<p class="mt-1 text-[11px] font-medium opacity-90">Catatan: ${esc(item.review_note)}</p>`
                                : ""
                        }
                    </div>
                `
                        : "";

                return `
                    <div class="bg-white rounded-2xl border ${isPending ? "border-amber-200/90 shadow-sm" : "border-slate-200 shadow-2xs"} p-4 sm:p-5 transition-all">
                        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                            <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-rose-50 text-rose-700 border border-rose-200">
                                    <i class="fas fa-trash-can"></i> Hapus Pengeluaran
                                </span>
                                ${statusBadge}
                                <span class="font-mono text-[11px] font-extrabold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">${esc(item.request_no || `EXPDEL-${reqId}`)}</span>
                            </div>
                            <div class="flex items-center gap-2 text-[11px] text-slate-400 font-semibold">
                                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-100 font-bold text-[10px]">
                                    <i class="fas fa-store text-[9px]"></i> ${esc(item.location || "Toko Utama")}
                                </span>
                                <span class="font-mono">${esc(formatDateTime(item.CreatedAt || item.created_at))}</span>
                            </div>
                        </div>

                        <div class="mt-3 grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                            <div class="md:col-span-7 bg-slate-50/80 border border-slate-200/70 rounded-xl p-3 space-y-1.5">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <span class="text-[10px] font-mono font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-1.5 py-0.5 rounded">ID #${esc(item.expense_id)}</span>
                                    <span class="text-[10px] font-mono font-bold text-slate-600 bg-white border border-slate-200 px-1.5 py-0.5 rounded">#${esc(item.nota || "-")}</span>
                                    <span class="text-[10px] font-bold text-slate-600 bg-slate-200/70 px-1.5 py-0.5 rounded">${esc(item.kategori || "Umum")}</span>
                                    ${shiftLabel}
                                </div>
                                <p class="font-extrabold text-slate-800 text-xs sm:text-sm leading-snug">${esc(item.deskripsi || "-")}</p>
                                <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500">
                                    <span><i class="fas fa-calendar-day mr-1 text-slate-400"></i>Tgl Pengeluaran: <b class="text-slate-700">${esc(formatDateOnly(item.tanggal))}</b></span>
                                    <span><i class="fas fa-user mr-1 text-slate-400"></i>Dicatat: <b class="text-slate-700">${esc(item.expense_user_name || "Kasir")}</b></span>
                                </div>
                            </div>

                            <div class="md:col-span-5 flex flex-col justify-between gap-2">
                                <div class="bg-rose-50/60 border border-rose-200/70 rounded-xl p-3 flex items-center justify-between">
                                    <span class="text-[10px] font-extrabold uppercase tracking-wider text-rose-700">Nominal Dihapus</span>
                                    <span class="font-mono font-black text-base sm:text-lg text-rose-600">${esc(formatRupiah(item.total))}</span>
                                </div>
                                <div class="bg-amber-50/50 border border-amber-200/80 rounded-xl p-3 text-xs">
                                    <div class="flex items-center gap-1.5 text-[10px] font-extrabold uppercase text-amber-700 mb-1">
                                        <i class="fas fa-comment-dots"></i>
                                        <span>Alasan dari ${esc(item.requested_by_name || "Kasir")} (${esc(String(item.requested_by_role || "").toUpperCase())})</span>
                                    </div>
                                    <p class="text-slate-700 font-semibold text-xs leading-relaxed">${esc(item.reason || "-")}</p>
                                </div>
                            </div>
                        </div>

                        ${reviewBlock}
                        ${actionButtons}
                    </div>
                `;
            })
            .join("");
    }

    async function requestDeleteExpense(id) {
        const numericId = Number(id);
        if (!Number.isInteger(numericId) || numericId <= 0) {
            Swal.fire("Gagal", "ID pengeluaran tidak valid.", "error");
            return;
        }

        if (!canRequestDeleteRole() && !isApproverRole()) {
            Swal.fire(
                "Akses Ditolak",
                "Role Anda tidak memiliki izin mengajukan penghapusan pengeluaran.",
                "error",
            );
            return;
        }

        if (window.pendingExpenseDeleteIdSet && window.pendingExpenseDeleteIdSet.has(numericId)) {
            const goInbox = await Swal.fire({
                title: "Sudah Dalam Antrean Persetujuan",
                text: "Pengeluaran ini sudah memiliki pengajuan hapus yang sedang menunggu persetujuan Admin / Super Admin.",
                icon: "info",
                showCancelButton: true,
                confirmButtonText: "Buka Inbox Persetujuan",
                cancelButtonText: "Tutup",
                confirmButtonColor: "#2563EB",
            });
            if (goInbox.isConfirmed) {
                switchExpenseTab("approvals");
            }
            return;
        }

        const list = Array.isArray(window.currentExpensesList)
            ? window.currentExpensesList
            : [];
        const exp = list.find(
            (item) => Number(item.ID || item.id) === numericId,
        );

        const expNota = exp?.nota || `#${numericId}`;
        const expDesc = exp?.deskripsi || exp?.keterangan || "-";
        const expKat = exp?.kategori || "Umum";
        const expLoc = exp?.location || exp?.user?.location || "Toko Utama";
        const expTotal = formatRupiah(exp?.total || 0);
        const expDate = formatDateOnly(exp?.tanggal || exp?.CreatedAt);

        const modal = await Swal.fire({
            title: `<div class="flex items-center gap-2.5 text-slate-800 font-extrabold text-base sm:text-lg">
                <span class="w-8 h-8 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center text-sm shrink-0"><i class="fas fa-paper-plane"></i></span>
                <span>Ajukan Hapus Pengeluaran</span>
            </div>`,
            html: `
                <div class="text-left text-xs space-y-3 p-1">
                    <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 text-amber-900">
                        <p class="font-bold flex items-center gap-1.5 mb-0.5">
                            <i class="fas fa-shield-halved text-amber-600"></i> Memerlukan Persetujuan Admin / Super Admin
                        </p>
                        <p class="text-[11px] text-amber-800/90 leading-relaxed">
                            Data pengeluaran dan jurnal kas <b>belum langsung dihapus</b>. Pengajuan akan masuk ke Inbox Persetujuan untuk ditinjau terlebih dahulu.
                        </p>
                    </div>
                    <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1">
                        <div class="flex items-center justify-between gap-2">
                            <span class="font-mono font-bold text-indigo-700 text-[11px]">ID #${esc(numericId)} • ${esc(expNota)}</span>
                            <span class="font-mono font-black text-rose-600 text-xs">${esc(expTotal)}</span>
                        </div>
                        <p class="font-bold text-slate-800 text-xs">${esc(expDesc)}</p>
                        <p class="text-[11px] text-slate-500">${esc(expKat)} • ${esc(expLoc)} • ${esc(expDate)}</p>
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold uppercase text-slate-500 mb-1.5">
                            Alasan Penghapusan <span class="text-rose-500">*</span>
                        </label>
                        <textarea
                            id="expDeleteReasonInput"
                            rows="3"
                            placeholder="Jelaskan alasan penghapusan (contoh: salah input nominal, double catat nota bensin, dsb.)..."
                            class="w-full bg-white border border-slate-200 rounded-xl p-2.5 text-xs font-semibold text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
                        ></textarea>
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText:
                '<i class="fas fa-paper-plane mr-1"></i> Kirim Pengajuan Hapus',
            cancelButtonText: "Batal",
            confirmButtonColor: "#D97706",
            cancelButtonColor: "#64748B",
            preConfirm: () => {
                const reason = (
                    document.getElementById("expDeleteReasonInput")?.value || ""
                ).trim();
                if (reason.length < 3) {
                    Swal.showValidationMessage(
                        "Alasan penghapusan wajib diisi minimal 3 karakter!",
                    );
                    return false;
                }
                return { reason };
            },
        });

        if (!modal.isConfirmed || !modal.value) return;

        Swal.fire({
            title: "Mengirim Pengajuan...",
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading(),
        });

        try {
            const res = await fetch(`${getApiBase()}/expenses/delete-requests`, {
                method: "POST",
                headers: getAuthHeaders(true),
                body: JSON.stringify({
                    expense_id: numericId,
                    reason: modal.value.reason,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                await fetchExpenseDeletePendingBadge();
                if (typeof window.fetchExpenses === "function") {
                    window.fetchExpenses();
                }
                const nextAction = await Swal.fire({
                    icon: "success",
                    title: data.auto_approved
                        ? "Berhasil Dihapus!"
                        : "Pengajuan Terkirim!",
                    text:
                        data.message ||
                        "Pengajuan penghapusan pengeluaran berhasil dikirim ke Inbox Persetujuan Admin / Super Admin.",
                    showCancelButton: !data.auto_approved,
                    confirmButtonText: data.auto_approved
                        ? "OK"
                        : "Lihat Inbox Persetujuan",
                    cancelButtonText: "Tetap di Daftar",
                    confirmButtonColor: "#2563EB",
                });
                if (!data.auto_approved && nextAction.isConfirmed) {
                    switchExpenseTab("approvals");
                }
            } else {
                Swal.fire(
                    "Gagal",
                    data.error ||
                        data.message ||
                        "Gagal mengajukan penghapusan pengeluaran.",
                    "error",
                );
            }
        } catch (err) {
            Swal.fire("Error", "Gagal terhubung ke server.", "error");
        }
    }

    async function reviewExpenseDeleteRequest(reqId, decision) {
        const numericId = Number(reqId);
        if (!Number.isInteger(numericId) || numericId <= 0) {
            Swal.fire("Gagal", "ID pengajuan tidak valid.", "error");
            return;
        }
        if (!isApproverRole()) {
            Swal.fire(
                "Akses Ditolak",
                "Hanya Admin atau Super Admin yang berhak menyetujui atau menolak pengajuan ini.",
                "error",
            );
            return;
        }

        const isApprove = decision === "approve";
        const modal = await Swal.fire({
            title: isApprove
                ? "Setujui & Hapus Pengeluaran?"
                : "Tolak Pengajuan Hapus?",
            html: `
                <div class="text-left space-y-3 text-xs">
                    <p class="text-slate-600">${
                        isApprove
                            ? "Data pengeluaran akan <b>dihapus permanen</b> dan <b>jurnal akuntansi terkait</b> akan otomatis dibersihkan."
                            : "Pengajuan akan ditolak. Data pengeluaran dan jurnal akuntansi <b>tetap utuh tanpa perubahan</b>."
                    }</p>
                    <div>
                        <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                            Catatan Keputusan ${isApprove ? "(Opsional)" : "(Disarankan)"}
                        </label>
                        <textarea id="exp-inbox-review-note" rows="2" placeholder="${
                            isApprove
                                ? "Catatan tambahan persetujuan..."
                                : "Alasan penolakan agar diketahui kasir..."
                        }" class="w-full bg-white border border-slate-200 rounded-xl p-2.5 text-xs font-semibold text-slate-700 outline-none focus:border-blue-400"></textarea>
                    </div>
                </div>
            `,
            icon: isApprove ? "question" : "warning",
            showCancelButton: true,
            confirmButtonText: isApprove
                ? "Ya, Setujui & Hapus"
                : "Ya, Tolak Pengajuan",
            cancelButtonText: "Batal",
            confirmButtonColor: isApprove ? "#059669" : "#E11D48",
            preConfirm: () => ({
                review_note: (
                    document.getElementById("exp-inbox-review-note")?.value || ""
                ).trim(),
            }),
        });

        if (!modal.isConfirmed) return;

        Swal.fire({
            title: isApprove ? "Memproses Persetujuan..." : "Menolak Pengajuan...",
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading(),
        });

        try {
            const res = await fetch(
                `${getApiBase()}/expenses/delete-requests/${numericId}/${decision}`,
                {
                    method: "POST",
                    headers: getAuthHeaders(true),
                    body: JSON.stringify({
                        review_note: modal.value?.review_note || "",
                    }),
                },
            );
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                Swal.fire(
                    isApprove ? "Disetujui!" : "Ditolak",
                    data.message ||
                        (isApprove
                            ? "Pengajuan berhasil disetujui dan pengeluaran telah dihapus."
                            : "Pengajuan telah ditolak."),
                    "success",
                );
                await fetchExpenseApprovalInbox();
                if (typeof window.fetchExpenses === "function") {
                    window.fetchExpenses();
                }
            } else {
                Swal.fire(
                    "Gagal",
                    data.error || data.message || "Gagal memproses keputusan.",
                    "error",
                );
            }
        } catch (err) {
            Swal.fire("Error", "Gagal terhubung ke server.", "error");
        }
    }

    async function cancelExpenseDeleteRequest(reqId) {
        const numericId = Number(reqId);
        if (!Number.isInteger(numericId) || numericId <= 0) {
            Swal.fire("Gagal", "ID pengajuan tidak valid.", "error");
            return;
        }
        const ok = await Swal.fire({
            title: "Batalkan Pengajuan?",
            text: "Pengajuan hapus pengeluaran ini akan ditarik dari Inbox Persetujuan Admin / Super Admin.",
            icon: "warning",
            showCancelButton: true,
            confirmButtonText: "Ya, Batalkan",
            cancelButtonText: "Kembali",
            confirmButtonColor: "#E11D48",
        });
        if (!ok.isConfirmed) return;

        try {
            const res = await fetch(
                `${getApiBase()}/expenses/delete-requests/${numericId}/cancel`,
                {
                    method: "POST",
                    headers: getAuthHeaders(),
                },
            );
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                Swal.fire(
                    "Dibatalkan",
                    data.message || "Pengajuan berhasil dibatalkan.",
                    "success",
                );
                await fetchExpenseApprovalInbox();
                if (typeof window.fetchExpenses === "function") {
                    window.fetchExpenses();
                }
            } else {
                Swal.fire(
                    "Gagal",
                    data.error || data.message || "Gagal membatalkan pengajuan.",
                    "error",
                );
            }
        } catch (err) {
            Swal.fire("Error", "Gagal terhubung ke server.", "error");
        }
    }

    // Export fungsi ke global scope agar bisa dipanggil dari HTML & expense.html
    window.switchExpenseTab = switchExpenseTab;
    window.setExpenseInboxStatusFilter = setExpenseInboxStatusFilter;
    window.fetchExpenseApprovalInbox = fetchExpenseApprovalInbox;
    window.renderExpenseApprovalInbox = renderExpenseApprovalInbox;
    window.fetchExpenseDeletePendingBadge = fetchExpenseDeletePendingBadge;
    window.requestDeleteExpense = requestDeleteExpense;
    window.reviewExpenseDeleteRequest = reviewExpenseDeleteRequest;
    window.cancelExpenseDeleteRequest = cancelExpenseDeleteRequest;
})();
