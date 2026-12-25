// One page of a PDF, comic or picture book as a canvas, about as wide as asked.
export async function pagePicture(doc, i, width, { upscale = false } = {}) {
  const c = document.createElement('canvas');
  if (doc.type === 'pdf') {
    const page = await doc.doc.getPage(i + 1);
    const vp = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
    return c;
  }
  const img = new Image();
  img.src = await doc.url(i);
  await img.decode();
  const k = upscale ? width / img.naturalWidth : Math.min(1, width / img.naturalWidth);
  c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return c;
}
