document.querySelector(".menu-toggle")?.addEventListener("click", function () {
  const open = this.getAttribute("aria-expanded") !== "true";
  this.setAttribute("aria-expanded", String(open));
  this.setAttribute("aria-label", open ? "メニューを閉じる" : "メニューを開く");
  document.querySelector("#main-nav").classList.toggle("is-open", open);
});
document.querySelectorAll("#main-nav a").forEach((a) =>
  a.addEventListener("click", () => {
    document.querySelector("#main-nav").classList.remove("is-open");
    const menuToggle = document.querySelector(".menu-toggle");
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "メニューを開く");
  }),
);
document
  .querySelectorAll("[data-contact]")
  .forEach((b) =>
    b.addEventListener("click", () => document.querySelector("#contact-dialog").showModal()),
  );
document.querySelectorAll('a[href^="#service-"]').forEach((a) =>
  a.addEventListener("click", (e) => {
    e.preventDefault();
    document.querySelector(a.getAttribute("href")).showModal();
  }),
);
document
  .querySelectorAll("dialog .close")
  .forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));
document.querySelectorAll("dialog").forEach((d) =>
  d.addEventListener("click", (e) => {
    if (e.target === d) {
      const r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        d.close();
    }
  }),
);
document
  .querySelectorAll("[data-dialog-contact]")
  .forEach((a) => a.addEventListener("click", () => a.closest("dialog").close()));
