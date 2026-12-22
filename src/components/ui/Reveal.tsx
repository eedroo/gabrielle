/**
 * Reveal-on-scroll, as a tiny inline script in <head> rather than a React
 * effect: it works before (and without) the JavaScript bundle loading, so on a
 * slow connection texts never stay hidden waiting for hydration.
 *
 * It marks <html> with `.js` (which hides [data-reveal] elements, see
 * globals.css), then watches the DOM as it is parsed and as client-side
 * navigations add pages, and adds `.is-visible` to each element as it enters
 * the viewport. Browsers without IntersectionObserver just show everything.
 */
export const revealScript = `(function () {
  var root = document.documentElement;
  if (!("IntersectionObserver" in window) || !("MutationObserver" in window)) return;
  root.classList.add("js");
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add("is-visible"); io.unobserve(e.target); }
    });
  }, { rootMargin: "0px 0px -10% 0px" });
  var sel = "[data-reveal]:not(.is-visible)";
  function scan(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(sel)) io.observe(node);
    node.querySelectorAll(sel).forEach(function (el) { io.observe(el); });
  }
  new MutationObserver(function (mutations) {
    mutations.forEach(function (m) { m.addedNodes.forEach(scan); });
  }).observe(root, { childList: true, subtree: true });
})();`;
