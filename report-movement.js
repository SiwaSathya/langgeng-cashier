/**
 * Modul Analisa Perputaran Barang (Fast / Normal / Slow Moving & Dead Stock)
 * Terintegrasi dengan GET /api/analytics/product-movement pada halaman report.html
 */
(function () {
    const state = {
        periodOverride: "", // "" = ikuti filter-bulan atas, atau "last-30-days" / "last-90-days"
        movement: "ALL",
        categoryId: "0",
        search: "",
        sort: "",
        onlyInStock: false,
        page: 1,
        limit: 20,
        lastResponse: null,
        itemsById: new Map(),
        isLoading: false,
        requestSeq: 0,
        searchTimer: null,
        chartDist: null,
        chartValue: null,
    };

    const GUIDE_STORAGE_KEY = "langgeng_movement_guide_collapsed";

    function getBaseUrl() {
        return window.BASE_URL || "http://127.0.0.1:4000";
    }

    function esc(value) {
        if (typeof window.escapeHTML === "function") {
            return window.escapeHTML(value);
        }
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    function fmtRp(val) {
        return "Rp " + Math.round(Number(val || 0)).toLocaleString("id-ID");
    }

    function fmtRpShort(val) {
        const num = Number(val || 0);
        const abs = Math.abs(num);
        if (abs >= 1e9) return "Rp " + (num / 1e9).toFixed(1).replace(".", ",") + " M";
        if (abs >= 1e6) return "Rp " + (num / 1e6).toFixed(1).replace(".", ",") + " Jt";
        if (abs >= 1e3) return "Rp " + (num / 1e3).toFixed(0) + " Rb";
        return fmtRp(num);
    }

    function fmtNum(val, maxDecimals) {
        const n = Number(val || 0);
        return n.toLocaleString("id-ID", {
            maximumFractionDigits: typeof maxDecimals === "number" ? maxDecimals : 1,
        });
    }

    function fmtDate(iso) {
        if (!iso) return "-";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "-";
        return d.toLocaleDateString("id-ID", {
            day: "2-digit",
            month: "short",
            year: "numeric",
        });
    }

    function getEffectivePeriod() {
        if (state.periodOverride) return state.periodOverride;
        return document.getElementById("filter-bulan")?.value || "this-month";
    }

    function getEffectiveLocation() {
        return document.getElementById("filter-toko")?.value || "";
    }

    function buildQueryParams(overrides) {
        const params = new URLSearchParams();
        const period = overrides?.period ?? getEffectivePeriod();
        const location = overrides?.location ?? getEffectiveLocation();
        const movement = overrides?.movement ?? state.movement;
        const categoryId = overrides?.categoryId ?? state.categoryId;
        const search = overrides?.search ?? state.search;
        const sort = overrides?.sort ?? state.sort;
        const onlyInStock = overrides?.onlyInStock ?? state.onlyInStock;
        const page = overrides?.page ?? state.page;
        const limit = overrides?.limit ?? state.limit;

        params.set("period", period);
        if (location) params.set("location", location);
        if (movement && movement !== "ALL") params.set("movement", movement);
        if (categoryId && categoryId !== "0") params.set("category_id", categoryId);
        if (search) params.set("search", search.trim());
        if (sort) params.set("sort", sort);
        if (onlyInStock) params.set("only_in_stock", "true");
        params.set("page", String(page));
        params.set("limit", String(limit));
        return params;
    }

    function setLoadingUI(loading) {
        state.isLoading = loading;
        const tbody = document.getElementById("table-movement-items");
        const refreshIcon = document.getElementById("movement-refresh-icon");
        if (refreshIcon) {
            refreshIcon.classList.toggle("fa-spin", loading);
        }
        if (loading && tbody && !state.lastResponse) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="8" class="px-6 py-12 text-center text-slate-400">
                        <i class="fas fa-circle-notch fa-spin text-2xl text-blue-500 mb-2 block"></i>
                        <span class="text-xs font-semibold">Menganalisa kecepatan perputaran barang...</span>
                    </td>
                </tr>
            `;
        }
    }

    async function load(resetPage) {
        if (resetPage) state.page = 1;
        const seq = ++state.requestSeq;
        setLoadingUI(true);

        try {
            const params = buildQueryParams();
            const url = `${getBaseUrl()}/api/analytics/product-movement?${params.toString()}`;
            const res = await fetch(url);
            if (!res.ok) {
                throw new Error("Gagal mengambil data analisa perputaran barang");
            }
            const data = await res.json();
            if (seq !== state.requestSeq) return; // Abaikan respons usang

            state.lastResponse = data;
            state.itemsById = new Map();
            (data.items || []).forEach((item) => {
                state.itemsById.set(Number(item.product_id), item);
            });

            renderPeriodMeta(data);
            renderCriteriaPanel(data.criteria);
            renderSummaryCards(data.summary);
            renderRingkasanTeaser(data);
            renderFilterPills(data.summary);
            renderCategoryDropdown(data.categories || []);
            renderCharts(data.summary);
            renderTable(data.items || [], data.criteria);
            renderPagination(data.pagination);
        } catch (err) {
            console.error("[MovementAnalytics]", err);
            const tbody = document.getElementById("table-movement-items");
            if (tbody) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="8" class="px-6 py-10 text-center text-rose-500">
                            <i class="fas fa-triangle-exclamation text-2xl mb-2 block"></i>
                            <div class="text-xs font-bold">Gagal memuat analisa perputaran barang</div>
                            <button onclick="MovementAnalytics.load()" class="mt-2 px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold border border-rose-200 cursor-pointer">
                                Coba Lagi
                            </button>
                        </td>
                    </tr>
                `;
            }
        } finally {
            if (seq === state.requestSeq) {
                setLoadingUI(false);
            }
        }
    }

    function renderPeriodMeta(data) {
        const rangeEl = document.getElementById("movement-period-badge");
        const scopeEl = document.getElementById("movement-scope-badge");
        if (rangeEl) {
            const days = data.criteria?.period_days || 0;
            rangeEl.innerHTML = `<i class="fas fa-calendar-days text-blue-500 mr-1.5"></i>${esc(data.period_label)} (${esc(data.start_date)} s/d ${esc(data.end_date)} • ${days} hari)`;
        }
        if (scopeEl) {
            scopeEl.innerHTML = `<i class="fas fa-store text-indigo-500 mr-1.5"></i>${esc(data.stock_scope || data.location)}`;
        }
        updatePeriodButtons();
    }

    function updatePeriodButtons() {
        const map = {
            "": "btn-mv-period-sync",
            "last-30-days": "btn-mv-period-30d",
            "last-90-days": "btn-mv-period-90d",
        };
        Object.entries(map).forEach(([val, id]) => {
            const btn = document.getElementById(id);
            if (!btn) return;
            const active = state.periodOverride === val;
            btn.className = active
                ? "px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-blue-600 text-white shadow-2xs transition-all cursor-pointer whitespace-nowrap"
                : "px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-white text-slate-600 border border-slate-200 hover:bg-slate-50 transition-all cursor-pointer whitespace-nowrap";
        });
    }

    function renderCriteriaPanel(criteria) {
        const noteBox = document.getElementById("movement-period-note");
        if (noteBox) {
            if (criteria?.period_note) {
                noteBox.innerHTML = `<i class="fas fa-shield-halved text-blue-600 mr-2 shrink-0 mt-0.5"></i><span>${esc(criteria.period_note)}</span>`;
                noteBox.classList.remove("hidden");
            } else {
                noteBox.classList.add("hidden");
            }
        }

        const rulesGrid = document.getElementById("movement-rules-grid");
        if (!rulesGrid || !criteria?.rules) return;

        const themeMap = {
            FAST_MOVING: {
                card: "bg-emerald-50/70 border-emerald-200/90",
                badge: "bg-emerald-600 text-white",
                icon: "fa-rocket",
                accent: "text-emerald-800",
                pill: "bg-white text-emerald-700 border-emerald-200",
            },
            NORMAL_MOVING: {
                card: "bg-blue-50/70 border-blue-200/90",
                badge: "bg-blue-600 text-white",
                icon: "fa-scale-balanced",
                accent: "text-blue-800",
                pill: "bg-white text-blue-700 border-blue-200",
            },
            SLOW_MOVING: {
                card: "bg-amber-50/70 border-amber-200/90",
                badge: "bg-amber-500 text-white",
                icon: "fa-hourglass-half",
                accent: "text-amber-900",
                pill: "bg-white text-amber-800 border-amber-200",
            },
        };

        rulesGrid.innerHTML = criteria.rules
            .map((rule) => {
                const t = themeMap[rule.class] || themeMap.SLOW_MOVING;
                return `
                    <div class="rounded-2xl border ${t.card} p-4 flex flex-col justify-between gap-3">
                        <div class="space-y-2.5">
                            <div class="flex items-center justify-between gap-2">
                                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-extrabold ${t.badge} shadow-2xs">
                                    <i class="fas ${t.icon} text-[11px]"></i>
                                    ${esc(rule.label)}
                                </span>
                                <button
                                    type="button"
                                    onclick="MovementAnalytics.setMovementFilter('${esc(rule.class)}')"
                                    class="text-[10px] font-bold ${t.accent} hover:underline cursor-pointer"
                                >
                                    Lihat Barang <i class="fas fa-arrow-right ml-0.5 text-[9px]"></i>
                                </button>
                            </div>
                            <div class="px-2.5 py-2 rounded-xl border ${t.pill} text-[11px] font-bold leading-snug">
                                <span class="text-[9.5px] uppercase tracking-wider text-slate-400 block mb-0.5">Syarat Klasifikasi:</span>
                                ${esc(rule.short_rule)}
                            </div>
                            <p class="text-[11px] text-slate-600 leading-relaxed">
                                <strong class="${t.accent}">Arti Bisnis:</strong> ${esc(rule.business_meaning)}
                            </p>
                        </div>
                        <div class="pt-2.5 border-t border-slate-200/70 text-[11px] text-slate-700 leading-relaxed">
                            <strong class="${t.accent}"><i class="fas fa-lightbulb mr-1"></i>Tindakan:</strong> ${esc(rule.action_guide)}
                        </div>
                    </div>
                `;
            })
            .join("");
    }

    function renderSummaryCards(summary) {
        if (!summary) return;
        const setEl = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.innerText = text;
        };

        const fast = summary.fast_moving || {};
        const norm = summary.normal_moving || {};
        const slow = summary.slow_moving || {};

        setEl("mv-kpi-fast-count", `${fmtNum(fast.sku_count, 0)} SKU`);
        setEl(
            "mv-kpi-fast-sub",
            `${fmtNum(fast.share_pct, 1)}% produk • Omset ${fmtRpShort(fast.total_omset)} (${fmtNum(fast.omset_share_pct, 1)}%)`,
        );

        const urgentBadge = document.getElementById("mv-kpi-fast-urgent");
        if (urgentBadge) {
            if ((summary.fast_restock_urgent || 0) > 0) {
                urgentBadge.innerHTML = `<i class="fas fa-bell mr-1"></i>${summary.fast_restock_urgent} perlu restock cepat`;
                urgentBadge.classList.remove("hidden");
            } else {
                urgentBadge.classList.add("hidden");
            }
        }

        setEl("mv-kpi-normal-count", `${fmtNum(norm.sku_count, 0)} SKU`);
        setEl(
            "mv-kpi-normal-sub",
            `${fmtNum(norm.share_pct, 1)}% produk • Omset ${fmtRpShort(norm.total_omset)} (${fmtNum(norm.omset_share_pct, 1)}%)`,
        );

        setEl("mv-kpi-slow-count", `${fmtNum(slow.sku_count, 0)} SKU`);
        setEl(
            "mv-kpi-slow-sub",
            `${fmtNum(slow.share_pct, 1)}% produk • Modal stok ${fmtRpShort(slow.total_stock_value)}`,
        );

        setEl("mv-kpi-dead-count", `${fmtNum(summary.dead_stock_count, 0)} SKU`);
        setEl(
            "mv-kpi-dead-sub",
            `Modal tertahan: ${fmtRp(summary.dead_stock_value)}`,
        );

        // Highlight kartu KPI yang sedang aktif dipilih
        const cardMap = {
            FAST_MOVING: "mv-card-fast",
            NORMAL_MOVING: "mv-card-normal",
            SLOW_MOVING: "mv-card-slow",
            DEAD_STOCK: "mv-card-dead",
        };
        const ringMap = {
            FAST_MOVING: "ring-2 ring-emerald-500 border-emerald-300",
            NORMAL_MOVING: "ring-2 ring-blue-500 border-blue-300",
            SLOW_MOVING: "ring-2 ring-amber-500 border-amber-300",
            DEAD_STOCK: "ring-2 ring-rose-500 border-rose-300",
        };
        Object.entries(cardMap).forEach(([cls, id]) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.classList.remove(
                "ring-2",
                "ring-emerald-500",
                "border-emerald-300",
                "ring-blue-500",
                "border-blue-300",
                "ring-amber-500",
                "border-amber-300",
                "ring-rose-500",
                "border-rose-300",
            );
            if (state.movement === cls) {
                ringMap[cls].split(" ").forEach((c) => el.classList.add(c));
            }
        });
    }

    function renderRingkasanTeaser(data) {
        const s = data?.summary;
        if (!s) return;
        const setEl = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.innerText = text;
        };
        setEl("teaser-mv-fast", `${fmtNum(s.fast_moving?.sku_count, 0)} SKU`);
        setEl("teaser-mv-normal", `${fmtNum(s.normal_moving?.sku_count, 0)} SKU`);
        setEl("teaser-mv-slow", `${fmtNum(s.slow_moving?.sku_count, 0)} SKU`);
        setEl("teaser-mv-dead-val", fmtRpShort(s.dead_stock_value || 0));
    }

    function renderFilterPills(summary) {
        const container = document.getElementById("movement-filter-pills");
        if (!container || !summary) return;

        const pills = [
            {
                key: "ALL",
                label: "Semua Produk",
                count: summary.total_sku || 0,
                activeCls: "bg-slate-800 text-white border-slate-800",
                idleCls: "bg-white text-slate-600 border-slate-200 hover:bg-slate-50",
            },
            {
                key: "FAST_MOVING",
                label: "Fast Moving",
                icon: "fa-rocket",
                count: summary.fast_moving?.sku_count || 0,
                activeCls: "bg-emerald-600 text-white border-emerald-600",
                idleCls: "bg-emerald-50/70 text-emerald-700 border-emerald-200 hover:bg-emerald-100/70",
            },
            {
                key: "NORMAL_MOVING",
                label: "Normal Moving",
                icon: "fa-scale-balanced",
                count: summary.normal_moving?.sku_count || 0,
                activeCls: "bg-blue-600 text-white border-blue-600",
                idleCls: "bg-blue-50/70 text-blue-700 border-blue-200 hover:bg-blue-100/70",
            },
            {
                key: "SLOW_MOVING",
                label: "Slow Moving",
                icon: "fa-hourglass-half",
                count: summary.slow_moving?.sku_count || 0,
                activeCls: "bg-amber-500 text-white border-amber-500",
                idleCls: "bg-amber-50/70 text-amber-800 border-amber-200 hover:bg-amber-100/70",
            },
            {
                key: "DEAD_STOCK",
                label: "Dead Stock (0 Terjual)",
                icon: "fa-box-archive",
                count: summary.dead_stock_count || 0,
                activeCls: "bg-rose-600 text-white border-rose-600",
                idleCls: "bg-rose-50/70 text-rose-700 border-rose-200 hover:bg-rose-100/70",
            },
            {
                key: "URGENT_RESTOCK",
                label: "Restock Prioritas",
                icon: "fa-bell",
                count: summary.fast_restock_urgent || 0,
                activeCls: "bg-indigo-600 text-white border-indigo-600",
                idleCls: "bg-indigo-50/70 text-indigo-700 border-indigo-200 hover:bg-indigo-100/70",
            },
        ];

        container.innerHTML = pills
            .map((p) => {
                const isActive = state.movement === p.key;
                const cls = isActive ? p.activeCls : p.idleCls;
                return `
                    <button
                        type="button"
                        onclick="MovementAnalytics.setMovementFilter('${p.key}')"
                        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${cls}"
                    >
                        ${p.icon ? `<i class="fas ${p.icon} text-[10px]"></i>` : ""}
                        <span>${esc(p.label)}</span>
                        <span class="px-1.5 py-0.5 rounded-md text-[10px] font-extrabold ${isActive ? "bg-white/20 text-white" : "bg-white/80 text-slate-700"}">
                            ${fmtNum(p.count, 0)}
                        </span>
                    </button>
                `;
            })
            .join("");
    }

    function renderCategoryDropdown(categories) {
        const select = document.getElementById("movement-filter-category");
        if (!select) return;

        const currentVal = String(state.categoryId || "0");
        const opts = ['<option value="0">Semua Kategori</option>'];
        (categories || []).forEach((c) => {
            const selected = String(c.id) === currentVal ? " selected" : "";
            opts.push(
                `<option value="${c.id}"${selected}>${esc(c.name)} (${c.count})</option>`,
            );
        });
        select.innerHTML = opts.join("");
    }

    function renderCharts(summary) {
        if (!summary || typeof Chart === "undefined") return;

        const fastCount = summary.fast_moving?.sku_count || 0;
        const normalCount = summary.normal_moving?.sku_count || 0;
        const deadCount = summary.dead_stock_count || 0;
        const slowActiveCount = Math.max(0, (summary.slow_moving?.sku_count || 0) - deadCount);

        // 1. Doughnut: Distribusi Jumlah SKU
        const ctxDist = document.getElementById("chartMovementDist")?.getContext("2d");
        if (ctxDist) {
            if (state.chartDist) state.chartDist.destroy();
            const hasData = fastCount + normalCount + slowActiveCount + deadCount > 0;
            state.chartDist = new Chart(ctxDist, {
                type: "doughnut",
                data: {
                    labels: hasData
                        ? [
                              "Fast Moving",
                              "Normal Moving",
                              "Slow Moving (Ada Jual / Stok 0)",
                              "Dead Stock (0 Terjual & Ada Stok)",
                          ]
                        : ["Belum Ada Data"],
                    datasets: [
                        {
                            data: hasData
                                ? [fastCount, normalCount, slowActiveCount, deadCount]
                                : [1],
                            backgroundColor: hasData
                                ? ["#10B981", "#3B82F6", "#F59E0B", "#F43F5E"]
                                : ["#E2E8F0"],
                            borderWidth: 2,
                            borderColor: "#FFFFFF",
                        },
                    ],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: "62%",
                    plugins: {
                        legend: {
                            position: "bottom",
                            labels: {
                                boxWidth: 10,
                                padding: 12,
                                font: { size: 10.5, weight: "bold" },
                            },
                        },
                        tooltip: {
                            callbacks: {
                                label: function (ctx) {
                                    if (!hasData) return " Belum ada data produk";
                                    const total = fastCount + normalCount + slowActiveCount + deadCount;
                                    const val = Number(ctx.parsed || 0);
                                    const pct = total > 0 ? ((val / total) * 100).toFixed(1) : "0.0";
                                    return ` ${ctx.label}: ${val} SKU (${pct}%)`;
                                },
                            },
                        },
                    },
                },
            });
        }

        // 2. Bar: Perbandingan Omset vs Modal Tertahan
        const ctxVal = document.getElementById("chartMovementCapital")?.getContext("2d");
        if (ctxVal) {
            if (state.chartValue) state.chartValue.destroy();
            state.chartValue = new Chart(ctxVal, {
                type: "bar",
                data: {
                    labels: ["Fast Moving", "Normal Moving", "Slow Moving"],
                    datasets: [
                        {
                            label: "Omset Periode (Rp)",
                            data: [
                                summary.fast_moving?.total_omset || 0,
                                summary.normal_moving?.total_omset || 0,
                                summary.slow_moving?.total_omset || 0,
                            ],
                            backgroundColor: "#3B82F6",
                            borderRadius: 8,
                            barPercentage: 0.75,
                        },
                        {
                            label: "Nilai Modal Stok Tertahan (Rp)",
                            data: [
                                summary.fast_moving?.total_stock_value || 0,
                                summary.normal_moving?.total_stock_value || 0,
                                summary.slow_moving?.total_stock_value || 0,
                            ],
                            backgroundColor: "#F59E0B",
                            borderRadius: 8,
                            barPercentage: 0.75,
                        },
                    ],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: {
                            position: "top",
                            labels: {
                                boxWidth: 12,
                                font: { size: 11, weight: "bold" },
                            },
                        },
                        tooltip: {
                            callbacks: {
                                label: function (ctx) {
                                    return ` ${ctx.dataset.label}: ${fmtRp(ctx.parsed.y)}`;
                                },
                            },
                        },
                    },
                    scales: {
                        y: {
                            beginAtZero: true,
                            ticks: {
                                callback: function (val) {
                                    return fmtRpShort(val);
                                },
                            },
                        },
                    },
                },
            });
        }
    }

    function renderClassBadge(item) {
        if (item.movement_class === "FAST_MOVING") {
            return `
                <div class="flex flex-col items-start gap-1">
                    <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200 whitespace-nowrap">
                        <i class="fas fa-rocket text-[9px]"></i> Fast Moving
                    </span>
                    ${
                        item.needs_urgent_restock
                            ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold bg-rose-100 text-rose-700 border border-rose-200 whitespace-nowrap">
                                   <i class="fas fa-bell text-[8.5px]"></i> Restock Cepat
                               </span>`
                            : ""
                    }
                </div>
            `;
        }
        if (item.movement_class === "NORMAL_MOVING") {
            return `
                <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-extrabold bg-blue-100 text-blue-800 border border-blue-200 whitespace-nowrap">
                    <i class="fas fa-scale-balanced text-[9px]"></i> Normal Moving
                </span>
            `;
        }
        return `
            <div class="flex flex-col items-start gap-1">
                <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-extrabold bg-amber-100 text-amber-800 border border-amber-200 whitespace-nowrap">
                    <i class="fas fa-hourglass-half text-[9px]"></i> Slow Moving
                </span>
                ${
                    item.is_dead_stock
                        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold bg-rose-100 text-rose-700 border border-rose-200 whitespace-nowrap">
                               <i class="fas fa-box-archive text-[8.5px]"></i> Dead Stock
                           </span>`
                        : ""
                }
            </div>
        `;
    }

    function renderDOIChip(item) {
        if (item.days_of_inventory === null || item.days_of_inventory === undefined) {
            if (Number(item.current_stock || 0) > 0) {
                return `<span class="text-[10px] font-bold text-rose-600 bg-rose-50 border border-rose-100 px-2 py-0.5 rounded-md whitespace-nowrap">Belum terjual</span>`;
            }
            return `<span class="text-[10px] font-semibold text-slate-400">Stok kosong</span>`;
        }
        const doi = Number(item.days_of_inventory);
        if (doi <= 0) {
            return `<span class="text-[10px] font-extrabold text-rose-700 bg-rose-100 border border-rose-200 px-2 py-0.5 rounded-md whitespace-nowrap">Habis (0 hr)</span>`;
        }
        if (doi <= 14) {
            return `<span class="text-[10px] font-extrabold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md whitespace-nowrap">±${Math.ceil(doi)} hr habis</span>`;
        }
        if (doi <= 60) {
            return `<span class="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md whitespace-nowrap">±${Math.round(doi)} hari</span>`;
        }
        if (doi <= 120) {
            return `<span class="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md whitespace-nowrap">±${Math.round(doi)} hari</span>`;
        }
        return `<span class="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md whitespace-nowrap">&gt; ${Math.round(doi)} hari</span>`;
    }

    function renderTable(items) {
        const tbody = document.getElementById("table-movement-items");
        if (!tbody) return;

        if (!items || items.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="8" class="px-6 py-12 text-center text-slate-400">
                        <i class="fas fa-box-open text-3xl text-slate-300 mb-2 block"></i>
                        <div class="text-sm font-bold text-slate-600">Tidak ada produk yang cocok dengan filter ini</div>
                        <p class="text-xs text-slate-400 mt-1">Coba ubah kata kunci pencarian, kategori, atau pilih kelas perputaran lain.</p>
                    </td>
                </tr>
            `;
            return;
        }

        tbody.innerHTML = items
            .map((item) => {
                const sellThrough = Math.max(0, Math.min(100, Number(item.sell_through_pct || 0)));
                let barColor = "bg-amber-400";
                if (item.movement_class === "FAST_MOVING") barColor = "bg-emerald-500";
                else if (item.movement_class === "NORMAL_MOVING") barColor = "bg-blue-500";
                else if (item.is_dead_stock) barColor = "bg-rose-400";

                const lastSoldHtml = item.last_sold_at
                    ? `<div class="font-bold text-slate-700 whitespace-nowrap">${esc(fmtDate(item.last_sold_at))}</div>
                       <div class="text-[10px] text-slate-400 font-semibold">${item.days_since_last_sold === 0 ? "Hari ini" : `${item.days_since_last_sold} hari lalu`}</div>`
                    : `<span class="text-[11px] font-bold text-rose-500 whitespace-nowrap">Belum pernah</span>`;

                const capitalColor = item.is_dead_stock
                    ? "text-rose-600"
                    : item.movement_class === "SLOW_MOVING" && item.stock_value > 0
                      ? "text-amber-700"
                      : "text-slate-700";

                return `
                    <tr class="hover:bg-slate-50/90 transition-colors">
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 min-w-[200px] max-w-[260px]">
                            <div class="font-bold text-slate-800 text-xs leading-snug break-words">${esc(item.product_name)}</div>
                            <div class="flex flex-wrap items-center gap-1.5 mt-1">
                                <span class="text-[10px] font-mono font-bold text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">${esc(item.product_code)}</span>
                                <span class="text-[10px] font-semibold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">${esc(item.category_name)}</span>
                                ${item.brand_name ? `<span class="text-[10px] font-semibold text-slate-500">${esc(item.brand_name)}</span>` : ""}
                            </div>
                        </td>
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 align-middle">
                            ${renderClassBadge(item)}
                        </td>
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 text-right whitespace-nowrap">
                            <div class="font-extrabold text-slate-800">${fmtNum(item.qty_sold, 1)} <span class="text-[10px] font-semibold text-slate-400">${esc(item.unit || "Unit")}</span></div>
                            <div class="text-[10px] text-slate-500 font-semibold">${fmtNum(item.tx_count, 0)} nota • <span class="text-blue-600 font-bold">${fmtNum(item.monthly_velocity_qty, 1)}/30hr</span></div>
                        </td>
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 min-w-[115px]">
                            <div class="flex items-center justify-between text-[11px] font-bold text-slate-700 mb-1">
                                <span>${fmtNum(sellThrough, 1)}%</span>
                                <span class="text-[9.5px] text-slate-400 font-semibold">Laku</span>
                            </div>
                            <div class="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                <div class="${barColor} h-1.5 rounded-full transition-all" style="width: ${sellThrough}%"></div>
                            </div>
                        </td>
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 text-center whitespace-nowrap">
                            <div class="font-extrabold ${Number(item.current_stock || 0) <= 0 ? "text-rose-600" : "text-slate-800"} mb-1">
                                ${fmtNum(item.current_stock, 1)} <span class="text-[10px] font-semibold text-slate-400">${esc(item.unit || "Unit")}</span>
                            </div>
                            ${renderDOIChip(item)}
                        </td>
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 text-right whitespace-nowrap">
                            <div class="font-extrabold font-mono text-xs ${capitalColor}">${fmtRp(item.stock_value)}</div>
                            <div class="text-[10px] text-slate-400 font-medium">Omset: ${fmtRpShort(item.omset)}</div>
                        </td>
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 text-center text-xs">
                            ${lastSoldHtml}
                        </td>
                        <td class="px-3.5 py-3 sm:px-4 sm:py-3.5 min-w-[230px]">
                            <p class="text-[11px] text-slate-700 font-medium leading-snug mb-1.5">${esc(item.recommendation)}</p>
                            <button
                                type="button"
                                onclick="MovementAnalytics.showProductDetail(${Number(item.product_id)})"
                                class="inline-flex items-center gap-1 text-[10.5px] font-bold text-blue-600 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 px-2 py-1 rounded-lg border border-blue-100 transition-colors cursor-pointer"
                            >
                                <i class="fas fa-circle-info text-[10px]"></i> Mengapa ${esc(item.movement_label)}?
                            </button>
                        </td>
                    </tr>
                `;
            })
            .join("");
    }

    function renderPagination(pag) {
        const infoEl = document.getElementById("movement-pagination-info");
        const ctrlEl = document.getElementById("movement-pagination-controls");
        if (!pag) return;

        const start = pag.total_items === 0 ? 0 : (pag.page - 1) * pag.limit + 1;
        const end = Math.min(pag.page * pag.limit, pag.total_items);

        if (infoEl) {
            infoEl.innerText = `Menampilkan ${start}–${end} dari ${fmtNum(pag.total_items, 0)} produk`;
        }
        if (ctrlEl) {
            const prevDisabled = pag.page <= 1;
            const nextDisabled = pag.page >= pag.total_pages;
            ctrlEl.innerHTML = `
                <button
                    type="button"
                    ${prevDisabled ? "disabled" : ""}
                    onclick="MovementAnalytics.goToPage(${pag.page - 1})"
                    class="px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${prevDisabled ? "bg-slate-50 text-slate-300 border-slate-200 cursor-not-allowed" : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50 cursor-pointer"}"
                >
                    <i class="fas fa-chevron-left text-[10px] mr-1"></i>Prev
                </button>
                <span class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-extrabold">
                    Hal ${pag.page} / ${pag.total_pages}
                </span>
                <button
                    type="button"
                    ${nextDisabled ? "disabled" : ""}
                    onclick="MovementAnalytics.goToPage(${pag.page + 1})"
                    class="px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${nextDisabled ? "bg-slate-50 text-slate-300 border-slate-200 cursor-not-allowed" : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50 cursor-pointer"}"
                >
                    Next<i class="fas fa-chevron-right text-[10px] ml-1"></i>
                </button>
            `;
        }
    }

    function showProductDetail(productId) {
        const item = state.itemsById.get(Number(productId));
        if (!item || typeof Swal === "undefined") return;

        const c = state.lastResponse?.criteria || {};
        const headerColor =
            item.movement_class === "FAST_MOVING"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : item.movement_class === "NORMAL_MOVING"
                  ? "bg-blue-50 border-blue-200 text-blue-800"
                  : "bg-amber-50 border-amber-200 text-amber-900";

        const doiLabel =
            item.days_of_inventory !== null && item.days_of_inventory !== undefined
                ? `± ${fmtNum(item.days_of_inventory, 1)} hari`
                : "Tidak terhitung (0 terjual)";

        const html = `
            <div class="text-left space-y-3 text-xs">
                <div class="p-3 rounded-xl border ${headerColor}">
                    <div class="flex items-center justify-between gap-2 mb-1">
                        <span class="font-extrabold text-sm">${esc(item.movement_label)}${item.is_dead_stock ? " • DEAD STOCK" : ""}</span>
                        <span class="font-mono text-[10px] px-2 py-0.5 rounded bg-white/80 font-bold">${esc(item.product_code)}</span>
                    </div>
                    <p class="leading-relaxed font-medium">${esc(item.classification_reason)}</p>
                </div>

                <div class="grid grid-cols-2 gap-2.5">
                    <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                        <div class="text-[10px] font-bold text-slate-400 uppercase">Kecepatan / 30 Hari</div>
                        <div class="text-sm font-extrabold text-slate-800 mt-0.5">${fmtNum(item.monthly_velocity_qty, 1)} ${esc(item.unit || "Unit")}</div>
                        <div class="text-[10px] text-slate-500">Terjual periode: ${fmtNum(item.qty_sold, 1)} (${fmtNum(item.tx_count, 0)} nota)</div>
                    </div>
                    <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                        <div class="text-[10px] font-bold text-slate-400 uppercase">Rasio Laku (Sell-Through)</div>
                        <div class="text-sm font-extrabold text-blue-600 mt-0.5">${fmtNum(item.sell_through_pct, 1)}%</div>
                        <div class="text-[10px] text-slate-500">Frekuensi: ${fmtNum(item.monthly_velocity_tx, 1)} nota/30 hr</div>
                    </div>
                    <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                        <div class="text-[10px] font-bold text-slate-400 uppercase">Stok & Estimasi Habis</div>
                        <div class="text-sm font-extrabold text-slate-800 mt-0.5">${fmtNum(item.current_stock, 1)} ${esc(item.unit || "Unit")}</div>
                        <div class="text-[10px] text-slate-500">DOI: ${esc(doiLabel)}</div>
                    </div>
                    <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                        <div class="text-[10px] font-bold text-slate-400 uppercase">Modal Stok Tertahan</div>
                        <div class="text-sm font-extrabold text-amber-700 mt-0.5 font-mono">${fmtRp(item.stock_value)}</div>
                        <div class="text-[10px] text-slate-500">Omset periode: ${fmtRp(item.omset)}</div>
                    </div>
                </div>

                <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                    <div class="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider">Patokan Ambang Batas Sistem (Basis ${c.effective_days || 30} Hari Efektif):</div>
                    <div class="text-[11px] text-slate-600">• <strong>Fast Moving:</strong> ≥ ${c.fast_min_monthly_qty || 10} unit/30hr ATAU (≥ ${c.fast_min_monthly_tx || 5} nota/30hr &amp; Sell-Through ≥ ${c.fast_min_sell_through_pct || 50}%)</div>
                    <div class="text-[11px] text-slate-600">• <strong>Normal Moving:</strong> ≥ ${c.normal_min_monthly_qty || 3} unit/30hr ATAU (≥ ${c.normal_min_monthly_tx || 2} nota/30hr &amp; Sell-Through ≥ ${c.normal_min_sell_through_pct || 20}%)</div>
                    <div class="text-[11px] text-slate-600">• <strong>Slow Moving:</strong> Di bawah ambang Normal (Dead Stock bila 0 terjual &amp; stok &gt; 0)</div>
                </div>

                <div class="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900">
                    <div class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-600 mb-0.5">
                        <i class="fas fa-lightbulb mr-1"></i>Rekomendasi Tindakan
                    </div>
                    <div class="font-bold leading-snug">${esc(item.recommendation)}</div>
                </div>
            </div>
        `;

        Swal.fire({
            title: esc(item.product_name),
            html: html,
            width: 560,
            confirmButtonText: "Mengerti",
            confirmButtonColor: "#2563EB",
        });
    }

    async function exportCSV() {
        try {
            const params = buildQueryParams({ page: 1, limit: 200 });
            const res = await fetch(`${getBaseUrl()}/api/analytics/product-movement?${params.toString()}`);
            if (!res.ok) throw new Error("Gagal mengambil data ekspor");
            const firstPage = await res.json();
            let allRows = [...(firstPage.items || [])];
            const totalPages = firstPage.pagination?.total_pages || 1;

            for (let p = 2; p <= totalPages; p++) {
                const nextParams = buildQueryParams({ page: p, limit: 200 });
                const r = await fetch(`${getBaseUrl()}/api/analytics/product-movement?${nextParams.toString()}`);
                if (!r.ok) break;
                const d = await r.json();
                allRows = allRows.concat(d.items || []);
            }

            const csvEsc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
            const headers = [
                "Kode Produk",
                "Nama Produk",
                "Kategori",
                "Brand",
                "Klasifikasi",
                "Dead Stock",
                "Qty Terjual",
                "Frekuensi Nota",
                "Kecepatan / 30 Hari",
                "Rasio Laku (%)",
                "Stok Saat Ini",
                "Estimasi Habis (Hari)",
                "Omset Periode (Rp)",
                "Modal Stok Tertahan (Rp)",
                "Terakhir Terjual",
                "Alasan Klasifikasi",
                "Rekomendasi",
            ];
            const lines = [headers.map(csvEsc).join(",")];
            allRows.forEach((it) => {
                lines.push(
                    [
                        it.product_code,
                        it.product_name,
                        it.category_name,
                        it.brand_name,
                        it.movement_label,
                        it.is_dead_stock ? "YA" : "TIDAK",
                        it.qty_sold,
                        it.tx_count,
                        it.monthly_velocity_qty,
                        it.sell_through_pct,
                        it.current_stock,
                        it.days_of_inventory ?? "",
                        it.omset,
                        it.stock_value,
                        it.last_sold_at ? fmtDate(it.last_sold_at) : "Belum pernah",
                        it.classification_reason,
                        it.recommendation,
                    ]
                        .map(csvEsc)
                        .join(","),
                );
            });

            const blob = new Blob(["\uFEFF" + lines.join("\n")], {
                type: "text/csv;charset=utf-8;",
            });
            const link = document.createElement("a");
            const locSlug = (getEffectiveLocation() || "semua-toko")
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-");
            link.href = URL.createObjectURL(blob);
            link.download = `perputaran-barang-${getEffectivePeriod()}-${locSlug}.csv`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(link.href);
        } catch (err) {
            console.error(err);
            if (typeof Swal !== "undefined") {
                Swal.fire("Gagal Ekspor", "Tidak dapat mengunduh file CSV saat ini.", "error");
            }
        }
    }

    function applyGuideVisibility() {
        const body = document.getElementById("movement-criteria-body");
        const icon = document.getElementById("movement-criteria-chevron");
        const label = document.getElementById("movement-criteria-toggle-label");
        if (!body) return;

        const collapsed = localStorage.getItem(GUIDE_STORAGE_KEY) === "1";
        body.classList.toggle("hidden", collapsed);
        if (icon) {
            icon.classList.toggle("rotate-180", !collapsed);
        }
        if (label) {
            label.innerText = collapsed ? "Tampilkan Penjelasan" : "Sembunyikan";
        }
    }

    function toggleCriteriaGuide() {
        const collapsed = localStorage.getItem(GUIDE_STORAGE_KEY) === "1";
        localStorage.setItem(GUIDE_STORAGE_KEY, collapsed ? "0" : "1");
        applyGuideVisibility();
    }

    function setPeriodOverride(val) {
        state.periodOverride = val || "";
        updatePeriodButtons();
        load(true);
    }

    function setMovementFilter(cls) {
        // Klik ulang kartu yang sama akan kembali ke ALL
        if (cls !== "ALL" && state.movement === cls) {
            state.movement = "ALL";
        } else {
            state.movement = cls || "ALL";
        }
        load(true);
    }

    function onSearchInput(val) {
        state.search = val || "";
        if (state.searchTimer) clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(() => {
            load(true);
        }, 250);
    }

    function onCategoryChange(val) {
        state.categoryId = val || "0";
        load(true);
    }

    function onSortChange(val) {
        state.sort = val || "";
        load(true);
    }

    function onOnlyInStockChange(checked) {
        state.onlyInStock = Boolean(checked);
        load(true);
    }

    function resetFilters() {
        state.movement = "ALL";
        state.categoryId = "0";
        state.search = "";
        state.sort = "";
        state.onlyInStock = false;
        state.page = 1;

        const searchInput = document.getElementById("movement-search-input");
        const catSelect = document.getElementById("movement-filter-category");
        const sortSelect = document.getElementById("movement-sort-select");
        const inStockCb = document.getElementById("movement-only-in-stock");
        if (searchInput) searchInput.value = "";
        if (catSelect) catSelect.value = "0";
        if (sortSelect) sortSelect.value = "";
        if (inStockCb) inStockCb.checked = false;

        load(true);
    }

    function goToPage(page) {
        if (!page || page < 1) return;
        state.page = page;
        load(false);
        const tableCard = document.getElementById("movement-table-card");
        if (tableCard) {
            tableCard.scrollIntoView({ behavior: "smooth", block: "start" });
        }
    }

    function resizeCharts() {
        if (state.chartDist) state.chartDist.resize();
        if (state.chartValue) state.chartValue.resize();
    }

    function destroyCharts() {
        if (state.chartDist) {
            try { state.chartDist.destroy(); } catch (_) {}
            state.chartDist = null;
        }
        if (state.chartValue) {
            try { state.chartValue.destroy(); } catch (_) {}
            state.chartValue = null;
        }
    }

    window.addEventListener("spa:before-navigate", destroyCharts);
    window.addEventListener("DOMContentLoaded", applyGuideVisibility);

    window.MovementAnalytics = {
        load,
        setPeriodOverride,
        setMovementFilter,
        onSearchInput,
        onCategoryChange,
        onSortChange,
        onOnlyInStockChange,
        resetFilters,
        goToPage,
        toggleCriteriaGuide,
        applyGuideVisibility,
        showProductDetail,
        exportCSV,
        resizeCharts,
        destroyCharts,
    };
})();
