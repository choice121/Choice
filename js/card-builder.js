// ============================================================
// Choice Properties — Unified Property Card Builder
// Provides: window.buildPropertyCard(p, opts)
//           window.initCardCarousel(card)
//
// Used by both index.html (featured section) and listings.html.
// Ensures pixel-perfect consistency between every card across
// the entire site. Always edit this file — never the per-page
// duplicates that this module replaced.
// ============================================================

(function () {
  'use strict';

  // ── HTML escape helper ──────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escAttr(s) {
    return esc(s).replace(/'/g, '&#39;');
  }

  // ── Slug helpers for city-page links ────────────────────────
  function toSlug(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  }

  var _STATE_SLUG = {
    AL:'alabama',AK:'alaska',AZ:'arizona',AR:'arkansas',CA:'california',
    CO:'colorado',CT:'connecticut',DE:'delaware',FL:'florida',GA:'georgia',
    HI:'hawaii',ID:'idaho',IL:'illinois',IN:'indiana',IA:'iowa',
    KS:'kansas',KY:'kentucky',LA:'louisiana',ME:'maine',MD:'maryland',
    MA:'massachusetts',MI:'michigan',MN:'minnesota',MS:'mississippi',MO:'missouri',
    MT:'montana',NE:'nebraska',NV:'nevada',NH:'new-hampshire',NJ:'new-jersey',
    NM:'new-mexico',NY:'new-york',NC:'north-carolina',ND:'north-dakota',OH:'ohio',
    OK:'oklahoma',OR:'oregon',PA:'pennsylvania',RI:'rhode-island',SC:'south-carolina',
    SD:'south-dakota',TN:'tennessee',TX:'texas',UT:'utah',VT:'vermont',
    VA:'virginia',WA:'washington',WV:'west-virginia',WI:'wisconsin',WY:'wyoming',
    DC:'district-of-columbia'
  };

  function cityPageUrl(city, state) {
    if (!city || !state) return null;
    var stateSlug = _STATE_SLUG[String(state).toUpperCase()] || toSlug(state);
    var citySlug  = toSlug(city);
    if (!stateSlug || !citySlug) return null;
    return '/listings.html?city=' + encodeURIComponent(city) + '&state=' + encodeURIComponent(String(state).toUpperCase());
  }

  // ── Rent formatter ──────────────────────────────────────────
  function fmtRent(v) {
    const n = Number(v);
    if (!n || n <= 0) return 'Contact for price';
    return '$' + n.toLocaleString();
  }

  // ── Complete standardized address helper ────────────────────
  function formatCardAddress(p) {
    var streetRaw = String(p.address || '').trim();
    var unitRaw = String(p.unit_number || '').trim();
    var escapeRe = function (s) { return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
    var hasUnit = unitRaw && new RegExp('(?:^|[\\s,#-])' + escapeRe(unitRaw) + '(?:$|[\\s,])', 'i').test(streetRaw);
    var street = (unitRaw && !hasUnit) ? (streetRaw + ' ' + unitRaw).trim() : streetRaw;
    var city = String(p.city || '').trim();
    var stateZip = [String(p.state || '').trim(), String(p.zip || '').trim()].filter(Boolean).join(' ');
    var cityLine = [city, stateZip].filter(Boolean).join(', ');
    var norm = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
    var alreadyHasCity = city && norm(street).indexOf(norm(city)) !== -1;
    return alreadyHasCity ? street : [street, cityLine].filter(Boolean).join(', ');
  }

  // ── Hydrate deferred carousel image ─────────────────────────
  function hydrateSlideImg(img) {
    if (!img) return;
    if (img.dataset && img.dataset.src && !img.getAttribute('src')) {
      img.setAttribute('src', img.dataset.src);
      img.removeAttribute('data-src');
    }
    if (img.dataset && img.dataset.srcset && !img.getAttribute('srcset')) {
      img.setAttribute('srcset', img.dataset.srcset);
      img.removeAttribute('data-srcset');
    }
    if (img.loading === 'lazy') img.loading = 'eager';
  }

  // ── Unified card builder ────────────────────────────────────
  /**
   * Build a property card HTML string.
   *
   * @param {Object} p     - property row from Supabase
   * @param {Object} opts
   *   opts.imgSizes  {string}  - responsive sizes attr
   *   opts.priority  {boolean} - true only for first 1–2 visible cards
   */
  function buildPropertyCard(p, opts) {
    opts = opts || {};
    const imgSizes = opts.imgSizes ||
      '(max-width: 639px) calc(100vw - 32px), (max-width: 1023px) calc(50vw - 28px), calc(33vw - 32px)';
    const isPriority = opts.priority === true;

    const rawPhotos = (p.photo_urls && p.photo_urls.length) ? p.photo_urls : ['/assets/placeholder-property.jpg'];
    // Image reordering is permanently disabled — preserve authentic source order.
    var photos = rawPhotos;
    const PHOTO_REORDERING_ENABLED = false;
    if (PHOTO_REORDERING_ENABLED && rawPhotos.length >= 3) {
      var reordered = rawPhotos.slice();
      var exterior = reordered.shift();
      var insertIdx = Math.min(3, reordered.length);
      reordered.splice(insertIdx, 0, exterior);
      photos = reordered;
    }

    const fullAddr = formatCardAddress(p);
    const titleRaw = String(p.title || fullAddr || 'Rental property').trim();
    const title = esc(titleRaw);
    const rawId = p.id;
    const id = esc(p.id);

    let propUrl = rawId ? ('/property.html?id=' + encodeURIComponent(rawId)) : '/listings.html';
    if (rawId && typeof window !== 'undefined' && window.location) {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const share = urlParams.get('share');
        const shareHash = new URLSearchParams(window.location.hash.slice(1)).get('share');
        const activeShare = share || shareHash || (window.__CP_ACTIVE_SHARE_TOKEN__ || (function(){ try { return sessionStorage.getItem('cp_share_token_for_' + String(rawId).toLowerCase()) || ''; } catch(_){ return ''; } })());
        const fromP = opts.from_p || urlParams.get('p') || urlParams.get('ids') || urlParams.get('from_p');
        const fromStatus = urlParams.get('status') || urlParams.get('from_status') || (window.__CP_IS_ADMIN__ && p.status === 'private_placement' ? 'private_placement' : '');
        if (!activeShare && fromStatus === 'private_placement') {
          propUrl += '&from_status=private_placement';
        }
        if (activeShare) {
          propUrl += '#share=' + encodeURIComponent(activeShare);
        } else if (fromP) {
          propUrl += '&from_p=' + encodeURIComponent(fromP);
        }
      } catch (_) {}
    }

    // ── Image slides (only cover slide loads immediately) ─────
    const slidesHtml = photos.map(function (url, i) {
      const imgSrc    = (window.CONFIG && CONFIG.img)    ? CONFIG.img(url, 'card')               : url;
      const imgSrcset = (window.CONFIG && CONFIG.srcset) ? CONFIG.srcset(url, 'card', 'card_2x') : '';
      const isCover   = i === 0;
      const imgAttrs  = isCover
        ? ('src="' + escAttr(imgSrc) + '"' +
           (imgSrcset ? ' srcset="' + escAttr(imgSrcset) + '"' : '') +
           ' loading="' + (isPriority ? 'eager' : 'lazy') + '"' +
           (isPriority ? ' fetchpriority="high"' : ''))
        : ('data-src="' + escAttr(imgSrc) + '"' +
           (imgSrcset ? ' data-srcset="' + escAttr(imgSrcset) + '"' : '') +
           ' loading="lazy"');
      return (
        '<div class="property-card-slide">' +
          '<img ' + imgAttrs +
          ' alt="' + escAttr(fullAddr || titleRaw) + ' photo ' + (i + 1) + '"' +
          ' sizes="' + escAttr(imgSizes) + '"' +
          ' data-cp-prop-img="1"' +
          ' referrerpolicy="no-referrer"' +
          ' decoding="async">' +
        '</div>'
      );
    }).join('');

    // ── Specs row — compact Zillow/Redfin style (no icon clutter) ─
    var specParts = [];
    if (p.bedrooms != null) {
      specParts.push(p.bedrooms === 0 ? '<strong>Studio</strong>' : ('<strong>' + esc(p.bedrooms) + '</strong> bd'));
    }
    if (p.bathrooms) {
      specParts.push('<strong>' + esc(p.bathrooms) + '</strong> ba');
    }
    if (p.square_footage) {
      var roundedSqft = Math.round(Number(p.square_footage) / 25) * 25;
      specParts.push('<strong>~' + roundedSqft.toLocaleString() + '</strong> sqft');
    }
    var specsHtml = specParts.join('<span class="property-card-spec-sep">·</span>');

    // ── Badge — featured only (private placement badges disabled) ──
    var badge = p.featured
      ? '<div class="property-card-badge badge-featured">Featured</div>'
      : '';

    var tourChipHtml = p.virtual_tour_url
      ? '<div class="property-card-tour-chip">3D Tour</div>'
      : '';

    // ── Human-friendly property type label ────────────────────
    var _TYPE_MAP = {
      SINGLE_FAMILY: 'Single Family',
      DUPLEX: 'Duplex',
      TOWNHOUSE: 'Townhouse',
      APARTMENT: 'Apartment',
      CONDO: 'Condo',
      CONDOS: 'Condo',
      MOBILE_HOME: 'Manufactured',
      MULTI_FAMILY: 'Multi-Family'
    };
    var rawTypeKey = String(p.property_type || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
    var typeLabel = _TYPE_MAP[rawTypeKey] || '';

    // ── Dots (≤6 photos) OR count (>6 photos) — never both ───
    var dotsHtml = '';
    var photoCountHtml = '';
    if (photos.length > 1) {
      if (photos.length <= 6) {
        var dotItems = photos.map(function (_, i) {
          return '<button class="property-card-dot' + (i === 0 ? ' active' : '') + '" type="button" data-idx="' + i + '" aria-pressed="' + (i === 0 ? 'true' : 'false') + '" aria-label="View photo ' + (i + 1) + '"></button>';
        }).join('');
        dotsHtml = '<div class="property-card-dots" role="tablist">' + dotItems + '</div>';
      } else {
        photoCountHtml = '<div class="property-card-photo-count"><i class="fas fa-camera" aria-hidden="true"></i> ' + photos.length + '</div>';
      }
    }

    // ── Price ─────────────────────────────────────────────────
    var rentHtml = fmtRent(p.monthly_rent);
    var rentUnit = Number(p.monthly_rent) > 0 ? '<span class="property-card-price-unit">/mo</span>' : '';

    // ── Optional single-line highlight (when explicitly set) ──
    var highlightHtml = '';
    var hl = String(p.benefit_summary || (p.move_in_special_config && p.move_in_special_config.label) || '').trim();
    if (hl) {
      if (hl.length > 68) hl = hl.slice(0, 65).trim() + '…';
      highlightHtml = '<div class="property-card-highlight">' + esc(hl) + '</div>';
    }

    // ── Address line (always complete standardized address) ──
    var addrDisplay = esc(fullAddr || titleRaw);

    return (
      '<article class="property-card" id="card-' + id + '" data-id="' + id + '"' + (p.featured ? ' data-featured="1"' : '') + '>' +

        // ── Image block ────────────────────────────────────────
        '<div class="property-card-img">' +
          '<div class="property-card-slides">' + slidesHtml + '</div>' +
          badge +
          tourChipHtml +
          dotsHtml +
          photoCountHtml +
          '<div class="property-card-actions">' +
            '<button class="property-card-save" type="button" data-id="' + id + '" aria-label="Save property">' +
              '<i class="far fa-heart" aria-hidden="true"></i>' +
            '</button>' +
          '</div>' +
          (photos.length > 1
            ? '<button class="property-card-arrow property-card-arrow--prev" type="button" aria-label="Previous photo"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>' +
              '<button class="property-card-arrow property-card-arrow--next" type="button" aria-label="Next photo"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>'
            : '') +
        '</div>' +

        // ── Body — standard Zillow/Redfin scanning order ───────
        '<a href="' + escAttr(propUrl) + '" class="property-card-body" aria-label="' + escAttr(fullAddr || titleRaw) + '">' +
          '<div class="property-card-price-row">' +
            '<div class="property-card-price">' + rentHtml + rentUnit + '</div>' +
            (typeLabel ? '<span class="property-card-type">' + esc(typeLabel) + '</span>' : '') +
          '</div>' +
          (specsHtml ? '<div class="property-card-specs">' + specsHtml + '</div>' : '') +
          '<div class="property-card-addr">' + addrDisplay + '</div>' +
          highlightHtml +
        '</a>' +

      '</article>'
    );
  }

  // ── Carousel initialiser ────────────────────────────────────
  function initCardCarousel(card) {
    var slides = card.querySelector('.property-card-slides');
    if (!slides) return;

    var total = card.querySelectorAll('.property-card-slide').length;
    if (total < 2) return;

    var idx = 0;
    var dots = Array.prototype.slice.call(card.querySelectorAll('.property-card-dot'));

    function goTo(n) {
      idx = (n + total) % total;
      slides.style.transform = 'translateX(-' + (idx * 100) + '%)';
      var activeSlide = slides.children[idx];
      if (activeSlide) hydrateSlideImg(activeSlide.querySelector('img'));
      var isSlow = window.CP && window.CP.Net && window.CP.Net.isSlow && window.CP.Net.isSlow();
      if (!isSlow) {
        var nextSlide = slides.children[(idx + 1) % total];
        if (nextSlide) hydrateSlideImg(nextSlide.querySelector('img'));
      }
      dots.forEach(function (dot, i) {
        var active = i === idx;
        dot.classList.toggle('active', active);
        dot.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    dots.forEach(function (dot) {
      dot.addEventListener('click', function (e) { e.stopPropagation(); goTo(parseInt(this.dataset.idx, 10)); });
    });

    var touchX = 0;
    slides.addEventListener('touchstart', function (e) { touchX = e.touches[0].clientX; }, { passive: true });
    slides.addEventListener('touchend', function (e) {
      var diff = touchX - e.changedTouches[0].clientX;
      if (Math.abs(diff) > 40) goTo(idx + (diff > 0 ? 1 : -1));
    }, { passive: true });

    var prevBtn = card.querySelector('.property-card-arrow--prev');
    var nextBtn = card.querySelector('.property-card-arrow--next');
    if (prevBtn) prevBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(idx - 1); });
    if (nextBtn) nextBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(idx + 1); });

    function onKeyDown(e) {
      if (e.key === 'ArrowLeft')  { e.preventDefault(); goTo(idx - 1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); goTo(idx + 1); }
    }
    card.setAttribute('tabindex', card.getAttribute('tabindex') || '0');
    card.addEventListener('focus', function () { document.addEventListener('keydown', onKeyDown); });
    card.addEventListener('blur', function (e) {
      if (!card.contains(e.relatedTarget)) { document.removeEventListener('keydown', onKeyDown); }
    });
  }

  // ── Expose globally ─────────────────────────────────────────
  window.buildPropertyCard = buildPropertyCard;
  window.initCardCarousel  = initCardCarousel;
  window.hydrateCardSlide  = hydrateSlideImg;

})();
