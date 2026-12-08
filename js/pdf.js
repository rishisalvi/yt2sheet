// pdf.js — renders ABC to vector SVG (one per system) and paginates into a PDF with jsPDF + svg2pdf.
const PAGE = { letter: [612, 792], a4: [595.28, 841.89], legal: [612, 1008], a3: [841.89, 1190.55] };

export async function makePdf(abc, o) {
  const { jsPDF } = window.jspdf;
  const landscape = o.orientation === 'landscape';
  const doc = new jsPDF({ unit: 'pt', format: o.page, orientation: o.orientation });
  let [W, H] = PAGE[o.page] || PAGE.letter;
  if (landscape) [W, H] = [H, W];
  const m = (o.marginMm * 72) / 25.4;
  const cw = W - 2 * m;
  const footer = o.pageNumbers || o.footer ? 18 : 0;

  // ~0.62 pt per abcjs px gives a standard ~7 mm staff at size 1.0
  const pxWidth = Math.round(cw / (0.62 * o.staffSize));
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:-20000px;top:0;width:${pxWidth + 50}px;color:#000`;
  document.body.appendChild(host);
  try {
    window.ABCJS.renderAbc(host, abc, { oneSvgPerLine: true, staffwidth: pxWidth, paddingleft: 0, paddingright: 0, paddingtop: 0, paddingbottom: 0, add_classes: false });
    const svgs = [...host.querySelectorAll('svg')];
    if (!svgs.length) throw new Error('Nothing to print — the notation has errors.');

    let y = m;
    for (const svg of svgs) {
      for (const el of [svg, ...svg.querySelectorAll('*')]) {
        for (const a of ['fill', 'stroke']) if (el.getAttribute(a) === 'currentColor') el.setAttribute(a, '#000');
      }
      const vb = svg.viewBox?.baseVal;
      const sw = parseFloat(svg.getAttribute('width')) || vb?.width || pxWidth;
      const sh = parseFloat(svg.getAttribute('height')) || vb?.height || 100;
      const scale = cw / sw;
      const h = sh * scale;
      if (y + h > H - m - footer && y > m + 1) { doc.addPage(); y = m; }
      await doc.svg(svg, { x: m, y, width: cw, height: h });
      y += h + o.systemGap;
    }

    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      doc.setFont('times', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(90);
      if (o.pageNumbers) doc.text(`${i}${n > 1 ? ` / ${n}` : ''}`, W - m, H - m / 2, { align: 'right' });
      if (o.footer) doc.text(o.footer, m, H - m / 2);
    }
    return doc;
  } finally {
    host.remove();
  }
}
