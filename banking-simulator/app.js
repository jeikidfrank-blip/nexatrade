/* KCB-inspired standalone banking simulator.
   DEMO ONLY: no connection to KCB, M-PESA, banks, payment rails or real accounts.
   All data is stored locally in this browser. Demo PIN: 1234.
*/
(() => {
  "use strict";

  const STORAGE_KEY = "kcb_demo_simulator_v1";
  const AUTH_SESSION_KEY = "kcb_demo_simulator_unlocked";
  const DEMO_PIN = "1234";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const money = value => new Intl.NumberFormat("en-KE", {
    style: "currency", currency: "KES", minimumFractionDigits: 2
  }).format(Number(value) || 0);
  const today = () => new Date().toISOString();
  const shortDate = value => new Intl.DateTimeFormat("en-KE", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  }).format(new Date(value));

  const seed = () => ({
    mobile: "0712345678",
    customerName: "ABEL",
    balance: 125450,
    savings: 25000,
    cardFrozen: false,
    balanceHidden: false,
    transactions: [
      { id: "TXN10004", type: "Airtime purchase", detail: "Airtime â€¢ 0712345678", amount: -100, date: new Date(Date.now() - 3600000).toISOString(), status: "Successful" },
      { id: "TXN10003", type: "Money received", detail: "From Demo Sender â€¢â€¢â€¢â€¢ 2041", amount: 2500, date: new Date(Date.now() - 86400000).toISOString(), status: "Successful" },
      { id: "TXN10002", type: "Bill payment", detail: "Demo electricity payment", amount: -1500, date: new Date(Date.now() - 172800000).toISOString(), status: "Successful" },
      { id: "TXN10001", type: "Cash deposit", detail: "Demo cash deposit", amount: 5000, date: new Date(Date.now() - 259200000).toISOString(), status: "Successful" }
    ],
    notifications: [
      { title: "Welcome to the simulator", body: "This is a demo banking experience. No real money is moved.", date: today(), read: false }
    ]
  });

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved && typeof saved.balance === "number" && Array.isArray(saved.transactions)) {
        const restored = { ...seed(), ...saved, customerName: "ABEL" };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(restored));
        return restored;
      }
    } catch (error) {
      console.warn("Could not load saved demo data:", error);
    }
    return seed();
  }

  let state = loadState();
  let pin = "";
  let currentPage = "home";
  let previousPage = "home";
  let toastTimer;
  let transactionSearch = "";
  let transactionFilter = "all";
  let transactionFilterOpen = false;
  let pendingMobileTransfer = null;

  // Shared demo ledger: read-only from the Banking Simulator.
  let sharedBalance = null;
  let sharedTransactions = [];
  let sharedLedgerLoaded = false;
  let sharedLedgerError = null;
  let sharedLedgerWriteInProgress = false;
  let bankingSupabaseClient = null;

  const bankingSupabaseConfig = window.NEXATRADE_SUPABASE_CONFIG || {};

  try {
    if (
      window.supabase?.createClient &&
      bankingSupabaseConfig.url &&
      bankingSupabaseConfig.publishableKey
    ) {
      bankingSupabaseClient = window.supabase.createClient(
        bankingSupabaseConfig.url,
        bankingSupabaseConfig.publishableKey
      );
    }
  } catch (error) {
    console.warn("Shared demo ledger setup failed:", error);
    sharedLedgerError = "Supabase setup failed.";
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch (error) { console.warn("Local storage unavailable:", error); }
  }

  function notify(title, body) {
    state.notifications.unshift({ title, body, date: today(), read: false });
    state.notifications = state.notifications.slice(0, 40);
    save();
  }

  function toast(message) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
  }

  function setScreen(id) {
    ["welcome", "pin", "bank", "page"].forEach(name => {
      const el = document.getElementById(name);
      if (el) el.classList.toggle("hidden", name !== id);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function refreshSharedLedger() {
    if (!bankingSupabaseClient) {
      sharedLedgerError = "Supabase is not configured.";
      sharedLedgerLoaded = false;
      renderBalance();
      renderTransactions("#recentTransactions", 5);
      return;
    }

    try {
      const { data, error } = await bankingSupabaseClient.rpc(
        "banking_simulator_get_demo_ledger"
      );

      if (error) throw error;

      const ledger = Array.isArray(data) ? data[0] : data;

      if (
        !ledger ||
        !Number.isFinite(Number(ledger.balance)) ||
        !Array.isArray(ledger.transactions)
      ) {
        throw new Error("The shared ledger returned an unexpected response.");
      }

      sharedBalance = Number(ledger.balance);

      sharedTransactions = ledger.transactions.map(tx => ({
        id: String(tx.id || ""),
        type: tx.transaction_type === "bank_transfer_received"
          ? "NexaTrade bank transfer"
          : tx.transaction_type === "opening_balance"
            ? "Opening demo balance"
            : String(tx.transaction_type || "Demo transaction"),
        detail: String(tx.details || tx.reference || "Demo transaction"),
        amount: Number(tx.amount) || 0,
        date: tx.created_at || today(),
        status: tx.transaction_type === "Send to Mobile" ? "In Processing" : String(tx.status || tx.transaction_status || tx.payment_status || "Successful")
      }));

      sharedLedgerLoaded = true;
      sharedLedgerError = null;
    } catch (error) {
      console.error("Could not load shared demo ledger:", error);
      sharedLedgerLoaded = false;
      sharedLedgerError = error.message || "Could not load shared demo account.";
    }

    renderBalance();
    renderTransactions("#recentTransactions", 5);
    refreshAllTransactionRows();
  }

  function renderBalance() {
    const balance = $("#balance");
    if (balance) {
      balance.textContent = state.balanceHidden
        ? "KES *****"
        : sharedLedgerLoaded
          ? money(sharedBalance)
          : sharedLedgerError
            ? "Unavailable"
            : "Loading...";
    }
    const greeting = $(".greeting strong");
    if (greeting) greeting.textContent = state.customerName;
    const avatar = $(".avatar");
    if (avatar) avatar.textContent = (state.customerName.trim()[0] || "D").toUpperCase();
  }

  function renderTransactions(target, limit = 5) {
    const container = typeof target === "string" ? $(target) : target;
    if (!container) return;
    if (!sharedLedgerLoaded) {
      container.innerHTML = `<div class="empty-state">${sharedLedgerError ? "Shared transactions unavailable." : "Loading shared transactions..."}</div>`;
      return;
    }

    const entries = sharedTransactions.slice(0, limit);
    if (!entries.length) {
      container.innerHTML = '<div class="empty-state">No transactions yet.</div>';
      return;
    }
    container.innerHTML = entries.map(tx => {
      const incoming = tx.amount >= 0;
      const icon = incoming ? "â†“" : "â†‘";
      return `<div class="tx">
        <div class="tx-icon">${icon}</div>
        <div class="tx-info"><strong>${escapeHtml(tx.type)}</strong><small>${escapeHtml(tx.detail)} Â· ${shortDate(tx.date)}</small></div>
        <div class="tx-amount ${incoming ? "positive" : "negative"}">${incoming ? "+" : "âˆ’"}${money(Math.abs(tx.amount))}</div>
      </div>`;
    }).join("");
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function addTransaction(type, detail, amount) {
    const tx = {
      id: "TXN" + Date.now().toString().slice(-9),
      type, detail, amount: Number(amount), date: today(), status: "Successful"
    };
    state.transactions.unshift(tx);
    state.transactions = state.transactions.slice(0, 250);
    notify(type, `${detail}. ${amount >= 0 ? "Received" : "Paid"} ${money(Math.abs(amount))}.`);
    save();
    renderBalance();
    renderTransactions("#recentTransactions", 5);
    return tx;
  }

  function safeText(value) {
    return escapeHtml(value).replace(/\n/g, " ");
  }

  function pageTemplate(title, html) {
    currentPage = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    $("#page")?.classList.remove("is-mobile-request-sent", "is-mobile-request-loading");
    $("#page")?.classList.toggle("is-transactions-page", currentPage === "all-transactions");
    $("#pageTitle").textContent = title;
    $("#pageContent").innerHTML = html;
    setScreen("page");
    $$(".bottom-nav [data-tab]").forEach(button => button.classList.toggle("active", button.dataset.tab === currentPage));
  }

  const field = (label, name, placeholder, type = "text", extra = "") =>
    `<label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" placeholder="${placeholder}" ${extra}>`;

  const amountField = () => field("Amount (KES)", "amount", "Enter amount", "number", 'min="1" step="0.01" inputmode="decimal" required');

  function formPage(title, description, fields, buttonText, action) {
    pageTemplate(title, `<div class="form-card">
      <p class="muted">${description}</p>
      <form id="bankingForm" data-action="${action}">
        ${fields}
        <button class="primary" type="submit">${buttonText}</button>
      </form>
      <p class="tiny muted">Demo transaction only. No real funds will be transferred.</p>
    </div>`);
  }

  function normalizeKenyanMobile(value) {
    const digits = String(value || "").replace(/\D/g, "");
    if (/^0[17]\d{8}$/.test(digits)) return "254" + digits.slice(1);
    if (/^[17]\d{8}$/.test(digits)) return "254" + digits;
    if (/^254[17]\d{8}$/.test(digits)) return digits;
    return "";
  }

  function updateMobilePaymentButton() {
    const form = $("#mobileSendForm");
    const button = $("#mobileMakePayment");
    if (!form || !button) return;
    const phone = form.querySelector('[name="recipient"]');
    const amount = form.querySelector('[name="amount"]');
    const validPhone = phone && Boolean(normalizeKenyanMobile(phone.value));
    const validAmount = amount && Number.isFinite(Number(amount.value)) && Number(amount.value) > 0;
    button.disabled = !(validPhone && validAmount);
  }

  function closeMobileConfirmOverlay() {
    document.getElementById("mobileConfirmOverlay")?.remove();
    document.body.classList.remove("mobile-confirm-overlay-open");
  }

  function renderMobileConfirmSummary(transfer) {
    const rows = [
      ["Account", "134****884"],
      ["Mobile Number", transfer.mobile],
      ["Provider", "Safaricom"],
      ["Amount", money(transfer.amount)],
      ["Transaction Fee", money(0)],
      ["Tax Amount", money(0)]
    ];

    const summaryRows = rows.map(([label, value]) =>
      `<div class="mobile-confirm-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`
    ).join("");

    if (!document.getElementById("mobile-confirm-overlay-styles")) {
      const style = document.createElement("style");
      style.id = "mobile-confirm-overlay-styles";
      style.textContent = `
        body.mobile-confirm-overlay-open { overflow: hidden; }
        #mobileConfirmOverlay {
          position: fixed;
          inset: 0;
          z-index: 99999;
          display: flex;
          align-items: flex-end;
          justify-content: center;
          padding-top: 24px;
          background: rgba(12, 20, 35, .48);
          -webkit-backdrop-filter: blur(7px);
          backdrop-filter: blur(7px);
          animation: mobileConfirmFadeIn .22s ease-out;
        }
        #mobileConfirmOverlay .mobile-confirm-sheet {
          width: min(100%, 560px);
          max-height: 78vh;
          overflow-y: auto;
          padding: 12px 22px 28px;
          background: #fff;
          color: #172033;
          border-radius: 24px 24px 0 0;
          box-shadow: 0 -8px 35px rgba(0,0,0,.18);
          animation: mobileConfirmRise .28s ease-out;
        }
        #mobileConfirmOverlay .mobile-confirm-handle {
          width: 42px;
          height: 5px;
          margin: 0 auto 20px;
          border-radius: 10px;
          background: #d4d9e2;
        }
        #mobileConfirmOverlay .mobile-confirm-heading {
          margin: 0 0 20px;
          font-size: 21px;
          font-weight: 700;
          text-align: center;
        }
        #mobileConfirmOverlay .mobile-confirm-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 16px;
          padding: 14px 0;
          border-bottom: 1px solid #edf0f4;
          font-size: 14px;
        }
        #mobileConfirmOverlay .mobile-confirm-row span { color: #697386; }
        #mobileConfirmOverlay .mobile-confirm-row strong {
          text-align: right;
          color: #172033;
          overflow-wrap: anywhere;
        }
        #mobileConfirmOverlay .mobile-confirm-note {
          margin: 18px 0;
          color: #748094;
          font-size: 12px;
          line-height: 1.5;
          text-align: center;
        }
        #mobileConfirmOverlay .mobile-confirm-continue,
        #mobileConfirmOverlay .mobile-confirm-cancel {
          display: block;
          width: 100%;
          min-height: 48px;
          border: 0;
          border-radius: 12px;
          font-size: 15px;
          font-weight: 700;
          cursor: pointer;
        }
        #mobileConfirmOverlay .mobile-confirm-continue {
          color: #fff;
          background: #1769e0;
        }
        #mobileConfirmOverlay .mobile-confirm-cancel {
          margin-top: 10px;
          color: #344054;
          background: #f0f2f5;
        }
        @keyframes mobileConfirmFadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes mobileConfirmRise {
          from { transform: translateY(35px); }
          to { transform: translateY(0); }
        }
        @media (prefers-reduced-motion: reduce) {
          #mobileConfirmOverlay,
          #mobileConfirmOverlay .mobile-confirm-sheet {
            animation: none;
          }
        }
      `;
      document.head.appendChild(style);
    }

    closeMobileConfirmOverlay();

    const overlay = document.createElement("div");
    overlay.id = "mobileConfirmOverlay";
    overlay.innerHTML = `
      <section class="mobile-confirm-sheet" role="dialog" aria-modal="true" aria-labelledby="mobileConfirmHeading">
        <div class="mobile-confirm-handle"></div>
        <h2 class="mobile-confirm-heading" id="mobileConfirmHeading">Confirm Summary</h2>
        <div class="mobile-confirm-rows">${summaryRows}</div>
        <p class="mobile-confirm-note">Demo transaction only. No real Safaricom payment will be made.</p>
        <button type="button" class="mobile-confirm-continue" data-action="mobile-confirm-continue">Continue</button>
        <button type="button" class="mobile-confirm-cancel" data-action="mobile-confirm-cancel">Cancel</button>
      </section>
    `;

    document.body.appendChild(overlay);
    document.body.classList.add("mobile-confirm-overlay-open");
  }

  function renderMobileRequestLoading() {
    pageTemplate("Processing", `
      <div class="mobile-request-loading" role="status" aria-live="polite">
        <div class="mobile-loading-mark">
          <span class="mobile-loading-ring"></span>
          <span class="mobile-loading-center">KCB</span>
        </div>
      </div>
    `);
    $("#page")?.classList.add("is-mobile-request-loading");
  }

  function showMobileRequestNotice(transfer, reference, requestedAt) {
    document.getElementById("mobile-request-notice")?.remove();

    if (!document.getElementById("mobile-request-notice-style")) {
      const style = document.createElement("style");
      style.id = "mobile-request-notice-style";
      style.textContent = `
        #mobile-request-notice {
          position: fixed;
          top: 16px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 1000000;
          width: min( calc(100% - 28px), 480px );
          box-sizing: border-box;
          display: flex;
          align-items: flex-start;
          gap: 12px;
          padding: 15px 16px;
          background: #f4f7fb;
          color: #26364a;
          border-left: 4px solid #1769e0;
          border-radius: 10px;
          box-shadow: 0 5px 22px rgba(20, 38, 65, .18);
          font-family: inherit;
          animation: mobileNoticeIn .2s ease-out;
        }
        #mobile-request-notice .mobile-notice-icon {
          flex: 0 0 27px;
          width: 27px;
          height: 27px;
          display: grid;
          place-items: center;
          border-radius: 50%;
          background: #1769e0;
          color: white;
          font-size: 17px;
          font-weight: 700;
        }
        #mobile-request-notice .mobile-notice-message {
          margin: 0;
          font-size: 13px;
          line-height: 1.5;
          font-weight: 500;
          overflow-wrap: anywhere;
        }
        #mobile-request-notice .mobile-notice-message strong {
          font-weight: 700;
          color: #172b4d;
        }
        @keyframes mobileNoticeIn {
          from { opacity: 0; margin-top: -8px; }
          to { opacity: 1; margin-top: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          #mobile-request-notice { animation: none; }
        }
      `;
      document.head.appendChild(style);
    }

    const dateText = new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).format(new Date(requestedAt));

    const notice = document.createElement("div");
    notice.id = "mobile-request-notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");

    const icon = document.createElement("span");
    icon.className = "mobile-notice-icon";
    icon.textContent = String.fromCodePoint(0x2713);

    const message = document.createElement("p");
    message.className = "mobile-notice-message";
    message.textContent =
      `ABEL ODHIAMBO: Your Send to SAFARICOM request of ${money(transfer.amount)} to ${transfer.mobile} was made on ${dateText}. Reference: ${reference}. Pending.`;

    notice.append(icon, message);
    document.body.appendChild(notice);

    window.setTimeout(() => {
      notice.remove();
    }, 2000);
  }
  function renderMobileRequestSent(transfer, reference, requestedAt) {
    const dateText = new Intl.DateTimeFormat("en-GB", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hour12: false
    }).format(new Date(requestedAt));

    const rows = [
      ["Transaction Status", '<span class="mobile-request-status">In Processing</span>'],
      ["Transaction Time", escapeHtml(dateText)],
      ["Service Type", "Send to SAFARICOM"],
      ["MBP Reference No.", escapeHtml(reference)],
      ["Provider", "Safaricom"],
      ["Mobile Number", escapeHtml(transfer.mobile)],
      ["Recipient Name", ""],
      ["Principal", escapeHtml(money(transfer.amount))],
      ["Transaction Fee", escapeHtml(money(0))],
      ["Tax Amount", escapeHtml(money(0))]
    ];

    const details = rows.map(([label, value]) =>
      `<div class="mobile-request-row"><span>${label}</span><strong>${value}</strong></div>`
    ).join("");

    pageTemplate("Request Sent", `
      <div class="mobile-request-sent">
        <div class="mobile-request-logo" aria-hidden="true">
          <svg viewBox="0 0 120 120" role="img">
            <path class="request-logo-disc" d="M60 3 C68 3 73 9 80 11 C88 13 97 11 103 18 C109 24 107 33 111 40 C115 47 120 52 117 61 C115 69 108 74 107 82 C106 90 108 98 101 104 C95 110 86 108 78 112 C71 116 66 121 57 117 C49 115 44 108 36 107 C28 106 20 108 14 101 C8 95 10 86 6 78 C2 71 -3 65 1 56 C4 48 11 43 12 35 C13 27 11 20 18 14 C24 8 33 10 41 6 C48 2 52 -2 60 3 Z"/>
            <path class="request-logo-plane" d="M28 48 L91 27 L66 91 L54 64 L28 48 Z"/>
            <path class="request-logo-fold" d="M54 64 L91 27 L47 70 Z"/>
            <path class="request-logo-swoosh" d="M20 82 C13 83 10 91 17 95 C22 98 30 94 35 89"/>
          </svg>
        </div>
        <h2>Request Sent</h2>
        <p class="mobile-request-message">Your Send Money to Safaricom request has been submitted and is now being processed. Await confirmation message shortly.</p>
        <div class="mobile-request-details">${details}</div>
        <button type="button" class="mobile-request-favourite" data-action="mobile-request-favourite">
          <span class="mobile-favourite-ribbon" aria-hidden="true">&#9733;</span>
          <strong>Add to Favourite</strong>
        </button>
        <button type="button" class="mobile-request-done" data-action="mobile-request-done">Done</button>
      </div>
    `);
    $("#page")?.classList.add("is-mobile-request-sent");
    showMobileRequestNotice(transfer, reference, requestedAt);
  }

  function renderSendMobile(mode = "self", values = null) {
    const self = mode === "self";
    // Match the reference Send to Self screen without changing account login details.
    const formattedMobile = "+254 116143971";
    const customer = "FRANCIS ONDIGO";
    const phoneField = self
      ? '<div class="mobile-form-field self-mobile-field"><label for="sendRecipient">Enter Mobile Number</label><div class="self-mobile-number"><span>' + escapeHtml(formattedMobile) + '</span></div><div class="self-recipient-card"><strong>' + customer + '</strong><span class="mpesa-choice"><i class="mpesa-mark">S</i><select aria-label="Mobile money provider" name="provider"><option>M-Pesa</option><option>Airtel Money</option><option>T-Kash</option></select></span></div><input type="hidden" id="sendRecipient" name="recipient" value="' + escapeHtml(formattedMobile) + '" required></div>'
      : '<div class="mobile-form-field other-mobile-field"><label for="sendRecipient">Enter Mobile Number</label><div class="other-mobile-input"><span class="country-code">+254</span><input id="sendRecipient" name="recipient" type="tel" inputmode="tel" placeholder="Enter Mobile Number" maxlength="16" required><button type="button" class="mobile-contact-search" aria-label="Search contacts" data-mobile-search><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"></circle><path d="m16 16 5 5"></path></svg></button></div></div>';
    const source = '<div class="mobile-source-block"><label>Source of Funds</label><button type="button" class="mobile-source-row" data-source-menu><span><strong>134****884</strong><small>Available Balance: KES *****</small></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></button></div>';
    const favourites = self ? "" : '<div class="mobile-favourites"><label>Favourites</label><div class="mobile-favourites-empty"><svg class="favourite-bookmark" viewBox="0 0 48 54" aria-hidden="true"><path d="M10 4h27v43L23.5 38 10 47Z"></path><path d="M7 8 34 3l8 6v37l-8 4V13L7 18Z"></path><path d="m23 13 2.4 4.8 5.3.8-3.8 3.7.9 5.3-4.8-2.5-4.7 2.5.9-5.3-3.9-3.7 5.4-.8Z"></path></svg><div><span>No favourites found</span><button type="button" data-add-favourite><b>+</b> Add Favourite</button></div></div></div>';
    const markup = '<div class="mobile-send-page"><div class="mobile-send-tabs" role="tablist" aria-label="Send to Mobile type"><button type="button" role="tab" aria-selected="' + self + '" class="' + (self ? "active" : "") + '" data-mobile-mode="self">Send to Self</button><button type="button" role="tab" aria-selected="' + (!self) + '" class="' + (!self ? "active" : "") + '" data-mobile-mode="other">Send to Other</button></div><form id="mobileSendForm" data-action="send" data-mode="' + (self ? "self" : "other") + '" novalidate>' + source + favourites + phoneField + '<div class="mobile-form-field mobile-amount-field"><label for="sendAmount">Amount</label><div class="mobile-input-with-prefix"><span>KES</span><input id="sendAmount" name="amount" type="number" min="1" step="0.01" inputmode="decimal" placeholder="Enter Amount" required></div></div><div class="mobile-form-field mobile-reason-field"><label for="sendReason">Reason for Payment (optional)</label><input id="sendReason" name="description" type="text" placeholder="Reason for Payment"></div><button type="submit" id="mobileMakePayment" class="mobile-make-payment" disabled>Make Payment</button></form></div>';
    pageTemplate("Send to Mobile", markup);
    if (values && !self) {
      const phoneInput = $("#sendRecipient");
      const amountInput = $("#sendAmount");
      const reasonInput = $("#sendReason");
      if (phoneInput) phoneInput.value = values.recipient || "";
      if (amountInput) amountInput.value = values.amount || "";
      if (reasonInput) reasonInput.value = values.description || "";
    }
    updateMobilePaymentButton();
  }
  function showPage(page) {
    previousPage = currentPage;
    switch (page) {
      case "send":
        renderSendMobile("self");
        break;
      case "transfer":
        formPage("Send to Bank", "Simulate a transfer to another bank account.", field("Bank name", "bankName", "Select or enter bank", "text", "required") + field("Account number", "accountNumber", "Enter account number", "text", "required") + field("Recipient name", "recipientName", "Account holder name", "text", "required") + amountField(), "Continue", "transfer");
        break;
      case "pay":
      case "bills":
        formPage("Pay Bills", "Choose a demo bill category and enter a reference.", `<label for="billType">Bill category</label><select id="billType" required><option value="">Select category</option><option>Electricity</option><option>Water</option><option>Internet</option><option>TV subscription</option><option>School fees</option><option>Other</option></select>` + field("Account / reference number", "reference", "Enter reference", "text", "required") + amountField(), "Pay bill", "bill");
        break;
      case "deposit":
        pageTemplate("Deposit & Withdraw", `<div class="menu-card">
          <h3>Demo M-PESA services</h3><p class="muted">These options simulate the flow only. They do not send STK prompts or connect to M-PESA.</p>
          <button class="menu-row" data-page="deposit-mpesa"><span>â†“</span>Deposit from M-PESA <span>â€º</span></button>
          <button class="menu-row" data-page="withdraw-mpesa"><span>â†‘</span>Withdraw to M-PESA <span>â€º</span></button>
          <button class="menu-row" data-page="deposit-cash"><span>ï¼‹</span>Cash deposit (demo) <span>â€º</span></button>
        </div>`);
        break;
      case "deposit-mpesa":
        formPage("Deposit from M-PESA", "Simulate a deposit into your demo account.", field("M-PESA mobile number", "phone", "07XXXXXXXX", "tel", 'required maxlength="15"') + amountField(), "Simulate deposit", "deposit");
        break;
      case "withdraw-mpesa":
        formPage("Withdraw to M-PESA", "Simulate a withdrawal from your demo account.", field("M-PESA mobile number", "phone", "07XXXXXXXX", "tel", 'required maxlength="15"') + amountField(), "Simulate withdrawal", "withdraw");
        break;
      case "deposit-cash":
        formPage("Cash Deposit", "Add simulated funds to your demo account.", amountField(), "Add demo funds", "cash-deposit");
        break;
      case "airtime":
        formPage("Buy Airtime", "Purchase simulated airtime.", field("Mobile number", "phone", "07XXXXXXXX", "tel", 'required maxlength="15"') + amountField(), "Buy airtime", "airtime");
        break;
      case "cards":
        pageTemplate("Cards", `<div class="menu-card">
          <h3>Virtual debit card</h3><div style="padding:22px;border-radius:16px;background:linear-gradient(125deg,#073b63,#128ac5);color:white;margin:15px 0">
            <div style="font-size:11px;letter-spacing:2px">DEMO BANK CARD</div><div style="font-size:22px;margin:28px 0 18px;letter-spacing:3px">â€¢â€¢â€¢â€¢ â€¢â€¢â€¢â€¢ â€¢â€¢â€¢â€¢ 5678</div>
            <div style="display:flex;justify-content:space-between;font-size:11px"><span>ABEL</span><span>VALID 12/30</span></div>
          </div>
          <p class="muted">This is a fictional card for demonstration. It cannot be used for purchases or withdrawals.</p>
          <button class="outline full" data-action="toggle-card">${state.cardFrozen ? "Unfreeze demo card" : "Freeze demo card"}</button>
          <p class="tiny">${state.cardFrozen ? "Card status: Frozen" : "Card status: Active (simulated)"}</p>
        </div>`);
        break;
      case "savings":
        pageTemplate("Savings", `<div class="menu-card"><p class="muted">Demo savings balance</p><h2>${money(state.savings)}</h2><p class="muted">Move funds between your demo account and savings wallet.</p>
          <form id="bankingForm" data-action="save-money">${field("Amount (KES)", "amount", "Enter amount", "number", 'min="1" step="0.01" required')}<button class="primary" type="submit">Move to savings</button></form>
          <button class="outline full" data-action="withdraw-savings">Move savings to account</button></div>`);
        break;
      case "loans":
        pageTemplate("Loans", `<div class="menu-card"><h3>Demo loan calculator</h3><p class="muted">Estimate a fictional loan repayment. This is not a credit offer or application.</p>
          <form id="loanForm">${field("Loan amount (KES)", "loanAmount", "e.g. 10000", "number", 'min="1" required')}${field("Repayment period (months)", "months", "e.g. 6", "number", 'min="1" max="60" required')}<button class="primary" type="submit">Calculate estimate</button></form><div id="loanResult" class="muted"></div></div>`);
        break;
      case "transactions":
        transactionSearch = "";
        transactionFilter = "all";
        transactionFilterOpen = false;
        pageTemplate("All Transactions", `<div class="all-transactions-page">
          <label class="transaction-search" for="transactionSearch">
            <span aria-hidden="true">âŒ•</span>
            <input id="transactionSearch" type="search" placeholder="Search transaction" autocomplete="off">
          </label>
          <div id="transactionFilterPanel" class="transaction-filter-panel hidden" aria-label="Filter transactions">
            <button type="button" data-tx-filter="all" class="is-selected">All</button>
            <button type="button" data-tx-filter="incoming">Money in</button>
            <button type="button" data-tx-filter="outgoing">Money out</button>
            <button type="button" data-tx-filter="successful">Successful</button>
            <button type="button" data-tx-filter="failed">Failed</button>
          </div>
          <div id="allTransactionRows">${transactionRows()}</div>
        </div>`);
        $("#page")?.classList.add("is-transactions-page");
        break;
      case "statements":
        pageTemplate("Statements", `<div class="statement-card"><h3>Account statement</h3><p class="muted">Download a statement of your simulated transactions.</p><p><strong>Account:</strong> Demo â€¢â€¢â€¢â€¢ 5678</p><p><strong>Available balance:</strong> ${money(state.balance)}</p><button class="primary full" data-action="download-statement">Download statement (CSV)</button></div><div class="transactions">${transactionRows()}</div>`);
        break;
      case "invest":
        pageTemplate("Invest", `<div class="menu-card"><h3>Explore demo investments</h3><p class="muted">Illustrative information only. No investment products or orders are available.</p>
          <div class="menu-row"><span>ðŸ“ˆ</span>Money market fund <span>Demo</span></div><div class="menu-row"><span>ðŸ¦</span>Treasury bills <span>Demo</span></div><div class="menu-row"><span>ðŸŒ±</span>Long-term savings <span>Demo</span></div></div>`);
        break;
      case "notifications":
        pageTemplate("Notifications", `<div class="menu-card">${state.notifications.length ? state.notifications.map(n => `<div class="tx"><div class="tx-icon">â™§</div><div class="tx-info"><strong>${escapeHtml(n.title)}</strong><small>${escapeHtml(n.body)} Â· ${shortDate(n.date)}</small></div></div>`).join("") : '<div class="empty-state">No notifications.</div>'}<button class="outline full" data-action="read-notifications">Mark all as read</button></div>`);
        state.notifications.forEach(n => n.read = true); save();
        break;
      case "account":
        pageTemplate("My Account", `<div class="menu-card"><div class="menu-row"><span>ðŸ‘¤</span><div><strong>${escapeHtml(state.customerName)}</strong><br><small class="muted">Demo profile</small></div></div>
          <div class="menu-row"><span>ðŸ“±</span>Mobile number <strong>${escapeHtml(state.mobile)}</strong></div>
          <div class="menu-row"><span>ðŸ¦</span>Account number <strong>â€¢â€¢â€¢â€¢ 5678</strong></div>
          <button class="menu-row" data-page="security"><span>ðŸ”</span>Security & PIN <span>â€º</span></button>
          <button class="menu-row" data-action="logout"><span>â†ª</span>Log out <span>â€º</span></button></div>`);
        break;
      case "security":
        formPage("Security", "Change your local demo PIN. This does not secure a real bank account.", field("Current demo PIN", "oldPin", "Current PIN", "password", 'inputmode="numeric" maxlength="4" required') + field("New demo PIN", "newPin", "Four digits", "password", 'inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required'), "Update PIN", "change-pin");
        break;
      case "help":
        pageTemplate("Help & Support", `<div class="menu-card"><h3>How can we help?</h3><p class="muted">This standalone prototype is not operated by KCB. Do not enter real banking passwords, card details or confidential information.</p>
          <div class="menu-row"><span>â”</span>Demo login PIN <strong>1234</strong></div><div class="menu-row"><span>ðŸ›¡ï¸</span>Security <strong>Demo only</strong></div><div class="menu-row"><span>âœ‰ï¸</span>Support <strong>Not connected</strong></div></div>`);
        break;
      case "scan":
        pageTemplate("Scan QR", `<div class="menu-card center"><div style="font-size:70px;padding:25px">â–¦</div><h3>QR scanning unavailable</h3><p class="muted">Camera and payment QR scanning are not connected in this demo.</p></div>`);
        break;
      case "explore":
        pageTemplate("Explore Services", `<div class="service-search"><span>âŒ•</span><input id="serviceSearch" placeholder="Search services"></div>
          <div class="category-tabs"><button class="selected" data-filter="all">All</button><button data-filter="payments">Payments</button><button data-filter="account">Account</button><button data-filter="finance">Finance</button></div>
          <div class="bank-service-grid" id="allServices">
            ${serviceButton("ðŸ“±","Airtime","airtime","payments")}${serviceButton("ðŸ§¾","Pay bills","bills","payments")}${serviceButton("âž¤","Send money","send","payments")}${serviceButton("â‡„","Bank transfer","transfer","payments")}
            ${serviceButton("â†“","Deposit","deposit","payments")}${serviceButton("ðŸ’³","Cards","cards","account")}${serviceButton("ðŸ“„","Statements","statements","account")}${serviceButton("ðŸ”","Security","security","account")}
            ${serviceButton("ðŸª™","Savings","savings","finance")}${serviceButton("ðŸ’µ","Loans","loans","finance")}${serviceButton("ðŸŒ±","Invest","invest","finance")}${serviceButton("â”","Help","help","account")}
          </div>`);
        break;
      case "more":
        pageTemplate("More Services", `<div class="menu-card"><button class="menu-row" data-page="transactions"><span>ðŸ“œ</span>Transaction history <span>â€º</span></button><button class="menu-row" data-page="statements"><span>ðŸ“„</span>Statements <span>â€º</span></button><button class="menu-row" data-page="notifications"><span>â™§</span>Notifications <span>â€º</span></button><button class="menu-row" data-page="help"><span>â”</span>Help & Support <span>â€º</span></button></div>`);
        break;
      default:
        pageTemplate("Explore Services", `<div class="menu-card"><p class="muted">Choose a service from the dashboard.</p></div>`);
    }
  }

  function serviceButton(icon, label, page, category) {
    return `<button class="bank-service" data-page="${page}" data-category="${category}"><span>${icon}</span><small>${label}</small></button>`;
  }

  function transactionRows() {
    // The shared ledger contains NexaTrade activity; local entries cover simulator-only actions.
    const byId = new Map();
    [...state.transactions, ...sharedTransactions].forEach((tx, index) => {
      const key = String(tx.id || `${tx.date || ""}-${tx.type || ""}-${tx.amount || 0}-${index}`);
      byId.set(key, tx);
    });

    const query = transactionSearch.trim().toLowerCase();
    const entries = [...byId.values()]
      .filter(tx => {
        const amount = Number(tx.amount) || 0;
        const status = String(tx.status || "Successful").toLowerCase();
        if (transactionFilter === "incoming" && amount < 0) return false;
        if (transactionFilter === "outgoing" && amount >= 0) return false;
        if (transactionFilter === "successful" && !status.includes("success")) return false;
        if (transactionFilter === "failed" && !status.includes("fail")) return false;
        if (!query) return true;
        const searchable = [tx.type, tx.detail, tx.status, tx.id, money(Math.abs(amount)), shortDate(tx.date || today())]
          .join(" ").toLowerCase();
        return searchable.includes(query);
      })
      .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

    if (!entries.length) {
      return `<div class="empty-state">${query || transactionFilter !== "all" ? "No matching transactions found." : "No transactions yet."}</div>`;
    }

    const groups = new Map();
    entries.forEach(tx => {
      const date = new Date(tx.date || today());
      const dayLabel = Number.isNaN(date.getTime())
        ? "Date unavailable"
        : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(date);
      if (!groups.has(dayLabel)) groups.set(dayLabel, []);
      groups.get(dayLabel).push(tx);
    });

    return [...groups.entries()].map(([day, transactions]) => `
      <section class="transaction-date-group">
        <h3>${escapeHtml(day)}</h3>
        <div class="all-transactions-list">
          ${transactions.map(tx => {
            const incoming = Number(tx.amount) >= 0;
            const status = String(tx.status || "Successful");
            const failed = status.toLowerCase().includes("fail");
            const amountText = `${incoming ? "" : "âˆ’ "}${money(Math.abs(Number(tx.amount) || 0))}`;
            const date = new Date(tx.date || today());
            const dateText = Number.isNaN(date.getTime())
              ? day
              : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(date);
            return `<article class="all-transaction-row">
              <div class="all-transaction-icon ${incoming ? "incoming" : "outgoing"}" aria-hidden="true">${incoming ? "â†™" : "â†—"}</div>
              <div class="all-transaction-info">
                <strong>${escapeHtml(tx.type || "Transaction")}</strong>
                <small>${escapeHtml(dateText)}</small>
              </div>
              <div class="all-transaction-amount">
                <strong>${amountText}</strong>
                <small class="${failed ? "failed" : "successful"}">${escapeHtml(status)}</small>
              </div>
            </article>`;
          }).join("")}
        </div>
      </section>`).join("");
  }

  function refreshAllTransactionRows() {
    const container = $("#allTransactionRows");
    if (container) container.innerHTML = transactionRows();
  }

  function validateAmount(form) {
    const amount = Number(new FormData(form).get("amount"));
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter a valid amount greater than zero.");
    if (amount > 10000000) throw new Error("For this demo, the maximum transaction is KES 10,000,000.");
    return amount;
  }

  function createSharedDemoReference(prefix) {
    return prefix + Date.now().toString(36).toUpperCase() +
      Math.random().toString(36).slice(2, 8).toUpperCase();
  }

  async function recordSharedDemoTransaction(type, detail, amount, reference) {
    if (!bankingSupabaseClient) {
      throw new Error("The shared demo account is unavailable. Please try again later.");
    }
    if (sharedLedgerWriteInProgress) {
      throw new Error("A transaction is already being processed. Please wait.");
    }

    sharedLedgerWriteInProgress = true;
    try {
      const { data, error } = await bankingSupabaseClient.rpc(
        "banking_simulator_record_demo_transaction",
        {
          p_amount: amount,
          p_transaction_type: type,
          p_details: detail,
          p_reference: reference
        }
      );

      if (error) throw error;

      const result = Array.isArray(data) ? data[0] : data;
      if (
        !result ||
        result.success !== true ||
        !Number.isFinite(Number(result.balance))
      ) {
        throw new Error("The shared demo account returned an invalid transaction response.");
      }

      sharedBalance = Number(result.balance);
      sharedLedgerLoaded = true;
      sharedLedgerError = null;

      await refreshSharedLedger();

      return result;
    } finally {
      sharedLedgerWriteInProgress = false;
    }
  }

  function debit(type, detail, amount) {
    if (amount > state.balance) throw new Error("Insufficient demo account balance.");
    state.balance -= amount;
    addTransaction(type, detail, -amount);
  }

  function credit(type, detail, amount) {
    state.balance += amount;
    addTransaction(type, detail, amount);
  }

  async function handleForm(form) {
    const data = new FormData(form);
    const action = form.dataset.action;
    try {
      if (action === "send") {
        const amount = validateAmount(form);
        const recipient = String(data.get("recipient") || "").trim();
        const mobile = normalizeKenyanMobile(recipient);
        if (!mobile) throw new Error("Enter a valid Kenyan mobile number.");
        if (form.dataset.mode === "other") {
          pendingMobileTransfer = {
            mobile,
            amount,
            description: String(data.get("description") || "").trim()
          };
          renderMobileConfirmSummary(pendingMobileTransfer);
          return;
        }
        debit("Money sent", `To ${mobile}${data.get("description") ? " â€¢ " + data.get("description") : ""}`, amount);
        toast(`Demo transfer successful: ${money(amount)}`);
        showPage("transactions");
      } else if (action === "transfer") {
        const amount = validateAmount(form);
        const account = String(data.get("accountNumber") || "").trim();
        if (account.length < 5) throw new Error("Enter a valid demo account number.");
        debit("Bank transfer", `To ${data.get("recipientName")} â€¢ ${data.get("bankName")} â€¢ ${account}`, amount);
        toast("Demo bank transfer successful.");
        showPage("transactions");
      } else if (action === "bill") {
        const amount = validateAmount(form);
        debit("Bill payment", `${data.get("billType")} â€¢ Ref ${data.get("reference")}`, amount);
        toast("Demo bill payment successful.");
        showPage("transactions");
      } else if (action === "deposit") {
        const amount = validateAmount(form);
        await recordSharedDemoTransaction(
          "M-PESA deposit",
          `From ${data.get("phone")}`,
          amount,
          createSharedDemoReference("MPD")
        );
        toast("Demo deposit completed. No M-PESA transaction occurred.");
        showPage("transactions");
      } else if (action === "withdraw") {
        const amount = validateAmount(form);
        debit("M-PESA withdrawal", `To ${data.get("phone")}`, amount);
        toast("Demo withdrawal completed. No M-PESA transaction occurred.");
        showPage("transactions");
      } else if (action === "cash-deposit") {
        const amount = validateAmount(form);
        await recordSharedDemoTransaction(
          "Cash deposit",
          "Simulated cash deposit",
          amount,
          createSharedDemoReference("CSD")
        );
        toast("Demo funds added.");
        showPage("transactions");
      } else if (action === "airtime") {
        const amount = validateAmount(form);
        debit("Airtime purchase", `Airtime â€¢ ${data.get("phone")}`, amount);
        toast("Demo airtime purchase successful.");
        showPage("transactions");
      } else if (action === "save-money") {
        const amount = validateAmount(form);
        if (amount > state.balance) throw new Error("Insufficient account balance.");
        state.balance -= amount; state.savings += amount;
        addTransaction("Savings transfer", "Moved to demo savings", -amount);
        toast("Money moved to demo savings.");
        showPage("savings");
      } else if (action === "change-pin") {
        if (data.get("oldPin") !== DEMO_PIN && data.get("oldPin") !== state.customPin) throw new Error("Current PIN is incorrect.");
        const next = String(data.get("newPin") || "");
        if (!/^\d{4}$/.test(next)) throw new Error("Your new PIN must contain exactly four digits.");
        state.customPin = next; save();
        toast("Demo PIN updated.");
        showPage("account");
      }
    } catch (error) {
      toast(error.message || "Unable to complete this demo action.");
    }
  }

  function downloadFile(filename, content, mime = "text/csv;charset=utf-8") {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  function downloadCsv() {
    const rows = [["Transaction ID", "Date", "Type", "Details", "Amount (KES)", "Status"]];
    state.transactions.forEach(tx => rows.push([tx.id, tx.date, tx.type, tx.detail, tx.amount.toFixed(2), tx.status]));
    const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    downloadFile("demo-account-transactions.csv", csv);
  }

  function logout() {
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    pin = "";
    setScreen("welcome");
    toast("You have logged out of the demo.");
  }

  function login() {
    const mobile = ($("#mobile")?.value || "").trim();
    if (!/^[+\d\s()-]{9,16}$/.test(mobile)) { toast("Enter a valid mobile number."); return; }
    state.mobile = mobile;
    save();
    pin = "";
    renderPin();
    setScreen("pin");
  }

  function renderPin() {
    $$("#pinDots i").forEach((dot, index) => dot.classList.toggle("filled", index < pin.length));
  }

  function enterPin(digit) {
    if (digit === "delete") pin = pin.slice(0, -1);
    else if (/^\d$/.test(digit) && pin.length < 4) pin += digit;
    renderPin();
    if (pin.length === 4) {
      if (pin === (state.customPin || DEMO_PIN)) {
        sessionStorage.setItem(AUTH_SESSION_KEY, "1");
        $("#pinError").textContent = "";
        renderBalance();
        renderTransactions("#recentTransactions", 5);
        setScreen("bank");
        void refreshSharedLedger();
      } else {
        $("#pinError").textContent = "Incorrect PIN. Please try again.";
        pin = "";
        renderPin();
      }
    }
  }

  function openSendMobileSheet() {
    const overlay = $("#sendMobileOverlay");
    if (!overlay) return;
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
    document.body.classList.add("send-mobile-open");
  }

  function closeSendMobileSheet() {
    const overlay = $("#sendMobileOverlay");
    if (!overlay) return;
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("send-mobile-open");
  }

  document.addEventListener("click", async event => {
    const mobileModeButton = event.target.closest("[data-mobile-mode]");
    if (mobileModeButton) { renderSendMobile(mobileModeButton.dataset.mobileMode); return; }
    if (event.target.closest("[data-add-favourite]")) { toast("No saved favourites yet."); return; }
    if (event.target.closest("[data-mobile-search]")) { toast("Contact search is not available in this demo."); return; }
    if (event.target.closest("[data-source-menu]")) { toast("Source of Funds: 134****884"); return; }

    const closeButton = event.target.closest("#closeSendMobile");
    if (closeButton || event.target.id === "sendMobileOverlay") {
      closeSendMobileSheet();
      return;
    }

    const choiceButton = event.target.closest("[data-send-mobile-choice]");
    if (choiceButton) {
      const choice = choiceButton.dataset.sendMobileChoice;
      closeSendMobileSheet();
      if (choice === "mobile") showPage("send");
      else if (choice === "vooma") toast("Vooma transfer selected (demo only).");
      return;
    }

    const balanceSendButton = event.target.closest('.quick-actions [data-page="send"]');
    if (balanceSendButton) {
      openSendMobileSheet();
      return;
    }

    const pageButton = event.target.closest("[data-page]");
    if (pageButton) { showPage(pageButton.dataset.page); return; }

    const filterToggle = event.target.closest("[data-action='toggle-transaction-filter']");
    if (filterToggle) {
      transactionFilterOpen = !transactionFilterOpen;
      $("#transactionFilterPanel")?.classList.toggle("hidden", !transactionFilterOpen);
      return;
    }

    const transactionFilterButton = event.target.closest("[data-tx-filter]");
    if (transactionFilterButton) {
      transactionFilter = transactionFilterButton.dataset.txFilter;
      $$("#transactionFilterPanel [data-tx-filter]").forEach(button =>
        button.classList.toggle("is-selected", button === transactionFilterButton)
      );
      refreshAllTransactionRows();
      return;
    }

    const tab = event.target.closest("[data-tab]");
    if (tab) {
      const name = tab.dataset.tab;
      if (name === "home") { currentPage = "home"; renderBalance(); renderTransactions("#recentTransactions", 5); setScreen("bank"); void refreshSharedLedger(); }
      else if (name === "transact") showPage("more");
      else if (name === "explore") showPage("explore");
      else if (name === "account") showPage("account");
      else if (name === "help") showPage("help");
      return;
    }

    const action = event.target.closest("[data-action]");
    if (!action) return;
    switch (action.dataset.action) {
      case "mobile-confirm-continue":
        if (!pendingMobileTransfer) { toast("Enter the recipient and amount first."); break; }
        closeMobileConfirmOverlay();
        try {
          const transfer = { ...pendingMobileTransfer };
          const requestedAt = new Date().toISOString();
          const reference = "MBN" + Date.now().toString(36).toUpperCase();
          await recordSharedDemoTransaction(
            "Send to Mobile",
            `Safaricom â€¢ ${transfer.mobile}${transfer.description ? " â€¢ " + transfer.description : ""}`,
            transfer.amount,
            reference
          );
          renderMobileRequestLoading();
          window.setTimeout(() => {
            renderMobileRequestSent(transfer, reference, requestedAt);
          }, 2000);
        } catch (error) {
          toast(error.message || "Unable to complete this demo request.");
        }
        break;
      case "mobile-request-done":
        pendingMobileTransfer = null;
        showPage("transactions");
        break;
      case "mobile-request-favourite":
        toast("Favourite saved in this demo.");
        break;
      case "mobile-confirm-cancel":
        {
          closeMobileConfirmOverlay();
          const transfer = pendingMobileTransfer;
          pendingMobileTransfer = null;
          renderSendMobile("other", transfer ? {
            recipient: transfer.mobile.replace(/^254/, ""),
            amount: transfer.amount,
            description: transfer.description
          } : null);
        }
        break;
      case "toggle-card": state.cardFrozen = !state.cardFrozen; save(); showPage("cards"); toast(state.cardFrozen ? "Demo card frozen." : "Demo card unfrozen."); break;
      case "withdraw-savings":
        if (state.savings <= 0) { toast("No demo savings available."); break; }
        state.balance += state.savings;
        addTransaction("Savings withdrawal", "Moved from demo savings", state.savings);
        state.savings = 0; save(); showPage("savings"); toast("Savings moved to demo account."); break;
      case "logout": logout(); break;
      case "download-csv": downloadCsv(); break;
      case "download-statement": downloadCsv(); break;
      case "read-notifications": state.notifications.forEach(n => n.read = true); save(); toast("Notifications marked as read."); showPage("notifications"); break;
    }
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "mobileSendForm") {
      event.preventDefault();
      updateMobilePaymentButton();
      if (event.target.checkValidity()) handleForm(event.target);
      else toast("Enter a valid mobile number and amount.");
    }
    if (event.target.id === "bankingForm") {
      event.preventDefault();
      handleForm(event.target);
    }
    if (event.target.id === "loanForm") {
      event.preventDefault();
      const amount = Number($("#loanAmount").value);
      const months = Number($("#months").value);
      const result = $("#loanResult");
      if (amount <= 0 || months <= 0 || months > 60) { result.textContent = "Enter a valid amount and a period from 1 to 60 months."; return; }
      const total = amount * 1.12;
      result.innerHTML = `<p><strong>Illustrative total repayment:</strong> ${money(total)}</p><p><strong>Estimated monthly amount:</strong> ${money(total / months)}</p><small>This is a fictional 12% flat-interest example, not a bank offer.</small>`;
    }
  });

  document.addEventListener("input", event => {
    if (event.target.closest("#mobileSendForm")) updateMobilePaymentButton();
    if (event.target.id === "transactionSearch") {
      transactionSearch = event.target.value || "";
      refreshAllTransactionRows();
    }
    if (event.target.id === "serviceSearch") {
      const term = event.target.value.toLowerCase();
      $$(".bank-service").forEach(item => item.classList.toggle("service-hidden", !item.textContent.toLowerCase().includes(term)));
    }
  });

  document.addEventListener("click", event => {
    const filter = event.target.closest("[data-filter]");
    if (!filter) return;
    $$(".category-tabs button").forEach(button => button.classList.toggle("selected", button === filter));
    const category = filter.dataset.filter;
    $$(".bank-service").forEach(item => item.classList.toggle("service-hidden", category !== "all" && item.dataset.category !== category));
  });

  $("#continueBtn")?.addEventListener("click", login);
  $("#mobile")?.addEventListener("keydown", event => { if (event.key === "Enter") login(); });
  $("#backWelcome")?.addEventListener("click", () => { sessionStorage.removeItem(AUTH_SESSION_KEY); pin = ""; setScreen("welcome"); });
  $("#pageBack")?.addEventListener("click", () => {
    if (previousPage === "home" || !previousPage) {
      currentPage = "home";
      renderBalance();
      renderTransactions("#recentTransactions", 5);
      setScreen("bank");
      void refreshSharedLedger();
    } else {
      showPage(previousPage);
    }
  });
  $("#keypad")?.addEventListener("click", event => {
    const key = event.target.closest("[data-key]");
    if (key) enterPin(key.dataset.key);
  });
  $("#toggleBalance")?.addEventListener("click", () => {
    state.balanceHidden = !state.balanceHidden;
    renderBalance();
    save();
  });
  $("#notificationsBtn")?.addEventListener("click", () => showPage("notifications"));
  $("#qrBtn")?.addEventListener("click", () => showPage("scan"));
  $("#helpBtn")?.addEventListener("click", () => showPage("help"));

  // Restore the initial login screen and dashboard values.
  if ($("#mobile")) $("#mobile").value = state.mobile;
  renderBalance();
  renderTransactions("#recentTransactions", 5);
  if (sessionStorage.getItem(AUTH_SESSION_KEY) === "1") {
    currentPage = "home";
    setScreen("bank");
    void refreshSharedLedger();
  } else {
    setScreen("welcome");
  }
})();


// Production redeploy trigger: latest Send to Self and Send to Other screens
