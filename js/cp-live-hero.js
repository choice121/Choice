/* ============================================================
   Choice Properties — Hero Trust & Marketplace Signals
   ------------------------------------------------------------
   Displays verified, non-count platform highlights in the hero chip.
   Respects prefers-reduced-motion. Zero synthetic listing or user counts.
   ============================================================ */
(function () {
  'use strict';

  function init() {
    var chip = document.querySelector('.mv2-hero__live');
    if (!chip) return;
    var textEl = chip.querySelector('.mv2-hero__live-text');
    if (!textEl) return;

    var reduce = false;
    try {
      reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) {}

    var messages = [
      'Every landlord & listing photo verified before publishing',
      'Flat $50 application fee · Decisions typically within 24–48 hrs',
      'Verified rentals across Texas, Georgia, Missouri & the Carolinas',
      'Transparent upfront pricing · No hidden junk fees',
      '30-day reapplication protection included on every application'
    ];

    var idx = 0;

    function show(text) {
      if (reduce) {
        textEl.textContent = text;
        return;
      }
      textEl.style.opacity = '0';
      window.setTimeout(function () {
        textEl.textContent = text;
        textEl.style.opacity = '1';
      }, 350);
    }

    chip.setAttribute('data-ready', 'true');
    show(messages[0]);

    if (reduce) return;

    function scheduleNext() {
      window.setTimeout(function () {
        if (!document.hidden) {
          idx = (idx + 1) % messages.length;
          show(messages[idx]);
        }
        scheduleNext();
      }, 8500);
    }

    window.setTimeout(scheduleNext, 8500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
