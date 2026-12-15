(() => {
  if (
    !("IntersectionObserver" in window) ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  const rows = document.querySelectorAll(".b3 .service-row");
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.remove("is-reveal-pending");
        entry.target.classList.add("is-revealed");
        observer.unobserve(entry.target);
      });
    },
    { threshold: 0.08 },
  );
  rows.forEach((row) => {
    if (row.getBoundingClientRect().top > window.innerHeight) {
      row.classList.add("is-reveal-pending");
      observer.observe(row);
    }
  });
})();
