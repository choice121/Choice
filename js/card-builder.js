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
  // P2-D: Wrap $ in branded span so it renders in brand blue.
  function fmtRent(v) {
    const n = Number(v);
    if (!n || n <= 0) return 'Contact';
    return '<span class="property-card-price-dollar">$</span>' + n.toLocaleString();
  }

  // ── Listed date label ────────────────────────────────────────
  // Prefer the original listing date from the source site when it exists.
  // Only fall back to the import date if the source listing date is missing,
  // so public cards do not misrepresent an older listing as newly listed.
  function listedDateLabel(listedAt, importedAt) {
    return null;
  }

  // ── Unified card builder ────────────────────────────────────
  /**
   * Build a property card HTML string.
   *
   * @param {Object} p     - property row from Supabase (with landlords join)
   * @param {Object} opts
   *   opts.imgSizes  {string}  - responsive sizes attr (default covers up to 4-col grid)
   */
  function buildPropertyCard(p, opts) {
    opts = opts || {};
    const imgSizes = opts.imgSizes ||
      '(max-width: 399px) calc(100vw - 32px), (max-width: 899px) calc(50vw - 28px), (max-width: 1319px) calc(33vw - 32px), calc(25vw - 32px)';

    const rawPhotos = (p.photo_urls && p.photo_urls.length) ? p.photo_urls : ['/assets/placeholder-property.jpg'];
    // TEMPORARY DIRECTIVE: Image reordering is disabled.
    // All images must be ordered exactly as they came from the original source.
    // The interior-first reordering logic below is preserved but disabled until further notice.
    var photos = rawPhotos;
    const PHOTO_REORDERING_ENABLED = false;
    if (PHOTO_REORDERING_ENABLED && rawPhotos.length >= 3) {
      var reordered = rawPhotos.slice();
      var exterior = reordered.shift();
      var insertIdx = Math.min(3, reordered.length);
      reordered.splice(insertIdx, 0, exterior);
      photos = reordered;
    }
    const title  = esc(p.title || 'Rental property');
    const rawId  = p.id;
    const id     = esc(p.id);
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

    // ── Image slides ──────────────────────────────────────────
    const slidesHtml = photos.map(function (url, i) {
      const imgSrc    = (window.CONFIG && CONFIG.img)    ? CONFIG.img(url, 'card')               : url;
      const imgSrcset = (window.CONFIG && CONFIG.srcset) ? CONFIG.srcset(url, 'card', 'card_2x') : '';
      const lqip      = (window.CP && window.CP.UI && window.CP.UI.lqipUrl) ? window.CP.UI.lqipUrl(url) : '';
      const lqipStyle = lqip ? ' style="background-image:url(\'' + escAttr(lqip) + '\');background-size:cover;background-position:center"' : '';
      return (
        '<div class="property-card-slide"' + lqipStyle + '>' +
          '<img src="' + escAttr(imgSrc) + '"' +
          (imgSrcset ? ' srcset="' + escAttr(imgSrcset) + '"' : '') +
          ' alt="' + title + ' photo ' + (i + 1) + '"' +
          ' sizes="' + imgSizes + '"' +
          ' loading="' + (i === 0 ? 'eager' : 'lazy') + '"' +
          (i === 0 ? ' fetchpriority="high"' : '') +
          ' data-cp-prop-img="1"' +
          ' referrerpolicy="no-referrer"' +
          ' decoding="async">' +
        '</div>'
      );
    }).join('');

    // ── Specs row — beds + baths + sqft (sqft is rounded to ~25 increments) ─
    var specParts = [];
    if (p.bedrooms != null) specParts.push('<span class="property-card-spec-item"><i class="fas fa-bed"></i>' + (p.bedrooms === 0 ? 'Studio' : p.bedrooms + ' Bed' + (Number(p.bedrooms) === 1 ? '' : 's')) + '</span>');
    if (p.bathrooms)        specParts.push('<span class="property-card-spec-item"><i class="fas fa-bath"></i>' + p.bathrooms + ' Bath' + (Number(p.bathrooms) === 1 ? '' : 's') + '</span>');
    if (p.square_footage) {
      var roundedSqft = Math.round(Number(p.square_footage) / 25) * 25;
      specParts.push('<span class="property-card-spec-item"><i class="fas fa-ruler-combined"></i>~' + roundedSqft.toLocaleString() + ' sqft</span>');
    }
    var specsHtml = specParts.map(function (s, i) {
      return i === 0 ? s : '<span class="property-card-spec-sep">·</span>' + s;
    }).join('');

    // ── Quick lifestyle cues (subtle, only when data exists) ──
    var cueParts = [];
    if (p.laundry_type) {
      var lTxt = String(p.laundry_type).trim();
      var shortLaundry = /in[- ]?unit|included|washer.*dryer/i.test(lTxt) ? 'W/D' : (/hookup/i.test(lTxt) ? 'W/D Hookup' : 'Laundry');
      cueParts.push('<span class="property-card-spec-item" title="' + escAttr('Laundry: ' + lTxt) + '"><i class="fas fa-shirt"></i>' + esc(shortLaundry) + '</span>');
    }
    if (p.parking || (p.garage_spaces && Number(p.garage_spaces) > 0)) {
      var pTxt = p.garage_spaces && Number(p.garage_spaces) > 0 ? (p.garage_spaces + '-Car Garage') : String(p.parking).trim();
      if (pTxt.length > 18) pTxt = 'Parking';
      cueParts.push('<span class="property-card-spec-item" title="' + escAttr('Parking: ' + (p.parking || pTxt)) + '"><i class="fas fa-car"></i>' + esc(pTxt) + '</span>');
    }
    if (p.has_central_air === true || /central/i.test(String(p.cooling_type || ''))) {
      cueParts.push('<span class="property-card-spec-item" title="Central Air Conditioning"><i class="fas fa-snowflake"></i>Central A/C</span>');
    }
    var cuesHtml = cueParts.length
      ? '<div class="property-card-specs" style="opacity:.86;font-size:.78rem;margin-top:4px">' + cueParts.slice(0, 3).map(function (c, i) {
          return i === 0 ? c : '<span class="property-card-spec-sep">·</span>' + c;
        }).join('') + '</div>'
      : '';

    // ── Badge — priority: featured only (Private placement badges completely disabled) ──
    var badge = '';
    if (p.featured) {
      badge = '<div class="property-card-badge badge-featured"><i class="fas fa-star"></i> Featured</div>';
    }

    var tourChipHtml = p.virtual_tour_url
      ? '<div class="property-card-tour-chip"><i class="fas fa-cube"></i> 3D Tour</div>'
      : '';

    var listedLabel = listedDateLabel(p.listed_at, p.imported_at || p.created_at);

    // ── Human-friendly property type label ────────────────────
    var _TYPE_MAP = {
      SINGLE_FAMILY: 'Single Family',
      DUPLEX: 'Duplex',
      TOWNHOUSE: 'Townhouse',
      APARTMENT: 'Apartment',
      CONDO: 'Condo',
      CONDOS: 'Condo',
      MOBILE_HOME: 'Manufactured Home',
      MULTI_FAMILY: 'Multi-Family'
    };
    var rawTypeKey = String(p.property_type || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
    var typeLabel = _TYPE_MAP[rawTypeKey] || '';

    // ── P2-B: Dots (≤6 photos) OR count pill (>6 photos) — never both ──
    var dotsHtml = '';
    var photoCountHtml = '';
    if (photos.length > 1) {
      if (photos.length <= 6) {
        var dotItems = photos.map(function(_, i) {
          return '<button class="property-card-dot' + (i === 0 ? ' active' : '') + '" type="button" data-idx="' + i + '" aria-pressed="' + (i === 0 ? 'true' : 'false') + '" aria-label="View photo ' + (i + 1) + '"></button>';
        }).join('');
        dotsHtml = '<div class="property-card-dots" role="tablist">' + dotItems + '</div>';
      } else {
        photoCountHtml = '<div class="property-card-photo-count"><i class="fas fa-camera"></i> ' + photos.length + '</div>';
      }
    }

    // ── Headline & Address (avoid stacking duplicate address twice) ──
    var streetAddr = p.address ? (p.address + (p.unit_number ? ' ' + p.unit_number : '')) : '';
    var cityStateZip = [([p.city, p.state].filter(Boolean).join(', ')), p.zip || ''].filter(Boolean).join(' ');
    var rawTitleStr = String(p.title || '').trim();
    var titleIsAddress = Boolean(streetAddr) && rawTitleStr.toLowerCase().indexOf(streetAddr.toLowerCase().split(',')[0].trim()) !== -1;
    var headlineText = esc(titleIsAddress ? streetAddr : (rawTitleStr || streetAddr || 'Rental property'));
    var subtitleLine = titleIsAddress
      ? esc([p.neighborhood || '', cityStateZip].filter(Boolean).join(' · '))
      : esc([streetAddr, p.city, p.state].filter(Boolean).join(', '));
    var showFooterCity = !titleIsAddress && p.city && p.state;

    // ── Price ─────────────────────────────────────────────────
    var rentHtml = fmtRent(p.monthly_rent);
    var rentUnit = Number(p.monthly_rent) > 0 ? '<span class="property-card-price-unit">/mo</span>' : '';

    return (
      '<article class="property-card" id="card-' + id + '" data-id="' + id + '"' + (p.featured ? ' data-featured="1"' : '') + '>' +

        // ── Image block ────────────────────────────────────────
        '<div class="property-card-img">' +
          '<div class="property-card-slides">' + slidesHtml + '</div>' +
          // Featured / verified badge — top-left (self-positioned via .property-card-badge)
          badge +
          // 3D Tour badge
          tourChipHtml +
          // Carousel position indicators — bottom-center
          dotsHtml +
          // Photo count — bottom-right (only when >6 photos)
          photoCountHtml +
          // Save heart — top-right, sole action on the photo
          '<div class="property-card-actions">' +
            '<button class="property-card-save" type="button" data-id="' + id + '" aria-label="Save property">' +
              '<i class="far fa-heart"></i>' +
            '</button>' +
          '</div>' +
          // Carousel arrows — desktop only (hidden on touch via CSS)
          (photos.length > 1
            ? '<button class="property-card-arrow property-card-arrow--prev" type="button" aria-label="Previous photo"><i class="fas fa-chevron-left"></i></button>' +
              '<button class="property-card-arrow property-card-arrow--next" type="button" aria-label="Next photo"><i class="fas fa-chevron-right"></i></button>'
            : '') +
        '</div>' +

        // ── Body — full-width link for click-through ───────────
        '<a href="' + escAttr(propUrl) + '" class="property-card-body" aria-label="' + title + '">' +
          // 1. Headline (street address when title is address, avoiding duplicate address lines)
          '<div class="property-card-title">' + headlineText + '</div>' +
          // 2. Subtitle (City, State ZIP or neighborhood — never repeating street address)
          (subtitleLine
            ? '<div class="property-card-addr">' +
                '<i class="fas fa-location-dot"></i>' + subtitleLine +
                (listedLabel ? '<span class="property-card-addr-sep">·</span><span class="property-card-listed-date">' + listedLabel + '</span>' : '') +
              '</div>'
            : '') +
          // 3. Specs — beds + baths + sqft + subtle system cues
          (specsHtml ? '<div class="property-card-specs">' + specsHtml + '</div>' : '') +
          cuesHtml +
          (function () {
            var hl = p.benefit_summary || (p.move_in_special_config && p.move_in_special_config.label) || '';
            hl = String(hl || '').trim();
            if (!hl) return '';
            if (hl.length > 68) hl = hl.slice(0, 65).trim() + '…';
            return '<div style="margin-top:5px;font-size:.76rem;font-weight:600;color:#047857;line-height:1.3;display:flex;align-items:center;gap:5px"><i class="fas fa-check-circle" style="font-size:.7rem;flex-shrink:0"></i><span>' + esc(hl) + '</span></div>';
          })() +
          // 4. Footer — price pinned to bottom + property type or city badge
          '<div class="property-card-footer">' +
            '<div class="property-card-price">' + rentHtml + rentUnit + '</div>' +
            (typeLabel
              ? '<span class="prop-city-badge" style="letter-spacing:.01em">' + esc(typeLabel) + '</span>'
              : (showFooterCity
                  ? '<span class="prop-city-badge" title="' + esc(p.city) + ', ' + esc(p.state) + '" aria-label="Location: ' + esc(p.city) + ', ' + esc(p.state) + '">' +
                      '<i class="fas fa-location-dot"></i> ' + esc(p.city) + ', ' + esc(p.state) +
                    '</span>'
                  : '')) +
          '</div>' +
        '</a>' +

      '</article>'
    );
  }

  // ── Carousel initialiser ────────────────────────────────────
  /**
   * Attach carousel touch-swipe and keyboard behaviour to a card element.
   * Nav arrows removed — navigation via swipe (touch) and arrow keys (keyboard).
   */
  function initCardCarousel(card) {
    var slides = card.querySelector('.property-card-slides');
    if (!slides) return;

    var total = card.querySelectorAll('.property-card-slide').length;
    if (total < 2) return;

    var idx  = 0;
    var dots = Array.prototype.slice.call(card.querySelectorAll('.property-card-dot'));

    function goTo(n) {
      idx = (n + total) % total;
      slides.style.transform = 'translateX(-' + (idx * 100) + '%)';
      var activeSlide = slides.children[idx];
      if (activeSlide) {
        var activeImg = activeSlide.querySelector('img');
        if (activeImg && activeImg.loading === 'lazy') activeImg.loading = 'eager';
      }
      var isSlow = window.CP && window.CP.Net && window.CP.Net.isSlow && window.CP.Net.isSlow();
      if (!isSlow) {
        var nextSlide = slides.children[(idx + 1) % total];
        if (nextSlide) {
          var nextImg = nextSlide.querySelector('img');
          if (nextImg && nextImg.loading === 'lazy') nextImg.loading = 'eager';
        }
      }
      // P2-B: Update active dot (buttons are focusable + clickable)
      dots.forEach(function(dot, i) {
        var active = i === idx;
        dot.classList.toggle('active', active);
        dot.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    // Click handlers for dots
    dots.forEach(function(dot) {
      dot.addEventListener('click', function (e) { e.stopPropagation(); goTo(parseInt(this.dataset.idx, 10)); });
    });

    // Touch swipe
    var touchX = 0;
    slides.addEventListener('touchstart', function (e) { touchX = e.touches[0].clientX; }, { passive: true });
    slides.addEventListener('touchend', function (e) {
      var diff = touchX - e.changedTouches[0].clientX;
      if (Math.abs(diff) > 40) goTo(idx + (diff > 0 ? 1 : -1));
    }, { passive: true });

    // Desktop arrow buttons
    var prevBtn = card.querySelector('.property-card-arrow--prev');
    var nextBtn = card.querySelector('.property-card-arrow--next');
    if (prevBtn) prevBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(idx - 1); });
    if (nextBtn) nextBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(idx + 1); });

    // P3-B: Keyboard navigation — ArrowLeft/ArrowRight when card has focus
    function onKeyDown(e) {
      if (e.key === 'ArrowLeft')  { e.preventDefault(); goTo(idx - 1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); goTo(idx + 1); }
    }
    card.setAttribute('tabindex', card.getAttribute('tabindex') || '0');
    card.addEventListener('focus',  function () { document.addEventListener('keydown', onKeyDown); });
    card.addEventListener('blur',   function (e) {
      if (!card.contains(e.relatedTarget)) { document.removeEventListener('keydown', onKeyDown); }
    });
  }

  // ── Expose globally ─────────────────────────────────────────
  window.buildPropertyCard = buildPropertyCard;
  window.initCardCarousel  = initCardCarousel;

})();
