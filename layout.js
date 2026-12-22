// web/layout.js
// Works out where images go on the paper (all sizes in millimetres) and builds the PDF.
// Used by index.html in the browser; also loaded by Node for testing.

(function (root) {
  'use strict';

  var PAPER_MM = {
    A4: [210, 297],
    A3: [297, 420],
    Letter: [215.9, 279.4],
    Legal: [215.9, 355.6]
  };

  // Fixed sizes customers can choose (width x height in mm, landscape for cards)
  var PRESETS = {
    id: { w: 85.6, h: 54 },     // Aadhaar / PAN / voter / licence card
    photo: { w: 35, h: 45 },    // passport photo
    a6: { w: 105, h: 148 },
    a5: { w: 148, h: 210 }
  };

  var MARGIN = 12;     // keep everything at least this far from the paper edge (printers can't print to the edge)
  var GAP = 8;         // space between images
  var FIT_MARGIN = 10; // margin used by "Fit to page"
  var MAX_IMAGES = 12;

  function paperSize(paper) {
    return PAPER_MM[paper] || PAPER_MM.A4;
  }

  // Where does the picture go inside its box, and which part of it is shown?
  // 'contain' = whole picture visible (nothing cropped). 'fill' = box fully covered (edges may be cropped).
  function placeImage(item, cell, imageFit) {
    var iw = item.w, ih = item.h;
    if (imageFit === 'fill') {
      var s = Math.max(cell.w / iw, cell.h / ih);
      var fx = cell.w / (iw * s), fy = cell.h / (ih * s);
      return {
        draw: { x: cell.x, y: cell.y, w: cell.w, h: cell.h },
        crop: { sx: (1 - fx) / 2, sy: (1 - fy) / 2, sw: fx, sh: fy }
      };
    }
    var k = Math.min(cell.w / iw, cell.h / ih);
    var dw = iw * k, dh = ih * k;
    return {
      draw: { x: cell.x + (cell.w - dw) / 2, y: cell.y + (cell.h - dh) / 2, w: dw, h: dh },
      crop: { sx: 0, sy: 0, sw: 1, sh: 1 }
    };
  }

  // items: [{w, h}] natural pixel sizes of each image
  // opts: { paper, mode: 'fit'|'combine', preset: 'equal'|'id'|'photo'|'a6'|'a5'|'custom',
  //         customW, customH, imageFit: 'contain'|'fill' }
  // returns { pageW, pageH, pages: [[{index, cell, draw, crop}]], warnings: [] }
  function computeLayout(items, opts) {
    opts = opts || {};
    var size = paperSize(opts.paper);
    var pageW = size[0], pageH = size[1];
    var warnings = [];
    var pages = [];
    var result = { pageW: pageW, pageH: pageH, pages: pages, warnings: warnings };
    if (!items.length) return result;

    // --- Fit to page: every image on its own page, whole picture visible ---
    if (opts.mode !== 'combine') {
      items.forEach(function (it, i) {
        var cell = { x: FIT_MARGIN, y: FIT_MARGIN, w: pageW - 2 * FIT_MARGIN, h: pageH - 2 * FIT_MARGIN };
        var p = placeImage(it, cell, 'contain');
        pages.push([{ index: i, cell: cell, draw: p.draw, crop: p.crop }]);
      });
      return result;
    }

    var imageFit = opts.imageFit === 'fill' ? 'fill' : 'contain';
    var usableW = pageW - 2 * MARGIN, usableH = pageH - 2 * MARGIN;

    // --- Split the page equally ---
    if (opts.preset === 'equal') {
      var n = Math.min(items.length, 6);
      var grid = n <= 1 ? [1, 1] : n === 2 ? [1, 2] : n <= 4 ? [2, 2] : [2, 3];
      var cols = grid[0], rows = grid[1];
      var cw = (usableW - GAP * (cols - 1)) / cols;
      var ch = (usableH - GAP * (rows - 1)) / rows;
      var per = cols * rows;
      items.forEach(function (it, i) {
        var pi = Math.floor(i / per), k = i % per;
        var r = Math.floor(k / cols), c = k % cols;
        if (!pages[pi]) pages[pi] = [];
        var cell = { x: MARGIN + c * (cw + GAP), y: MARGIN + r * (ch + GAP), w: cw, h: ch };
        var p = placeImage(it, cell, imageFit);
        pages[pi].push({ index: i, cell: cell, draw: p.draw, crop: p.crop });
      });
      return result;
    }

    // --- Fixed size boxes (ID card, passport photo, A6, A5 or custom mm) ---
    var isCustom = opts.preset === 'custom';
    var base = isCustom
      ? { w: Math.max(10, Number(opts.customW) || 85.6), h: Math.max(10, Number(opts.customH) || 54) }
      : (PRESETS[opts.preset] || PRESETS.id);

    var shrunk = false;
    var sized = items.map(function (it, i) {
      var w = base.w, h = base.h;
      // For ready-made sizes, turn the box to match the picture (a tall photo gets a tall box)
      if (!isCustom && w !== h) {
        var imgLandscape = it.w >= it.h, boxLandscape = w >= h;
        if (imgLandscape !== boxLandscape) { var t = w; w = h; h = t; }
      }
      if (w > usableW || h > usableH) {
        var s = Math.min(usableW / w, usableH / h);
        w *= s; h *= s; shrunk = true;
      }
      return { it: it, i: i, w: w, h: h };
    });
    if (shrunk) warnings.push('That size is bigger than the paper, so it was reduced to fit.');

    // Fill rows left to right, start a new row when the next box doesn't fit
    var rowsList = [];
    var row = { cells: [], w: 0, h: 0 };
    rowsList.push(row);
    sized.forEach(function (s) {
      if (row.cells.length && row.w + GAP + s.w > usableW + 0.001) {
        row = { cells: [], w: 0, h: 0 };
        rowsList.push(row);
      }
      row.w += (row.cells.length ? GAP : 0) + s.w;
      row.cells.push(s);
      row.h = Math.max(row.h, s.h);
    });

    var pageIdx = 0, y = MARGIN;
    pages[0] = [];
    rowsList.forEach(function (r) {
      if (y > MARGIN && y + r.h > pageH - MARGIN + 0.001) {
        pageIdx++;
        pages[pageIdx] = [];
        y = MARGIN;
      }
      var x = (pageW - r.w) / 2; // centre each row left-to-right
      r.cells.forEach(function (s) {
        var cell = { x: x, y: y, w: s.w, h: s.h };
        var p = placeImage(s.it, cell, imageFit);
        pages[pageIdx].push({ index: s.i, cell: cell, draw: p.draw, crop: p.crop });
        x += s.w + GAP;
      });
      y += r.h + GAP;
    });
    return result;
  }

  // How many pixels each picture needs at a given quality (dpi). Never bigger than the original.
  function renderSpecs(layout, items, dpi) {
    var specs = [];
    layout.pages.forEach(function (page) {
      page.forEach(function (pl) {
        var it = items[pl.index];
        var tw = pl.draw.w / 25.4 * dpi, th = pl.draw.h / 25.4 * dpi;
        var srcW = it.w * pl.crop.sw, srcH = it.h * pl.crop.sh;
        var f = Math.min(1, srcW / tw, srcH / th, 3200 / tw, 3200 / th);
        specs.push({
          index: pl.index,
          wpx: Math.max(1, Math.round(tw * f)),
          hpx: Math.max(1, Math.round(th * f)),
          sx: pl.crop.sx * it.w, sy: pl.crop.sy * it.h, sw: srcW, sh: srcH
        });
      });
    });
    return specs;
  }

  // jpegs: { [imageIndex]: Uint8Array of JPEG bytes }
  async function buildPdf(PDFLib, layout, jpegs, opts) {
    opts = opts || {};
    var doc = await PDFLib.PDFDocument.create();
    var k = 72 / 25.4;
    var grey = PDFLib.rgb(0.6, 0.6, 0.6);
    for (var pi = 0; pi < layout.pages.length; pi++) {
      var page = doc.addPage([layout.pageW * k, layout.pageH * k]);
      var list = layout.pages[pi];
      for (var j = 0; j < list.length; j++) {
        var pl = list[j];
        var img = await doc.embedJpg(jpegs[pl.index]);
        var x = pl.draw.x * k, w = pl.draw.w * k, h = pl.draw.h * k;
        var y = layout.pageH * k - (pl.draw.y + pl.draw.h) * k;
        page.drawImage(img, { x: x, y: y, width: w, height: h });
        if (opts.cutLines) {
          page.drawRectangle({ x: x, y: y, width: w, height: h, borderColor: grey, borderWidth: 0.5 });
        }
      }
    }
    return doc.save();
  }

  var api = {
    PAPER_MM: PAPER_MM, PRESETS: PRESETS, MAX_IMAGES: MAX_IMAGES,
    computeLayout: computeLayout, renderSpecs: renderSpecs, buildPdf: buildPdf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QP = api;
})(typeof window !== 'undefined' ? window : globalThis);
