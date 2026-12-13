(() => {
  const slides = [...document.querySelectorAll("#welcome .welcome-slide")];
  const loginButton = document.getElementById("welcomeLoginBtn");
  const loginLabel = document.getElementById("welcomeLoginLabel");
  const mobileInput = document.getElementById("mobile");
  const continueButton = document.getElementById("continueBtn");
  if (!slides.length) return;

  const maskNumber = value => {
    const digits = String(value || "").replace(/\D/g, "");
    if (digits.length < 5) return digits;
    return digits.slice(0, Math.min(6, digits.length - 2)) + "****" + digits.slice(-2);
  };
  if (loginLabel && mobileInput) loginLabel.textContent = maskNumber(mobileInput.value);

  loginButton?.addEventListener("click", () => {
    if (continueButton) continueButton.click();
  });

  let active = 0;
  let timer = null;
  const showNext = () => {
    const previous = active;
    active = (active + 1) % slides.length;
    slides[previous].classList.remove("is-active");
    slides[previous].classList.add("is-leaving");
    slides[active].classList.remove("is-leaving");
    slides[active].classList.add("is-active");
    window.setTimeout(() => slides[previous].classList.remove("is-leaving"), 760);
  };
  const start = () => {
    if (timer || slides.length < 2) return;
    timer = window.setInterval(showNext, 3800);
  };
  const stop = () => {
    if (timer) window.clearInterval(timer);
    timer = null;
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else start();
  });
  start();
})();