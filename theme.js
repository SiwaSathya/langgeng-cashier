/**
 * Langgeng SmartPOS - Global Theme Controller (Light Default / User-Toggled Dark Mode)
 * - Default: Light Mode ("light") jika belum pernah dipilih pengguna
 * - Persisten via localStorage ("SMARTPOS_THEME") & sinkron otomatis lintas tab
 * - Otomatis menyisipkan tombol toggle di Desktop Sidebar, Mobile Top Bar, dan Halaman Login
 * - Otomatis menyelaraskan grafik Chart.js (termasuk grafik yang dirender secara asinkron)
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

  let chartPluginRegistered = false;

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
  // Chart.js Dynamic Theme Synchronization (Plugin + Live Instance Refresh)
  // =========================================================================
  function styleChartInstance(chart, dark) {
    if (!chart || !chart.options) return;

    const gridColor = "rgba(148, 163, 184, 0.14)";
    const tickColor = "#94a3b8";
    const titleColor = "#cbd5e1";

    // Scales (x, y, y1, r, etc.)
    const scales = chart.options.scales;
    if (scales && typeof scales === "object") {
      Object.keys(scales).forEach((axisKey) => {
        const scale = scales[axisKey];
        if (!scale || typeof scale !== "object") return;

        if (!scale.__spThemeOrigSaved) {
          scale.__spThemeOrigSaved = true;
          scale.__spOrigGridColor = scale.grid ? scale.grid.color : undefined;
          scale.__spOrigTickColor = scale.ticks ? scale.ticks.color : undefined;
          scale.__spOrigTitleColor = scale.title ? scale.title.color : undefined;
          scale.__spOrigAngleColor = scale.angleLines
            ? scale.angleLines.color
            : undefined;
          scale.__spOrigPointLabelColor = scale.pointLabels
            ? scale.pointLabels.color
            : undefined;
        }

        if (dark) {
          if (scale.grid) scale.grid.color = gridColor;
          scale.ticks = scale.ticks || {};
          scale.ticks.color = tickColor;
          if (scale.title) scale.title.color = titleColor;
          if (scale.angleLines) scale.angleLines.color = gridColor;
          if (scale.pointLabels) scale.pointLabels.color = titleColor;
        } else {
          if (scale.grid) {
            if (scale.__spOrigGridColor !== undefined) {
              scale.grid.color = scale.__spOrigGridColor;
            } else {
              delete scale.grid.color;
            }
          }
          if (scale.ticks) {
            if (scale.__spOrigTickColor !== undefined) {
              scale.ticks.color = scale.__spOrigTickColor;
            } else {
              delete scale.ticks.color;
            }
          }
          if (scale.title) {
            if (scale.__spOrigTitleColor !== undefined) {
              scale.title.color = scale.__spOrigTitleColor;
            } else {
              delete scale.title.color;
            }
          }
          if (scale.angleLines && scale.__spOrigAngleColor !== undefined) {
            scale.angleLines.color = scale.__spOrigAngleColor;
          }
          if (
            scale.pointLabels &&
            scale.__spOrigPointLabelColor !== undefined
          ) {
            scale.pointLabels.color = scale.__spOrigPointLabelColor;
          }
        }
      });
    }

    // Legend & Tooltip plugins
    const plugins = chart.options.plugins;
    if (plugins && typeof plugins === "object") {
      if (plugins.legend) {
        plugins.legend.labels = plugins.legend.labels || {};
        if (!plugins.legend.__spThemeOrigSaved) {
          plugins.legend.__spThemeOrigSaved = true;
          plugins.legend.__spOrigLabelColor = plugins.legend.labels.color;
        }
        if (dark) {
          plugins.legend.labels.color = "#cbd5e1";
        } else if (plugins.legend.__spOrigLabelColor !== undefined) {
          plugins.legend.labels.color = plugins.legend.__spOrigLabelColor;
        } else {
          delete plugins.legend.labels.color;
        }
      }

      if (plugins.tooltip) {
        if (!plugins.tooltip.__spThemeOrigSaved) {
          plugins.tooltip.__spThemeOrigSaved = true;
          plugins.tooltip.__spOrigBg = plugins.tooltip.backgroundColor;
          plugins.tooltip.__spOrigTitle = plugins.tooltip.titleColor;
          plugins.tooltip.__spOrigBody = plugins.tooltip.bodyColor;
          plugins.tooltip.__spOrigBorder = plugins.tooltip.borderColor;
          plugins.tooltip.__spOrigBorderWidth = plugins.tooltip.borderWidth;
        }
        if (dark) {
          plugins.tooltip.backgroundColor = "#0f172a";
          plugins.tooltip.titleColor = "#f8fafc";
          plugins.tooltip.bodyColor = "#e2e8f0";
          plugins.tooltip.borderColor = "#334155";
          plugins.tooltip.borderWidth = 1;
        } else {
          if (plugins.tooltip.__spOrigBg !== undefined) {
            plugins.tooltip.backgroundColor = plugins.tooltip.__spOrigBg;
          } else {
            delete plugins.tooltip.backgroundColor;
          }
          if (plugins.tooltip.__spOrigTitle !== undefined) {
            plugins.tooltip.titleColor = plugins.tooltip.__spOrigTitle;
          } else {
            delete plugins.tooltip.titleColor;
          }
          if (plugins.tooltip.__spOrigBody !== undefined) {
            plugins.tooltip.bodyColor = plugins.tooltip.__spOrigBody;
          } else {
            delete plugins.tooltip.bodyColor;
          }
          if (plugins.tooltip.__spOrigBorder !== undefined) {
            plugins.tooltip.borderColor = plugins.tooltip.__spOrigBorder;
          } else {
            delete plugins.tooltip.borderColor;
          }
          if (plugins.tooltip.__spOrigBorderWidth !== undefined) {
            plugins.tooltip.borderWidth = plugins.tooltip.__spOrigBorderWidth;
          } else {
            delete plugins.tooltip.borderWidth;
          }
        }
      }
    }
  }

  function registerChartPluginIfNeeded() {
    if (chartPluginRegistered || typeof window.Chart === "undefined") return;
    if (typeof window.Chart.register !== "function") return;

    chartPluginRegistered = true;
    try {
      window.Chart.register({
        id: "smartposThemeSync",
        beforeUpdate(chart) {
          styleChartInstance(chart, isDark());
        },
      });
    } catch (_) {
      // Abaikan jika versi Chart.js tidak mendukung plugin register
    }
  }

  function applyChartTheme(dark) {
    if (typeof window.Chart === "undefined") return;
    registerChartPluginIfNeeded();

    try {
      const defaults = window.Chart.defaults;
      if (defaults) {
        defaults.color = dark ? "#94a3b8" : "#666666";
        defaults.borderColor = dark
          ? "rgba(148, 163, 184, 0.14)"
          : "rgba(0, 0, 0, 0.1)";
        if (defaults.scale && defaults.scale.grid) {
          defaults.scale.grid.color = dark
            ? "rgba(148, 163, 184, 0.14)"
            : "rgba(0, 0, 0, 0.1)";
        }
        if (defaults.plugins && defaults.plugins.legend && defaults.plugins.legend.labels) {
          defaults.plugins.legend.labels.color = dark ? "#cbd5e1" : "#666666";
        }
      }

      const rawInstances = window.Chart.instances;
      if (rawInstances) {
        const list = Array.isArray(rawInstances)
          ? rawInstances
          : Object.values(rawInstances);
        list.forEach((chart) => {
          if (chart && typeof chart.update === "function") {
            styleChartInstance(chart, dark);
            chart.update("none");
          }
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
    const iconClass = dark ? "fas fa-sun text-amber-400" : "fas fa-moon text-indigo-500";
    const label = dark ? "Mode Terang" : "Mode Gelap";
    return `<i class="${iconClass}" aria-hidden="true"></i><span>${label}</span>`;
  }

  function syncToggleButtons() {
    const dark = isDark();
    document.querySelectorAll("[data-smartpos-theme-toggle]").forEach((btn) => {
      const variant = btn.getAttribute("data-smartpos-theme-toggle") || "sidebar";
      btn.innerHTML = getToggleMarkup(variant, dark);
      btn.setAttribute("aria-pressed", dark ? "true" : "false");
      btn.setAttribute(
        "title",
        dark
          ? "Beralih ke Mode Terang (Alt + Shift + D)"
          : "Beralih ke Mode Gelap (Alt + Shift + D)",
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

      const logoutBtn = sidebar.querySelector('button[onclick*="confirmLogout"]');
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

  // Shortcut opsional: Alt + Shift + D untuk beralih tema cepat
  window.addEventListener("keydown", function (e) {
    if (
      e.altKey &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.key === "D" || e.key === "d" || e.code === "KeyD")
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
