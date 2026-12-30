/**
 * cp-qr.js — Offline SVG QR code generator for browser sharing hubs.
 * Ported directly from supabase/functions/_shared/qr-code.ts (Project Nayuki MIT).
 * Zero external requests, zero tracking, zero dependencies.
 */
(function (global) {
  'use strict';

  var ECC = {
    L: { formatBits: 1 },
    M: { formatBits: 0 },
    Q: { formatBits: 3 },
    H: { formatBits: 2 },
  };

  var NUM_EC_CODEWORDS = {
    L: [-1, 7, 10, 15, 20, 26, 36, 40, 48, 60, 72, 80, 96, 104, 120, 132, 144, 168, 180, 196, 224, 224, 252, 270, 300, 312, 336, 360, 390, 420, 450, 480, 510, 540, 570, 570, 600, 630, 660, 720, 750],
    M: [-1, 10, 16, 26, 36, 48, 64, 72, 88, 110, 130, 150, 176, 198, 216, 240, 280, 308, 338, 364, 416, 442, 476, 504, 560, 588, 644, 700, 728, 784, 812, 868, 924, 980, 1036, 1064, 1120, 1204, 1260, 1316, 1372],
    Q: [-1, 13, 22, 36, 52, 72, 96, 108, 132, 160, 192, 224, 260, 288, 320, 360, 408, 448, 504, 546, 600, 644, 690, 750, 810, 870, 952, 1020, 1050, 1140, 1200, 1290, 1350, 1440, 1530, 1590, 1680, 1770, 1860, 1950, 2040],
    H: [-1, 17, 28, 44, 64, 88, 112, 130, 156, 192, 224, 264, 308, 352, 384, 432, 480, 532, 588, 650, 700, 750, 816, 900, 960, 1050, 1110, 1200, 1260, 1350, 1440, 1530, 1620, 1710, 1800, 1890, 1980, 2100, 2220, 2310, 2430],
  };

  var NUM_EC_BLOCKS = {
    L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25, 25],
    M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    Q: [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    H: [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  };

  function getNumRawDataModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var numAlign = Math.floor(ver / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) result -= 36;
    }
    return result;
  }

  function getNumDataCodewords(ver, ecc) {
    return Math.floor(getNumRawDataModules(ver) / 8) - NUM_EC_CODEWORDS[ecc][ver];
  }

  function rsMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xFF;
  }

  function rsDivisor(deg) {
    var res = new Array(deg).fill(0);
    res[deg - 1] = 1;
    var root = 1;
    for (var i = 0; i < deg; i++) {
      for (var j = 0; j < deg; j++) {
        res[j] = rsMul(res[j], root);
        if (j + 1 < deg) res[j] ^= res[j + 1];
      }
      root = rsMul(root, 0x02);
    }
    return res;
  }

  function rsRemainder(data, divisor) {
    var res = new Array(divisor.length).fill(0);
    for (var idx = 0; idx < data.length; idx++) {
      var factor = data[idx] ^ res.shift();
      res.push(0);
      for (var i = 0; i < divisor.length; i++) res[i] ^= rsMul(divisor[i], factor);
    }
    return res;
  }

  function formatWord(ecc, mask) {
    var data = (ECC[ecc].formatBits << 3) | mask;
    var rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    return (((data << 10) | rem) ^ 0x5412) & 0x7FFF;
  }

  function versionWord(ver) {
    var rem = ver;
    for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    return (ver << 12) | rem;
  }

  function alignmentPositions(ver) {
    if (ver === 1) return [];
    var n = Math.floor(ver / 7) + 2;
    var step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
    var out = [6];
    for (var p = ver * 4 + 10; out.length < n; p -= step) out.splice(1, 0, p);
    return out;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0xFF);
    return out;
  }

  function encode(text, ecc) {
    ecc = ecc || 'M';
    var data = utf8Bytes(String(text || ''));
    var ver = -1;
    for (var v = 1; v <= 40; v++) {
      var ccBits = v < 10 ? 8 : 16;
      if (4 + ccBits + data.length * 8 <= getNumDataCodewords(v, ecc) * 8) { ver = v; break; }
    }
    if (ver < 0) throw new RangeError('QR payload too long');

    var bits = [];
    var pushBits = function (val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0x4, 4);
    pushBits(data.length, ver < 10 ? 8 : 16);
    for (var d = 0; d < data.length; d++) pushBits(data[d], 8);

    var capBits = getNumDataCodewords(ver, ecc) * 8;
    pushBits(0, Math.min(4, capBits - bits.length));
    pushBits(0, (8 - (bits.length % 8)) % 8);
    for (var pad = 0xEC; bits.length < capBits; pad ^= 0xEC ^ 0x11) pushBits(pad, 8);

    var cw = new Array(bits.length >>> 3).fill(0);
    for (var b = 0; b < bits.length; b++) cw[b >>> 3] |= bits[b] << (7 - (b & 7));

    var numBlocks = NUM_EC_BLOCKS[ecc][ver];
    var blockEccLen = NUM_EC_CODEWORDS[ecc][ver] / numBlocks;
    var rawCw = Math.floor(getNumRawDataModules(ver) / 8);
    var numShort = numBlocks - (rawCw % numBlocks);
    var shortLen = Math.floor(rawCw / numBlocks);
    var div = rsDivisor(blockEccLen);
    var blocks = [];
    var k = 0;
    for (var bi = 0; bi < numBlocks; bi++) {
      var datLen = shortLen - blockEccLen + (bi < numShort ? 0 : 1);
      var dat = cw.slice(k, k + datLen);
      k += datLen;
      var rem = rsRemainder(dat, div);
      if (bi < numShort) dat.push(0);
      blocks.push(dat.concat(rem));
    }
    var all = [];
    for (var i = 0; i < blocks[0].length; i++) {
      for (var j = 0; j < blocks.length; j++) {
        if (i !== shortLen - blockEccLen || j >= numShort) all.push(blocks[j][i]);
      }
    }

    var size = ver * 4 + 17;
    var mods = Array.from({ length: size }, function () { return new Array(size).fill(false); });
    var isFunc = Array.from({ length: size }, function () { return new Array(size).fill(false); });
    var setF = function (x, y, dark) { mods[y][x] = dark; isFunc[y][x] = true; };

    var drawFinder = function (x0, y0) {
      for (var dy = -1; dy <= 7; dy++) {
        for (var dx = -1; dx <= 7; dx++) {
          var x = x0 + dx, y = y0 + dy;
          if (x < 0 || x >= size || y < 0 || y >= size) continue;
          var dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
          setF(x, y, (dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6) && dist !== 2 && dist !== 4);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(size - 7, 0);
    drawFinder(0, size - 7);
    for (var t = 0; t < size; t++) { setF(6, t, t % 2 === 0); setF(t, 6, t % 2 === 0); }

    var align = alignmentPositions(ver);
    for (var ai = 0; ai < align.length; ai++) {
      for (var aj = 0; aj < align.length; aj++) {
        if ((ai === 0 && aj === 0) || (ai === 0 && aj === align.length - 1) || (ai === align.length - 1 && aj === 0)) continue;
        for (var dy2 = -2; dy2 <= 2; dy2++) {
          for (var dx2 = -2; dx2 <= 2; dx2++) {
            setF(align[ai] + dx2, align[aj] + dy2, Math.max(Math.abs(dx2), Math.abs(dy2)) !== 1);
          }
        }
      }
    }

    var drawFmt = function (mask) {
      var fb = formatWord(ecc, mask);
      for (var fi = 0; fi <= 5; fi++) setF(8, fi, ((fb >>> fi) & 1) !== 0);
      setF(8, 7, ((fb >>> 6) & 1) !== 0);
      setF(8, 8, ((fb >>> 7) & 1) !== 0);
      setF(7, 8, ((fb >>> 8) & 1) !== 0);
      for (var fi2 = 9; fi2 < 15; fi2++) setF(14 - fi2, 8, ((fb >>> fi2) & 1) !== 0);
      for (var fi3 = 0; fi3 < 8; fi3++) setF(size - 1 - fi3, 8, ((fb >>> fi3) & 1) !== 0);
      for (var fi4 = 8; fi4 < 15; fi4++) setF(8, size - 15 + fi4, ((fb >>> fi4) & 1) !== 0);
      setF(8, size - 8, true);
    };
    drawFmt(0);
    if (ver >= 7) {
      var vb = versionWord(ver);
      for (var vi = 0; vi < 18; vi++) {
        var dark = ((vb >>> vi) & 1) !== 0;
        var a = size - 11 + (vi % 3), c = Math.floor(vi / 3);
        setF(a, c, dark);
        setF(c, a, dark);
      }
    }

    var bitIdx = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var col = 0; col < 2; col++) {
          var xx = right - col;
          var yy = (((right + 1) & 2) === 0) ? (size - 1 - vert) : vert;
          if (!isFunc[yy][xx] && bitIdx < all.length * 8) {
            mods[yy][xx] = ((all[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
            bitIdx++;
          }
        }
      }
    }

    var applyMask = function (mask) {
      for (var y = 0; y < size; y++) {
        for (var x = 0; x < size; x++) {
          if (isFunc[y][x]) continue;
          var inv = false;
          if (mask === 0) inv = (x + y) % 2 === 0;
          else if (mask === 1) inv = y % 2 === 0;
          else if (mask === 2) inv = x % 3 === 0;
          else if (mask === 3) inv = (x + y) % 3 === 0;
          else if (mask === 4) inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
          else if (mask === 5) inv = (x * y) % 2 + (x * y) % 3 === 0;
          else if (mask === 6) inv = ((x * y) % 2 + (x * y) % 3) % 2 === 0;
          else inv = ((x + y) % 2 + (x * y) % 3) % 2 === 0;
          if (inv) mods[y][x] = !mods[y][x];
        }
      }
    };

    var penalty = function () {
      var res = 0;
      for (var y = 0; y < size; y++) {
        var rc = false, rx = 0;
        for (var x = 0; x < size; x++) {
          if (mods[y][x] === rc) { rx++; if (rx === 5) res += 3; else if (rx > 5) res++; }
          else { rc = mods[y][x]; rx = 1; }
        }
      }
      for (var x2 = 0; x2 < size; x2++) {
        var rc2 = false, ry = 0;
        for (var y2 = 0; y2 < size; y2++) {
          if (mods[y2][x2] === rc2) { ry++; if (ry === 5) res += 3; else if (ry > 5) res++; }
          else { rc2 = mods[y2][x2]; ry = 1; }
        }
      }
      for (var y3 = 0; y3 < size - 1; y3++) {
        for (var x3 = 0; x3 < size - 1; x3++) {
          var col = mods[y3][x3];
          if (col === mods[y3][x3 + 1] && col === mods[y3 + 1][x3] && col === mods[y3 + 1][x3 + 1]) res += 3;
        }
      }
      var darkCount = 0;
      for (var y4 = 0; y4 < size; y4++) for (var x4 = 0; x4 < size; x4++) if (mods[y4][x4]) darkCount++;
      res += Math.abs(Math.floor(Math.abs(darkCount * 20 - size * size * 10) / (size * size)) - 1) * 10;
      return res;
    };

    var bestMask = 0, bestScore = Infinity;
    for (var m = 0; m < 8; m++) {
      applyMask(m);
      drawFmt(m);
      var sc = penalty();
      if (sc < bestScore) { bestScore = sc; bestMask = m; }
      applyMask(m);
    }
    applyMask(bestMask);
    drawFmt(bestMask);
    return { size: size, modules: mods, version: ver };
  }

  function toSvg(text, opts) {
    opts = opts || {};
    var margin = opts.margin != null ? opts.margin : 3;
    var pxSize = opts.size || 168;
    var dark = opts.dark || '#0f172a';
    var light = opts.light || '#ffffff';
    var qr = encode(text, opts.ecc || 'M');
    var dim = qr.size + margin * 2;
    var path = [];
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) path.push('M' + (x + margin) + ',' + (y + margin) + 'h1v1h-1z');
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '" width="' + pxSize + '" height="' + pxSize + '" role="img" aria-label="QR code" shape-rendering="crispEdges">'
      + '<rect width="100%" height="100%" fill="' + light + '"/>'
      + '<path d="' + path.join('') + '" fill="' + dark + '"/></svg>';
  }

  function render(el, text, opts) {
    if (!el) return;
    el.innerHTML = toSvg(text, opts);
  }

  global.CPQR = { encode: encode, toSvg: toSvg, render: render };
})(typeof window !== 'undefined' ? window : globalThis);
