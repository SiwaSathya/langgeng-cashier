/**
 * Langgeng SmartPOS - Global Theme Controller (Light Default / User-Toggled Dark Mode)
 * - Default: Light Mode ("light") jika belum pernah dipilih pengguna
 * - Persisten via localStorage ("SMARTPOS_THEME") & sinkron otomatis lintas tab
 * - Otomatis menyisipkan tombol toggle di Desktop Sidebar, Mobile Top Bar, dan Halaman Login
 * - Otomatis menyelaraskan grafik Chart.js v4 secara aman lewat Chart.defaults
 * - TIDAK PERNAH menyentuh tampilan cetak / nota struk
 */

(function () {
  if (window.__SMARTPOS_THEME_INITIALIZED__) return;
  window.__SMARTPOS_THEME_INITIALIZED__ = true;

  const STORAGE_KEY = "SMARTPOS_THEME";
  const THEME_LIGHT = "light";
  const THEME_DARK = "dark";
  const LIGHT_META_COLOR = "#2563EB";
  const DARK_META_COLOR = "#0b1120";

  function readStoredTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved === THEME_DARK ? THEME_DARK : THEME_LIGHT;
    } catch (_) {
      return THEME_LIGHT;
    }
  }

  function isDark() {
    return document.documentElement.classList.contains("dark");
  }

  function getTheme() {
    return isDark() ? THEME_DARK : THEME_LIGHT;
  }

  function updateMetaThemeColor(dark) {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", dark ? DARK_META_COLOR : LIGHT_META_COLOR);
    }
  }

  // =========================================================================
  // Chart.js v4 Safe Theme Synchronization
  // Di Chart.js v4, chart.options adalah Resolver Proxy yang mewarisi langsung
  // dari Chart.defaults.color & Chart.defaults.borderColor. Memodifikasi hanya
  // Chart.defaults lalu memanggil chart.update("none") aman 100% tanpa crash Proxy.
  // =========================================================================
  function applyChartTheme(dark) {
    if (typeof window.Chart === "undefined") return;

    try {
      const defaults = window.Chart.defaults;
      if (defaults) {
        defaults.color = dark ? "#cbd5e1" : "#666666";
        defaults.borderColor = dark
          ? "rgba(148, 163, 184, 0.16)"
          : "rgba(0, 0, 0, 0.1)";

        if (defaults.plugins && defaults.plugins.tooltip) {
          defaults.plugins.tooltip.backgroundColor = dark
            ? "rgba(15, 23, 42, 0.95)"
            : "rgba(0, 0, 0, 0.8)";
          defaults.plugins.tooltip.titleColor = "#ffffff";
          defaults.plugins.tooltip.bodyColor = dark ? "#e2e8f0" : "#ffffff";
          defaults.plugins.tooltip.borderColor = dark
            ? "#334155"
            : "rgba(0, 0, 0, 0)";
          defaults.plugins.tooltip.borderWidth = dark ? 1 : 0;
        }
      }

      const rawInstances = window.Chart.instances;
      if (rawInstances) {
        const list = Array.isArray(rawInstances)
          ? rawInstances
          : Object.values(rawInstances);
        const tickColor = dark ? "#cbd5e1" : "#666666";
        const gridColor = dark
          ? "rgba(148, 163, 184, 0.16)"
          : "rgba(0, 0, 0, 0.1)";

        list.forEach((chart) => {
          if (!chart || typeof chart.update !== "function") return;
          const plainScales =
            chart.config &&
            chart.config._config &&
            chart.config._config.options &&
            chart.config._config.options.scales;
          if (plainScales && typeof plainScales === "object") {
            Object.keys(plainScales).forEach((axisKey) => {
              const sc = plainScales[axisKey];
              if (!sc || typeof sc !== "object") return;
              if (sc.ticks && typeof sc.ticks === "object") {
                sc.ticks.color = tickColor;
              }
              if (sc.grid && typeof sc.grid === "object") {
                sc.grid.color = gridColor;
              }
              if (sc.border && typeof sc.border === "object") {
                sc.border.color = gridColor;
              }
              if (sc.title && typeof sc.title === "object") {
                sc.title.color = tickColor;
              }
            });
          }
          chart.update("none");
        });
      }
    } catch (err) {
      console.warn("[SmartPOS Theme] Gagal menyelaraskan tema Chart.js:", err);
    }
  }

  // =========================================================================
  // UI Button Builders & Synchronization
  // =========================================================================
  function getToggleMarkup(variant, dark) {
    if (variant === "sidebar") {
      const iconClass = dark ? "fas fa-sun" : "fas fa-moon";
      const label = dark ? "Mode Terang" : "Mode Gelap";
      return `
        <span class="smartpos-theme-toggle-left">
          <span class="smartpos-theme-toggle-icon" aria-hidden="true">
            <i class="${iconClass}"></i>
          </span>
          <span>${label}</span>
        </span>
        <span class="smartpos-theme-switch-track" aria-hidden="true">
          <span class="smartpos-theme-switch-thumb"></span>
        </span>
      `;
    }

    if (variant === "mobile") {
      const iconClass = dark ? "fas fa-sun" : "fas fa-moon";
      return `<i class="${iconClass}" aria-hidden="true"></i>`;
    }

    // login floating pill
    const iconClass = dark
      ? "fas fa-sun text-amber-400"
      : "fas fa-moon text-indigo-500";
    const label = dark ? "Mode Terang" : "Mode Gelap";
    return `<i class="${iconClass}" aria-hidden="true"></i><span>${label}</span>`;
  }

  function syncToggleButtons() {
    const dark = isDark();
    document.querySelectorAll("[data-smartpos-theme-toggle]").forEach((btn) => {
      const variant =
        btn.getAttribute("data-smartpos-theme-toggle") || "sidebar";
      btn.innerHTML = getToggleMarkup(variant, dark);
      btn.setAttribute("aria-pressed", dark ? "true" : "false");
      btn.setAttribute(
        "title",
        dark
          ? "Beralih ke Mode Terang (Alt + Shift + T)"
          : "Beralih ke Mode Gelap (Alt + Shift + T)",
      );
      btn.setAttribute(
        "aria-label",
        dark ? "Beralih ke Mode Terang" : "Beralih ke Mode Gelap",
      );
    });
  }

  function injectToggleControls() {
    const sidebar = document.getElementById("app-sidebar");
    const pathParts = window.location.pathname.split("/");
    const currentPage = (
      pathParts[pathParts.length - 1] || "index.html"
    ).toLowerCase();
    const isLoginPage =
      !sidebar &&
      (currentPage === "index.html" ||
        currentPage === "" ||
        currentPage === "login.html");

    // 1. Desktop Sidebar Toggle (tepat di atas tombol Keluar)
    if (sidebar && !document.getElementById("smartpos-sidebar-theme-btn")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "smartpos-sidebar-theme-btn";
      btn.className = "smartpos-theme-toggle-sidebar";
      btn.setAttribute("data-smartpos-theme-toggle", "sidebar");
      btn.addEventListener("click", () => toggleTheme());

      const logoutBtn = sidebar.querySelector(
        'button[onclick*="confirmLogout"]',
      );
      if (logoutBtn && logoutBtn.parentElement) {
        logoutBtn.parentElement.insertBefore(btn, logoutBtn);
      } else {
        sidebar.appendChild(btn);
      }
    }

    // 2. Mobile Top Bar Toggle (sebelah kanan nama user)
    if (!isLoginPage && !document.getElementById("smartpos-mobile-theme-btn")) {
      const mobileHeader = document.querySelector(".lg\\:hidden.sticky.top-0");
      if (mobileHeader) {
        const userBadge = mobileHeader.querySelector(".user-name-display");
        const targetContainer =
          (userBadge && userBadge.parentElement) ||
          mobileHeader.lastElementChild ||
          mobileHeader;

        const mobileBtn = document.createElement("button");
        mobileBtn.type = "button";
        mobileBtn.id = "smartpos-mobile-theme-btn";
        mobileBtn.className = "smartpos-theme-toggle-mobile";
        mobileBtn.setAttribute("data-smartpos-theme-toggle", "mobile");
        mobileBtn.addEventListener("click", () => toggleTheme());

        targetContainer.appendChild(mobileBtn);
      }
    }

    // 3. Login Page Floating Pill Toggle
    if (isLoginPage && !document.getElementById("smartpos-login-theme-btn")) {
      const loginBtn = document.createElement("button");
      loginBtn.type = "button";
      loginBtn.id = "smartpos-login-theme-btn";
      loginBtn.className = "smartpos-theme-toggle-login";
      loginBtn.setAttribute("data-smartpos-theme-toggle", "login");
      loginBtn.addEventListener("click", () => toggleTheme());
      document.body.appendChild(loginBtn);
    }

    syncToggleButtons();
  }

  // =========================================================================
  // Core Theme State Setter
  // =========================================================================
  function setTheme(theme, options) {
    const opts = options || {};
    const dark = theme === THEME_DARK;
    const normalized = dark ? THEME_DARK : THEME_LIGHT;

    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    updateMetaThemeColor(dark);

    if (opts.persist !== false) {
      try {
        localStorage.setItem(STORAGE_KEY, normalized);
      } catch (_) {}
    }

    syncToggleButtons();
    applyChartTheme(dark);

    window.dispatchEvent(
      new CustomEvent("smartpos:themechange", {
        detail: { theme: normalized, isDark: dark },
      }),
    );

    return normalized;
  }

  function toggleTheme() {
    return setTheme(isDark() ? THEME_LIGHT : THEME_DARK, { persist: true });
  }

  // Sinkronisasi lintas tab browser
  window.addEventListener("storage", function (e) {
    if (e.key === STORAGE_KEY) {
      const nextTheme = e.newValue === THEME_DARK ? THEME_DARK : THEME_LIGHT;
      setTheme(nextTheme, { persist: false });
    }
  });

  // Shortcut opsional: Alt + Shift + T untuk beralih tema cepat
  window.addEventListener("keydown", function (e) {
    if (
      e.altKey &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.key === "T" || e.key === "t" || e.code === "KeyT")
    ) {
      e.preventDefault();
      toggleTheme();
    }
  });

  function init() {
    const initial = readStoredTheme();
    setTheme(initial, { persist: false });
    injectToggleControls();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // Pastikan Chart.js yang dimuat dengan script defer/akhir halaman tetap tersinkron
  window.addEventListener("load", function () {
    applyChartTheme(isDark());
    injectToggleControls();
  });

  window.SmartPOSTheme = {
    STORAGE_KEY,
    getTheme,
    isDark,
    setTheme,
    toggleTheme,
    applyChartTheme: () => applyChartTheme(isDark()),
    syncUI: syncToggleButtons,
  };
})();
