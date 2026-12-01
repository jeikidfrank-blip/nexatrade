(() => {
  const installButtons = Array.from(document.querySelectorAll("[data-admin-install]"));
  const helpMessages = Array.from(document.querySelectorAll("[data-admin-install-help]"));
  if (!installButtons.length) return;

  let deferredInstallPrompt = null;
  let isInstalled = window.matchMedia("(display-mode: standalone)").matches
    || navigator.standalone === true;

  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const browserInstructions = isIos
    ? "On iPhone or iPad, tap Share, then choose Add to Home Screen."
    : "If no install prompt appears, choose Install app from your browser menu.";

  const setHelpMessage = (text) => {
    helpMessages.forEach((element) => {
      element.textContent = text;
      element.hidden = !text;
    });
  };

  if (isInstalled) {
    installButtons.forEach((button) => {
      button.textContent = "Admin app installed";
      button.disabled = true;
    });
    setHelpMessage("NexaTrade Admin is installed on this device.");
  }

  if (window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("./admin-sw.js", {
      scope: "./",
      updateViaCache: "none"
    }).catch((error) => {
      console.error("Could not register the NexaTrade Admin service worker:", error);
      if (!isInstalled) {
        setHelpMessage("The admin app could not finish setting up. Reload this page and try again.");
      }
    });
  }

  if (isInstalled) return;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
  });

  installButtons.forEach((button) => {
    button.addEventListener("click", async () => {
      if (!deferredInstallPrompt) {
        setHelpMessage(browserInstructions);
        return;
      }

      const installPrompt = deferredInstallPrompt;
      deferredInstallPrompt = null;
      button.disabled = true;
      try {
        await installPrompt.prompt();
        const choice = await installPrompt.userChoice;
        setHelpMessage(choice.outcome === "accepted"
          ? "NexaTrade Admin is being installed."
          : `Installation was canceled. ${browserInstructions}`);
      } catch (error) {
        console.error("Could not open the NexaTrade Admin install prompt:", error);
        setHelpMessage(`The install prompt could not be opened. ${browserInstructions}`);
      } finally {
        button.disabled = isInstalled;
      }
    });
  });

  window.addEventListener("appinstalled", () => {
    isInstalled = true;
    installButtons.forEach((button) => {
      button.textContent = "Admin app installed";
      button.disabled = true;
    });
    setHelpMessage("NexaTrade Admin is installed on this device.");
  });
})();
