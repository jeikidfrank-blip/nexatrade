(() => {
  const image = document.getElementById("promoCarouselImage");
  const dots = [...document.querySelectorAll("[data-promo-slide]")];
  if (!image || !dots.length) return;

  const slides = [
    { src: "./assets/promo-mmf.jpg", alt: "Let your money grow with the KCB MMF. Invest Now." },
    { src: "./assets/promo-gift-shop.jpg", alt: "Find the perfect gift for every moment from the KCB Gift Shop. Shop Now." },
    { src: "./assets/promo-groceries.jpg", alt: "Save big on groceries with KCB Mastercard and Uber Eats. Shop Now." }
  ];

  let current = 0;
  let timer;

  function showSlide(index) {
    current = (index + slides.length) % slides.length;
    image.src = slides[current].src;
    image.alt = slides[current].alt;
    image.style.animation = "none";
    void image.offsetWidth;
    image.style.animation = "";
    dots.forEach((dot, i) => {
      dot.classList.toggle("is-active", i === current);
      dot.setAttribute("aria-pressed", String(i === current));
    });
    restartTimer();
  }

  function restartTimer() {
    window.clearInterval(timer);
    timer = window.setInterval(() => showSlide(current + 1), 5500);
  }

  dots.forEach(dot => {
    dot.addEventListener("click", () => showSlide(Number(dot.dataset.promoSlide)));
  });

  showSlide(0);
})();
