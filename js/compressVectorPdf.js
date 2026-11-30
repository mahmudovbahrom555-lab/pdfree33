// SPDX-License-Identifier: AGPL-3.0-only

const ligatures = new Map([['\ufb00','ff'],['\ufb01','fi'],['\ufb02','fl'],['\ufb03','ffi'],['\ufb04','ffl'],['\ufb05','st'],['\ufb06','st']]);
const normalizeText = text => text.normalize('NFC').replace(/[\ufb00-\ufb06]/g, x => ligatures.get(x)).replace(/\s+/g, '');
const sameRect = (a,b) => a.length === b.length && a.every((value,i)=>value === b[i]);

function validMaster(master) {
  const trailer=master.getTrailer(),root=trailer.get('Root');
  try {
    if (!trailer.get('Encrypt').isNull()) return false;
    return ['AcroForm','Perms','StructTreeRoot','OCProperties','OutputIntents'].every(key=>root.get(key).isNull());
  } finally { root.destroy();trailer.destroy(); }
}

function emptyCmapFonts(doc, original = false) {
  const fonts = new Map(),dec = new TextDecoder('ascii');
  for (let id=1; id<doc.countObjects();id++) {
    const item=doc.newIndirect(id);
    let ref,buffer;
    try {
      if (!item.isDictionary() || item.get('Subtype').asName() !== 'TrueType' || !item.get('Encoding').isNull()) continue;
      ref=item.get('ToUnicode');
      if (!ref.isStream() || ref.get('Length').asNumber()>=8192) continue;
      buffer=ref.readStream();const data=buffer.asUint8Array();
      const contents=dec.decode(data);
      if (original ? !/<\s*d[89ab][a-f0-9]{2}\s*d[c-f][a-f0-9]{2}\s*>/i.test(contents) : /beginbf(?:char|range)/.test(contents)) continue;
      const name=item.get('BaseFont').asName().replace(/^[A-Z]{6}\+/,'');
      const key=[name,item.get('FirstChar').asNumber(),item.get('LastChar').asNumber()].join(':');
      fonts.set(key,fonts.has(key) ? null : {id,data:data.slice()});
    } finally { buffer?.destroy();ref?.destroy();item.destroy(); }
  }
  return fonts;
}

function repairNonBmpMaps(original, compact) {
  const mappings = emptyCmapFonts(original, true);
  if (!mappings.size) return;
  for (const [key, target] of emptyCmapFonts(compact)) {
    const mapping=mappings.get(key);
    if (!mapping || !target) continue;
    const font=compact.newIndirect(target.id);
    try { font.put('ToUnicode',compact.addStream(mapping.data,{})); }
    finally { font.destroy(); }
  }
}

function textAndImages(page, preserveImages) {
  const text=page.toStructuredText(preserveImages?'preserve-whitespace,preserve-images':'preserve-whitespace');
  try {
    const images=[],lines=[];
    if(preserveImages) text.walk({onImageBlock:(box,_transform,image)=>{images.push(box);image.destroy();},beginLine:rect=>lines.push(rect)});
    return {text:normalizeText(text.asText()),images,lines};
  }finally{text.destroy();}
}

function cropBounds(box,pix,scale) {
  return [Math.max(0,Math.floor(box[0]*scale)),Math.max(0,Math.floor(box[1]*scale)),
    Math.min(pix.getWidth(),Math.ceil(box[2]*scale)),Math.min(pix.getHeight(),Math.ceil(box[3]*scale))];
}
function cropDelta(a,b,box) {
  const [l,t,r,bot]=box;
  const src=a.getPixels(),dst=b.getPixels(),stride=a.getStride();
  let sum=0, n=0;
  for(let y=t;y<bot;y+=2)for(let x=l;x<r;x+=2){
    const index=y*stride+x*3;
    for(let c=0;c<3;c++){sum+=Math.abs(src[index+c]-dst[index+c]);n++;}
  }
  return n ? sum/n : 0;
}
function tilesLookSame(a,b) {
  const w=a.getWidth(),h=a.getHeight();
  if(w!==b.getWidth() || h!==b.getHeight())return false;
  for(let y=0;y<8;y++)for(let x=0;x<8;x++){
    if(cropDelta(a,b,[Math.floor(x*w/8),Math.floor(y*h/8),Math.floor((x+1)*w/8),Math.floor((y+1)*h/8)])>=20)return false;
  }
  return true;
}
function intersects(a,b) { return a[0]<b[2] && a[2]>b[0] && a[1]<b[3] && a[3]>b[1]; }

function restoreCrop(mupdf, master, page, rendered, clip, scale, height, index) {
  const [x0,y0,x1,y1]=clip;
  const w=x1-x0,h=y1-y0;
  const imagePixmap=new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB,[0,0,w,h],false);
  let image;
  try {
    const source=rendered.getPixels(),dst=imagePixmap.getPixels(),stride=rendered.getStride();
    for(let i=0;i<h;i++){
      const offset=(y0+i)*stride+3*x0;
      dst.set(source.subarray(offset,offset+w*3),i*w*3);
    }
    image=new mupdf.Image(imagePixmap);
    const pageObj=page.getObject(),resources=pageObj.get('Resources');
    let images=resources.get('XObject');
    if(images.isNull()) { images=master.newDictionary();resources.put('XObject',images); }
    let name=`PDFreeRestored${index}`;
    while(!images.get(name).isNull())name+='R';
    images.put(name,master.addImage(image));
    const extra=master.addStream(new TextEncoder().encode(`q ${w/scale} 0 0 ${h/scale} ${x0/scale} ${height-y1/scale} cm /${name} Do Q\n`),{});
    const contents=pageObj.get('Contents'),list=master.newArray();
    if(contents.isArray())contents.forEach(value=>list.push(value));else list.push(contents);
    list.push(extra);
    pageObj.put('Contents',list);
  }finally{image?.destroy();imagePixmap.destroy();}
}

function stampOverlay(page) {
  const content = page.get('Contents');
  const resources = page.getInheritable('Resources');
  const stamp = resources.get('XObject','ArXivWatermark');
  if (!stamp.isStream() || stamp.get('Subtype').asName() !== 'Form') return null;
  const streams = content.isArray() ? Array.from({length:content.length},(_,i)=>content.get(i)) : [content];
  const blocks = streams.map(ref => {
    if (!ref.isStream() || ref.get('Length').asNumber() > 128_000) return null;
    const data = ref.readStream();
    try { return data.asUint8Array().slice(); } finally { data.destroy(); }
  });
  if (blocks.some(block => !block)) return null;
  const bytes = new Uint8Array(blocks.reduce((sum, block) => sum + block.length + 1, 0));
  let at = 0;
  for (const block of blocks) {
    bytes.set(block, at);
    at += block.length;
    bytes[at++] = 10;
  }
  const ascii = new TextDecoder('latin1').decode(bytes);
  const tail = /(?:^|\s)(q\s+(?:[-+\d.]+\s+){6}cm\s+\/ArXivWatermark\s+Do\s+Q)\s*$/.exec(ascii);
  if (!tail || ascii.slice(0,tail.index).includes('/ArXivWatermark')) return null;
  const encoder=new TextEncoder();
  return { body:bytes.slice(0,tail.index+1), draw:encoder.encode('\n'+tail[1]+'\n'), stamp };
}

function prepareVectorInput(mupdf, bytes) {
  const doc=mupdf.Document.openDocument(bytes,'application/pdf');let output;
  try {
    if(!validMaster(doc)||doc.countPages()>32||doc.countObjects()>12000)return null;
    let embeddedType1 = false;
    for(let i=1;i<doc.countObjects()&&!embeddedType1;i++) {
      const item=doc.newIndirect(i);
      try {
        embeddedType1 = item.isDictionary() && item.get('Type').asName() === 'FontDescriptor' && item.get('FontFile').isStream();
      } finally { item.destroy(); }
    }
    if(!embeddedType1)return null;
    let detached=false;
    for(let i=0;i<doc.countPages();i++){
      const p=doc.findPage(i),stamp=stampOverlay(p);
      if(!stamp)continue;
      p.put('Contents',doc.addStream(stamp.body,{}));
      detached=true;
    }
    if(!detached)return bytes;
    output=doc.saveToBuffer('garbage=compact,compress,objstms');
    return output.asUint8Array().slice();
  }finally{output?.destroy();doc.destroy();}
}

function attachStamp(master,dest,record,map) {
  const resources=dest.get('Resources');
  let objects=resources.get('XObject');
  if(objects.isNull()){objects=master.newDictionary();resources.put('XObject',objects);}
  if(!objects.get('ArXivWatermark').isNull())return false;
  objects.put('ArXivWatermark',map.graftObject(record.stamp));
  const current=dest.get('Contents'),list=master.newArray();
  if(current.isArray())current.forEach(value=>list.push(value));else list.push(current);
  list.push(master.addStream(record.draw,{}));dest.put('Contents',list);
  return true;
}

function guardAndTransplant(mupdf, original, alternate, target) {
  const master=mupdf.Document.openDocument(original,'application/pdf');
  const source=mupdf.Document.openDocument(original,'application/pdf');
  const gs=mupdf.Document.openDocument(alternate,'application/pdf');
  let map,stampMap,output;
  try {
    const pages=master.countPages();
    if(pages<1 || pages>32 || pages!==gs.countPages() || !validMaster(master))return null;
    repairNonBmpMaps(source,gs);
    map=master.newGraftMap();stampMap=master.newGraftMap();
    for(let i=0;i<pages;i++){
      const from=gs.findPage(i),to=master.findPage(i);
      to.put('Contents',map.graftObject(from.get('Contents')));
      to.put('Resources',map.graftObject(from.getInheritable('Resources')));
      const stamp=stampOverlay(source.findPage(i));
      if(stamp&&!attachStamp(master,to,stamp,stampMap))return null;
    }
    let patched=0;
    for(let i=0;i<pages;i++){
      const a=source.loadPage(i),b=master.loadPage(i);
      let x,y,xLow,yLow,c;
      try {
        const rect=a.getBounds();
        if(!sameRect(rect,b.getBounds()) || rect[0]!==0 || rect[1]!==0 || rect[2]*rect[3]>600_000)return null;
        const before=textAndImages(a,true),after=textAndImages(b,false);
        if(!before.text || before.text!==after.text || before.images.length>64)return null;
        const cs=mupdf.ColorSpace.DeviceRGB;
        const low=mupdf.Matrix.scale(60/72,60/72);
        xLow=a.toPixmap(low,cs,false,true);yLow=b.toPixmap(low,cs,false,true);
        if(!tilesLookSame(xLow,yLow))return null;
        if(!before.images.length)continue;
        const scale=150/72,hi=mupdf.Matrix.scale(scale,scale);
        x=a.toPixmap(hi,cs,false,true);y=b.toPixmap(hi,cs,false,true);
        const regions=before.images.map(box=>({box,clip:cropBounds(box,x,scale)}));
        let restored=false;
        for(const {box,clip} of regions){
          if(cropDelta(x,y,clip)<25)continue;
          if(patched>=8 || (box[2]-box[0])*(box[3]-box[1])>4000 || before.lines.some(line=>intersects(box,line)))return null;
          restoreCrop(mupdf,master,b,x,clip,scale,rect[3],patched++);
          restored=true;
        }
        if(restored){
          c=master.loadPage(i);
          y.destroy();y=c.toPixmap(hi,cs,false,true);
        }
        for(const {clip} of regions){
          const delta=cropDelta(x,y,clip);
          if(delta>=25)return null;
        }
      }finally{x?.destroy();y?.destroy();xLow?.destroy();yLow?.destroy();c?.destroy();a.destroy();b.destroy();}
    }
    output=master.saveToBuffer('garbage=compact,compress,objstms');
    const bytes=output.asUint8Array();
    if(bytes.length>target)return null;
    return bytes.slice();
  }finally{output?.destroy();map?.destroy();stampMap?.destroy();source.destroy();master.destroy();gs.destroy();}
}

const pdfwrite = ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.7',
  '-dPreserveAnnots=true', '-dPreserveMarkedContent=true', '-dDetectDuplicateImages=true', '-dEmbedAllFonts=true',
  '-dSubsetFonts=true', '-dCompressFonts=true', '-dAutoRotatePages=/None',
  '-dDownsampleColorImages=true', '-dDownsampleGrayImages=true', '-dDownsampleMonoImages=true',
  '-dColorImageResolution=150', '-dGrayImageResolution=150', '-dMonoImageResolution=200',
  '-dColorImageDownsampleThreshold=1.1', '-dGrayImageDownsampleThreshold=1.1', '-dMonoImageDownsampleThreshold=1.1',
  '-dAutoFilterColorImages=false', '-dAutoFilterGrayImages=false', '-dColorImageFilter=/DCTEncode',
  '-dGrayImageFilter=/DCTEncode', '-dJPEGQ=60', '-sOutputFile=out.pdf', 'in.pdf'];

export async function compactVectorPdf(buffer, targetBytes, mupdf) {
  const original = new Uint8Array(buffer);
  const input = prepareVectorInput(mupdf, original);
  if (!input) return null;
  const { initWGhostscript } = await import('./vendor/wghostscript-0.2.0/index.js');
  const gs = await initWGhostscript();
  const converted = await gs.execute(pdfwrite, new Map([['in.pdf', input]]));
  const candidate = converted.outputFiles.get('out.pdf');
  if (converted.exitCode || !candidate || candidate.length > targetBytes) return null;
  const result = guardAndTransplant(mupdf, original, candidate, targetBytes);
  return result ? { buffer: result.buffer } : null;
}
