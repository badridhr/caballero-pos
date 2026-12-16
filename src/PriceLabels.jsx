import React, { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { Clock3, LoaderCircle, Package, Printer, RefreshCw, Tags } from 'lucide-react';
import './PriceLabels.css';

const formats = { CODE128: 'CODE128', EAN13: 'EAN13', EAN8: 'EAN8' };
const formatName = value => ({ CODE128: 'Code 128', EAN13: 'EAN-13', EAN8: 'EAN-8' }[value] || 'Code 128');
const money = value => new Intl.NumberFormat('fr-DZ', { maximumFractionDigits: 2 }).format(+value || 0) + ' DA';
const readVariants = value => { try { const parsed = Array.isArray(value) ? value : JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; } };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const safeFormat = value => ['EAN13','EAN8','CODE128'].includes(String(value).toUpperCase()) ? String(value).toUpperCase() : 'CODE128';
const safeBarcodePosition = value => ['left','center','right'].includes(value) ? value : 'center';
const barcodeWidthScale = value => safeBarcodePosition(value) === 'center' ? 1 : .9;
const normalizeLayoutPositions = (positions, { width, height, marginX, marginY, barcodePosition }) => {
  if (!positions || typeof positions !== 'object') return {};
  const maxX = Math.max(0, +width - 2 * (+marginX || 0));
  const maxY = Math.max(0, +height - 2 * (+marginY || 0));
  const normalized = {};
  for (const id of ['variant', 'price', 'barcode']) {
    const position = positions[id];
    if (!position || !Number.isFinite(+position.xMm) || !Number.isFinite(+position.yMm)) continue;
    normalized[id] = {
      xMm: Math.max(0, Math.min(maxX, +position.xMm)),
      yMm: Math.max(0, Math.min(maxY, +position.yMm))
    };
    if (id === 'barcode') {
      normalized[id].widthScale = Number.isFinite(+position.widthScale)
        ? Math.max(.2, Math.min(1, +position.widthScale))
        : barcodeWidthScale(barcodePosition);
      normalized[id].heightMm = Number.isFinite(+position.heightMm)
        ? Math.max(.5, Math.min(maxY, +position.heightMm))
        : undefined;
    }
  }
  return normalized;
};
const demoBarcode = format => { if(format==='CODE128')return 'TEST00000001';const base=format==='EAN13'?'200000000000':'2000000';let sum=0,weight=3;for(let i=base.length-1;i>=0;i--,weight=weight===3?1:3)sum+=Number(base[i])*weight;return base+String((10-sum%10)%10); };
const labelLayout = ({ price, variantLabel, template, width, height, marginX, marginY, fontSizeMm, barcodeMaxHeightMm }) => {
  const printableWidthMm = Math.max(1, +width - 2 * (+marginX || 0));
  const printableHeightMm = Math.max(1, +height - 2 * (+marginY || 0));
  const rows = template === 'caballero' ? [variantLabel, `Prix : ${money(price)}`].filter(Boolean) : [];
  const requestedFontSizeMm = Math.max(1.2, Math.min(6, +fontSizeMm || 2.5));
  const requestedBarcodeHeightMm = Math.max(.5, Math.min(50, +barcodeMaxHeightMm || 10));
  const requestedTextHeightMm = requestedFontSizeMm * rows.length * 1.1 + rows.length * .5;
  const barcodeHeightMm = Math.min(requestedBarcodeHeightMm, Math.max(.5, printableHeightMm - requestedTextHeightMm));
  const maxTextLength = Math.max(1, ...rows.map(text => String(text).length));
  const computedFontSizeMm = rows.length ? Math.max(1.2, Math.min(
    requestedFontSizeMm,
    (printableHeightMm - barcodeHeightMm - rows.length * .5) / (rows.length * 1.1),
    printableWidthMm / (maxTextLength * .58)
  )) : 0;
  return { printableWidthMm, barcodeHeightMm, fontSizeMm: computedFontSizeMm };
};
const barcodeModules = (barcode, barcodeFormat) => barcodeFormat === 'EAN13' ? 95 : barcodeFormat === 'EAN8' ? 67 : barcode.length * 11 + 35;
const htmlForLabel = ({ barcode, barcodeFormat, barcodePosition, layoutPositions, interactive=false, template, price, variantLabel, width, height, gap, marginX, marginY, fontSizeMm, barcodeMaxHeightMm }) => {
  const layout = labelLayout({ price, variantLabel, template, width, height, marginX, marginY, fontSizeMm, barcodeMaxHeightMm });
  const positions = normalizeLayoutPositions(layoutPositions, { width, height, marginX, marginY, barcodePosition });
  const widthScale = positions.barcode?.widthScale ?? barcodeWidthScale(barcodePosition);
  // Code 128 and EAN codes need a clear quiet zone before and after the bars.
  // Reserve ten modules on each side so scanners can reliably find the start/end.
  const barcodeWidth = layout.printableWidthMm * widthScale * 96 / 25.4 / (barcodeModules(barcode, barcodeFormat) + 20);
  const barcodeHeight = layout.barcodeHeightMm * 96 / 25.4;
  const position = safeBarcodePosition(barcodePosition);
  const justifyContent = ({ left: 'flex-start', center: 'center', right: 'flex-end' })[position];
  const itemStyle = id => positions[id] ? `position:absolute;left:${positions[id].xMm}mm;top:${positions[id].yMm}mm;` : '';
  const interactiveScript = interactive ? `<script>
    (() => {
      const area = document.querySelector('.labelContent');
      const mm = 96 / 25.4;
      let drag = null;
      const items = () => Array.from(area.querySelectorAll('[data-move]'));
      const metrics = () => {
        const rect = area.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: area.clientWidth / mm, height: area.clientHeight / mm };
      };
      const measure = (item, bounds) => {
        const rect = item.getBoundingClientRect();
        return {
          xMm: (rect.left - bounds.left) / mm,
          yMm: (rect.top - bounds.top) / mm,
          widthScale: item.dataset.move === 'barcode' ? rect.width / (bounds.width * mm) : undefined,
          heightMm: item.dataset.move === 'barcode' ? rect.height / mm : undefined
        };
      };
      const place = (item, position) => {
        item.style.position = 'absolute';
        item.style.left = position.xMm + 'mm';
        item.style.top = position.yMm + 'mm';
        item.style.margin = '0';
        if (item.dataset.move === 'barcode') item.style.height = position.heightMm + 'mm';
      };
      document.addEventListener('pointerdown', event => {
        const target = event.target.closest('[data-move]');
        if (!target || !area.contains(target)) return;
        event.preventDefault();
        const bounds = metrics(), all = items(), positions = {};
        for (const item of all) positions[item.dataset.move] = measure(item, bounds);
        const barcode = all.find(item => item.dataset.move === 'barcode');
        if (barcode && positions.barcode.widthScale > .9) {
          const oldScale = positions.barcode.widthScale, nextScale = .9;
          if (barcode.dataset.align === 'center') positions.barcode.xMm += bounds.width * (oldScale - nextScale) / 2;
          else if (barcode.dataset.align === 'right') positions.barcode.xMm += bounds.width * (oldScale - nextScale);
          positions.barcode.widthScale = nextScale;
          barcode.style.width = '90%';
          barcode.style.maxWidth = '90%';
        }
        for (const item of all) place(item, positions[item.dataset.move]);
        const start = positions[target.dataset.move], rect = target.getBoundingClientRect();
        drag = {
          target, positions, bounds, startX: event.clientX, startY: event.clientY,
          startPosition: { xMm: start.xMm, yMm: start.yMm },
          widthMm: rect.width / mm, heightMm: rect.height / mm
        };
        target.setPointerCapture(event.pointerId);
      });
      document.addEventListener('pointermove', event => {
        if (!drag) return;
        const { target, positions, bounds, startX, startY, startPosition, widthMm, heightMm } = drag;
        const position = positions[target.dataset.move];
        position.xMm = Math.max(0, Math.min(bounds.width - widthMm, startPosition.xMm + (event.clientX - startX) / mm));
        position.yMm = Math.max(0, Math.min(bounds.height - heightMm, startPosition.yMm + (event.clientY - startY) / mm));
        place(target, position);
      });
      const finish = () => {
        if (!drag) return;
        window.parent.postMessage({ type: 'label-layout', positions: drag.positions }, '*');
        drag = null;
      };
      document.addEventListener('pointerup', finish);
      document.addEventListener('pointercancel', finish);
    })();
  </script>` : '';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  // Keep the bars sharply defined when Chromium rasterizes the label for a thermal printer.
  // Small fractional module widths can otherwise be blurred by SVG antialiasing.
  JsBarcode(svg, barcode, { format: formats[barcodeFormat] || 'CODE128', displayValue: false, font: 'Arial', fontSize: 8, height: barcodeHeight, margin: 0, marginLeft: barcodeWidth * 10, marginRight: barcodeWidth * 10, width: barcodeWidth, lineColor: '#000', background: '#fff' });
  svg.setAttribute('data-move', 'barcode');
  svg.setAttribute('data-align', position);
  svg.setAttribute('style', `${itemStyle('barcode')}width:${widthScale * 100}%;height:${positions.barcode?.heightMm ?? '100%'}${positions.barcode?.heightMm ? 'mm' : ''};max-width:${widthScale * 100}%;shape-rendering:crispEdges;`);
  // One printed page must match one physical sticker. Including the roll gap
  // in the page height makes Chromium paginate a trailing blank page per copy.
  const pageHeight = +height;
  const details = template === 'caballero' ? `${variantLabel ? `<div class="variant" data-move="variant" style="${itemStyle('variant')}">${escapeHtml(variantLabel)}</div>` : ''}<div class="price" data-move="price" style="${itemStyle('price')}">Prix : ${escapeHtml(money(price))}</div>` : '';
  return `<!doctype html><html><meta charset="utf-8"><style>@page{size:${+width}mm ${pageHeight}mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;width:${+width}mm;height:${pageHeight}mm;background:#fff;color:#111;font-family:Arial,sans-serif}.label{position:relative;width:${+width}mm;height:${+height}mm;padding:${+marginY}mm ${+marginX}mm;overflow:hidden;text-align:center;font-weight:700}.labelContent{position:relative;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:space-between;gap:.5mm}.name,.price,.variant{font-size:${layout.fontSizeMm}mm;line-height:1.1;max-width:100%;overflow:hidden;white-space:nowrap;flex:0 0 auto}.barcode{height:${layout.barcodeHeightMm}mm;max-width:100%;width:100%;display:flex;align-items:center;justify-content:${justifyContent};flex:0 0 auto}.label svg{display:block;height:100%}.label [data-move]{cursor:grab;touch-action:none;user-select:none}.label [data-move]:hover{outline:1px dashed #328bd6}.label [data-move]:active{cursor:grabbing}@media print{.label [data-move]{cursor:default;user-select:auto}.label [data-move]:hover{outline:0}}</style><body><main class="label"><div class="labelContent">${details}<div class="barcode">${new XMLSerializer().serializeToString(svg)}</div></div></main>${interactiveScript}</body></html>`;
};
const readCall = async (action, data) => { const result = await window.pos.invoke(action, data); if (!result.ok) throw Error(result.error); return result.data; };

export default function PriceLabels({ notify, initialProductId }) {
  const [products,setProducts]=useState([]),[history,setHistory]=useState([]),[printers,setPrinters]=useState([]);
  const [batchVariants,setBatchVariants]=useState({}),[batchMode,setBatchMode]=useState(false);
  const [productId,setProductId]=useState(''),[variantId,setVariantId]=useState(''),[barcodeFormat,setBarcodeFormat]=useState('CODE128'),[barcode,setBarcode]=useState('');
  const [template,setTemplate]=useState('caballero'),[barcodePosition,setBarcodePosition]=useState('center'),[copies,setCopies]=useState(1),[width,setWidth]=useState(40),[height,setHeight]=useState(20),[gap,setGap]=useState(2),[marginX,setMarginX]=useState(1),[marginY,setMarginY]=useState(1),[fontSizeMm,setFontSizeMm]=useState(4),[barcodeMaxHeightMm,setBarcodeMaxHeightMm]=useState(10),[printer,setPrinter]=useState('');
  const [busy,setBusy]=useState(false),[barcodeError,setBarcodeError]=useState(''),[barcodeLoading,setBarcodeLoading]=useState(false),[previewHtml,setPreviewHtml]=useState(''),[layoutPositions,setLayoutPositions]=useState({});
  const previewFrameRef=useRef(null);
  const product=products.find(p=>String(p.id)===productId),variants=readVariants(product?.variants),variant=variants.find(v=>String(v.id)===variantId);
  const price=variant?.price??product?.price??0;
  const variantLabel=variant?[variant.size,variant.color].filter(Boolean).join(' / '):'';
  const code=barcode||(!product?demoBarcode(barcodeFormat):'');
  const previewWidth=+width||30,previewHeight=+height||15,previewGap=+gap||0;
  const previewScale=Math.min(8,440/previewWidth,300/previewHeight);

  useEffect(()=>{
    const handleLayoutMessage=event=>{
      if(event.source!==previewFrameRef.current?.contentWindow||event.data?.type!=='label-layout')return;
      setLayoutPositions(normalizeLayoutPositions(event.data.positions,{width,height,marginX,marginY,barcodePosition}));
    };
    window.addEventListener('message',handleLayoutMessage);
    return()=>window.removeEventListener('message',handleLayoutMessage);
  },[width,height,marginX,marginY,barcodePosition]);

  useEffect(()=>{
    let live=true;
    Promise.all([readCall('products'),readCall('labelHistory')]).then(([list,items])=>{
      if(!live)return;setProducts(list);setHistory(items);
      const selected=list.find(p=>String(p.id)===String(initialProductId))||list[0];
      if(selected){const selectedVariants=readVariants(selected.variants),v=selectedVariants[0];setProductId(String(selected.id));setVariantId(v?.id||'');setBarcode(v?.barcode||(!v?selected.barcode:'')||'');setBarcodeFormat(safeFormat(v?.barcode_format||selected.barcode_format));setBatchVariants(Object.fromEntries(selectedVariants.map(item=>[String(item.id),{checked:Number(item.stock)>0,quantity:Math.max(1,Number(item.stock)||1)}])));}
    }).catch(error=>notify(error.message));
    refreshPrinters();return()=>{live=false;};
  },[]);

  useEffect(()=>{
    if(!product){setBarcodeLoading(false);return;}
    const format=safeFormat(variant?.barcode_format||product.barcode_format);
    setBarcodeFormat(format);
    const existingCode=variant?variant.barcode:product.barcode;
    if(existingCode){setBarcode(existingCode);setBarcodeLoading(false);return;}
    let live=true;
    setBarcode('');
    setBarcodeLoading(true);
    const request=variant
      ?readCall('ensureVariantBarcode',{productId:product.id,variantId:variant.id,format})
      :readCall('ensureBarcode',{id:product.id,format});
    request.then(value=>{if(live)setBarcode(value);})
      .catch(error=>{if(live)notify(error.message);})
      .finally(()=>{if(live)setBarcodeLoading(false);});
    return()=>{live=false;};
  },[productId,variantId,products]);

  useEffect(()=>{
    if(!code){setPreviewHtml('');return;}
    try{
      setPreviewHtml(htmlForLabel({barcode:code,barcodeFormat,barcodePosition,layoutPositions,interactive:true,template,price,variantLabel,width,height,gap,marginX,marginY,fontSizeMm,barcodeMaxHeightMm}));
      setBarcodeError('');
    }catch(error){
      setPreviewHtml('');
      setBarcodeError(error.message||'Code invalide pour ce format.');
    }
  },[code,barcodeFormat,barcodePosition,layoutPositions,price,variantLabel,template,width,height,gap,marginX,marginY,fontSizeMm,barcodeMaxHeightMm]);

  async function refreshPrinters(){try{const list=await window.pos.printers();setPrinters(list);const selected=list.find(p=>p.isDefault)||list[0];setPrinter(selected?.name||'');}catch(error){notify(error.message);}}
  function chooseProduct(id){const item=products.find(p=>String(p.id)===String(id));const itemVariants=readVariants(item?.variants);const first=itemVariants[0];setProductId(item?String(item.id):'');setVariantId(first?.id||'');setBarcode(first?.barcode||item?.barcode||'');setBarcodeFormat(safeFormat(first?.barcode_format||item?.barcode_format));setBatchMode(false);setBatchVariants(Object.fromEntries(itemVariants.map(v=>[String(v.id),{checked:Number(v.stock)>0,quantity:Math.max(1,Number(v.stock)||1)}])));}
  function updateBatchVariant(id, patch){setBatchVariants(current=>({...current,[String(id)]:{...(current[String(id)]||{}),...patch}}));}
  async function chooseVariant(id){setVariantId(id);const selected=variants.find(v=>String(v.id)===String(id));setBarcode(selected?.barcode||'');setBarcodeFormat(safeFormat(selected?.barcode_format||product?.barcode_format));}
  async function changeFormat(value){const format=safeFormat(value);setBarcodeFormat(format);if(!product)return;setBusy(true);try{const code=variant?await readCall('ensureVariantBarcode',{productId:product.id,variantId:variant.id,format}):await readCall('ensureBarcode',{id:product.id,format});setBarcode(code);setProducts(rows=>rows.map(p=>String(p.id)!==String(product.id)?p:{...p,barcode:variant?p.barcode:code,barcode_format:variant?p.barcode_format:format,variants:variant?JSON.stringify(variants.map(v=>String(v.id)===String(variant.id)?{...v,barcode:code,barcode_format:format}:v)):p.variants}));}catch(error){notify(error.message);}finally{setBusy(false);}}

  async function printPayload(payload, isTest=false){
    if(!payload.barcode)return notify('Le produit ne possède pas de code-barres.');
    if(+payload.width<20||+payload.width>82||+payload.height<10||+payload.height>200||+payload.gap<0||+payload.marginX<0||+payload.marginY<0||+payload.marginX*2>=+payload.width||+payload.marginY*2>=+payload.height)return notify('Vérifie les dimensions et les marges.');
    if(!isTest&&(!Number.isFinite(+payload.price)||+payload.price<0))return notify('Le prix est invalide.');
    setBusy(true);try{payload.html=payload.html||htmlForLabel(payload);await window.pos.printLabels(payload);const list=await readCall('labelHistory');setHistory(list);notify(isTest?'Étiquette de test envoyée.':'Étiquette envoyée à l’imprimante.');}catch(error){notify(error.message||'Impossible d’imprimer.');}finally{setBusy(false);}
  }
  async function printLabels(test=false){
    if(!product&&!test)return notify('Choisis un produit.');
    const selectedBatch=batchMode?variants.filter(v=>batchVariants[String(v.id)]?.checked):[];
    if(batchMode&&!selectedBatch.length)return notify('Coche au moins une variante à imprimer.');
    if(!test&&selectedBatch.length){
      const invalid=selectedBatch.find(v=>!Number.isInteger(+batchVariants[String(v.id)]?.quantity)||+batchVariants[String(v.id)].quantity<1||+batchVariants[String(v.id)].quantity>500);
      if(invalid)return notify('Vérifie le nombre d’étiquettes de chaque variante (1 à 500).');
      if(+width<20||+width>82||+height<10||+height>200||+gap<0||+marginX<0||+marginY<0||+marginX*2>=+width||+marginY*2>=+height)return notify('Vérifie les dimensions et les marges.');
      setBusy(true);
      try{
        for(const item of selectedBatch){
          const itemFormat=safeFormat(item.barcode_format||product.barcode_format);
          const savedCode=await readCall('ensureVariantBarcode',{productId:product.id,variantId:item.id,format:itemFormat});
          const label= [item.size,item.color].filter(Boolean).join(' / ');
          const payload={productId:product.id,productName:product.name,barcode:savedCode,barcodeFormat:itemFormat,barcodePosition,layoutPositions,template,price:item.price??product.price,brand:'CABALLERO',variantLabel:label,copies:+batchVariants[String(item.id)].quantity,width:+width,height:+height,gap:+gap,marginX:+marginX,marginY:+marginY,fontSizeMm:+fontSizeMm,barcodeMaxHeightMm:+barcodeMaxHeightMm,printer};
          payload.html=htmlForLabel(payload);
          await window.pos.printLabels(payload);
        }
        setProducts(rows=>rows.map(p=>String(p.id)===String(product.id)?{...p,variants:JSON.stringify(variants.map(v=>{const updated=batchVariants[String(v.id)]?.checked?{...v,barcode_format:safeFormat(v.barcode_format||product.barcode_format)}:v;return updated;}))}:p));
        setHistory(await readCall('labelHistory'));
        notify(`${selectedBatch.length} variante${selectedBatch.length>1?'s':''} envoyée${selectedBatch.length>1?'s':''} à l’imprimante.`);
      }catch(error){notify(error.message||'Impossible d’imprimer les variantes.');}finally{setBusy(false);}
      return;
    }
    let savedCode=barcode;
    if(!test&&product){try{savedCode=variant?await readCall('ensureVariantBarcode',{productId:product.id,variantId:variant.id,format:barcodeFormat}):await readCall('ensureBarcode',{id:product.id,format:barcodeFormat});setBarcode(savedCode);}catch(error){return notify(error.message);}}
  const payload={productId:test?null:product?.id,productName:test?'TEST IMPRESSION':product?.name||'Produit',barcode:test?demoBarcode(barcodeFormat):savedCode,barcodeFormat,barcodePosition,layoutPositions,template,price:test?0:price,brand:'CABALLERO',variantLabel:test?'':variantLabel,copies:test?1:+copies,width:+width,height:+height,gap:+gap,marginX:+marginX,marginY:+marginY,fontSizeMm:+fontSizeMm,barcodeMaxHeightMm:+barcodeMaxHeightMm,printer};
    try{payload.html=htmlForLabel(payload);}catch(error){return notify(error.message||'Code-barres invalide.');}
    await printPayload(payload,test);
  }
  async function reprint(item){try{const payload=JSON.parse(item.payload);payload.printer=printer;payload.copies=1;await printPayload(payload,false);}catch(error){notify(error.message||'Impossible de relancer cette étiquette.');}}

  return <div className="labelsPage">
    <header className="labelsHeader"><div className="labelsLogo"><Tags size={21}/><span>ÉTIQUETTES CODE-BARRES</span></div><p>Génère, personnalise et relance les étiquettes de tes produits.</p></header>
    <div className="labelsLayout">
      <section className="labelSettings">
        <h2>PRODUIT ET CODE-BARRES</h2>
        <label>PRODUIT<select value={productId} onChange={event=>chooseProduct(event.target.value)}><option value="">Choisir un produit</option>{products.map(item=><option key={item.id} value={item.id}>{item.name} — {money(item.price)}{readVariants(item.variants).length?` — ${readVariants(item.variants).length} variantes`:''}</option>)}</select></label>
        {variants.length>0&&<><label>TAILLE / COULEUR (APERÇU)<select value={variantId} onChange={event=>chooseVariant(event.target.value)}>{variants.map(item=><option key={item.id} value={item.id}>{[item.size,item.color].filter(Boolean).join(' / ')} — stock {item.stock}</option>)}</select></label><div className="labelBatchToggle"><label><input type="checkbox" checked={batchMode} onChange={event=>setBatchMode(event.target.checked)}/> Imprimer plusieurs variantes en une fois</label></div>{batchMode&&<div className="labelBatch"><div className="labelBatchHeader"><b>VARIANTES À IMPRIMER</b><div><button type="button" onClick={()=>setBatchVariants(Object.fromEntries(variants.map(v=>[String(v.id),{checked:Number(v.stock)>0,quantity:Math.max(1,Number(v.stock)||1)}])))}>Tout cocher</button><button type="button" onClick={()=>setBatchVariants(Object.fromEntries(variants.map(v=>[String(v.id),{...batchVariants[String(v.id)],checked:false}])))}>Tout décocher</button></div></div>{variants.map(item=>{const state=batchVariants[String(item.id)]||{checked:Number(item.stock)>0,quantity:Math.max(1,Number(item.stock)||1)};return <div className="labelBatchRow" key={item.id}><label><input type="checkbox" checked={!!state.checked} onChange={event=>updateBatchVariant(item.id,{checked:event.target.checked})}/><span>{[item.size,item.color].filter(Boolean).join(' / ')} <small>— stock {item.stock}</small></span></label><label>Qté<input aria-label={`Quantité ${item.size||''} ${item.color||''}`} type="number" min="1" max="500" value={state.quantity} onChange={event=>updateBatchVariant(item.id,{quantity:event.target.value})}/></label></div>})}<small>Chaque variante en stock est cochée avec la quantité égale au stock. Décoche celles à ignorer.</small></div>}</>}
        <div className="labelFields three"><label>FORMAT DU CODE<select value={barcodeFormat} onChange={event=>changeFormat(event.target.value)}><option value="CODE128">Code 128</option><option value="EAN13">EAN-13</option><option value="EAN8">EAN-8</option></select></label><label>POSITION DU CODE<select value={barcodePosition} onChange={event=>{setBarcodePosition(event.target.value);setLayoutPositions({});}}><option value="left">À gauche</option><option value="center">Au centre</option><option value="right">À droite</option></select></label><label>STYLE DE L’ÉTIQUETTE<select value={template} onChange={event=>setTemplate(event.target.value)}><option value="caballero">Taille / couleur + prix + code</option><option value="barcode">Code-barres seul</option></select></label></div>
        <div className="labelCodeValue"><span>CODE ASSOCIÉ AU PRODUIT</span><b>{barcode||(barcodeLoading?'Génération du code-barres…':'Généré à l’impression')}</b></div>
        <h2>FORMAT ET IMPRESSION</h2>
        <div className={`labelFields ${template==='caballero'?'two':'one'}`}>
          <label>HAUTEUR MAXIMALE DU CODE-BARRES (MM)<input type="number" min="0.5" max="50" step="0.5" value={barcodeMaxHeightMm} onChange={event=>setBarcodeMaxHeightMm(event.target.value)}/><small>Agrandit le code dans l’espace disponible sur l’étiquette.</small></label>
          {template==='caballero'&&<label>TAILLE MAXIMALE DU TEXTE (MM)<input type="number" min="1.2" max="6" step="0.1" value={fontSizeMm} onChange={event=>setFontSizeMm(event.target.value)}/><small>Agrandit le prix et la taille/couleur indépendamment du code.</small></label>}
        </div>
        <div className="labelFields two dims"><label>LARGEUR (MM)<input type="number" min="20" max="82" step="0.1" value={width} onChange={e=>setWidth(e.target.value)}/></label><label>HAUTEUR (MM)<input type="number" min="10" max="200" step="0.1" value={height} onChange={e=>setHeight(e.target.value)}/></label></div>
        <div className="labelFields two dims"><label>MARGE GAUCHE/DROITE (MM)<input type="number" min="0" max="20" step="0.1" value={marginX} onChange={e=>setMarginX(e.target.value)}/></label><label>MARGE HAUT/BAS (MM)<input type="number" min="0" max="20" step="0.1" value={marginY} onChange={e=>setMarginY(e.target.value)}/></label></div>
        <div className="labelFields two"><label>NOMBRE D’ÉTIQUETTES<input type="number" min="1" max="500" step="1" value={copies} onChange={e=>setCopies(e.target.value)}/><small>Le nombre imprimé est envoyé à l’imprimante.</small></label><label>IMPRIMANTE<div className="printerSelect"><select value={printer} onChange={e=>setPrinter(e.target.value)}><option value="">Boîte de dialogue Windows</option>{printers.map(item=><option key={item.name} value={item.name}>{item.name}{item.isDefault?' (par défaut)':''}</option>)}</select><button title="Actualiser les imprimantes" onClick={refreshPrinters}><RefreshCw size={15}/></button></div><small>RP80VI : mode étiquettes / TSPL requis.</small></label></div>
      </section>
      <section className="labelPreviewPanel">
        <h2>APERÇU AVANT IMPRESSION</h2>
        <div className="labelPreviewCanvas">
          <div className="labelRealPreview" style={{width:`${previewWidth*previewScale}px`,height:`${previewHeight*previewScale}px`}}>
            {previewHtml&&<iframe ref={previewFrameRef} title="Aperçu réel de l’étiquette" srcDoc={previewHtml} sandbox="allow-scripts" scrolling="no" style={{width:`${previewWidth*96/25.4}px`,height:`${(previewHeight+previewGap)*96/25.4}px`,transform:`scale(${previewScale/(96/25.4)})`}}/>}
          </div>
          {!product&&<div className="labelEmpty"><Package size={25}/>Sélectionne un produit pour l’aperçu complet.</div>}
        </div>
        <p className="labelEditorHint">Glisse la variante, le prix ou le code-barres sur l’étiquette. L’impression reprend ce placement.</p>
        {barcodeError&&<p className="labelError">{barcodeError}</p>}
        <div className="labelDimensions">{width} × {height} MM · {formatName(barcodeFormat)} · {copies} COPIE{+copies>1?'S':''}</div>
        <button className="labelPrintButton" disabled={busy||barcodeLoading||!product} onClick={()=>printLabels(false)}>{busy?<><LoaderCircle className="spin" size={17}/> IMPRESSION…</>:<><Printer size={17}/> {batchMode?'IMPRIMER LES VARIANTES':'IMPRIMER'}</>}</button>
        <button className="labelTestButton" disabled={busy} onClick={()=>printLabels(true)}>TEST IMPRESSION</button>
      </section>
    </div>
    <section className="labelHistoryPanel"><header><div><h2><Clock3 size={17}/> DERNIÈRES ÉTIQUETTES</h2><p>Les codes et réglages déjà envoyés, prêts à réimprimer.</p></div><button className="secondary" onClick={async()=>{try{setHistory(await readCall('labelHistory'));}catch(error){notify(error.message);}}}><RefreshCw size={14}/> Actualiser</button></header><div className="labelHistoryList">{history.map(item=><article key={item.id}><div><b>{item.product_name}</b><small>{item.barcode} · {formatName(item.barcode_format)} · {new Date(item.created_at).toLocaleString('fr-DZ')}</small></div><button className="secondary" disabled={busy} onClick={()=>reprint(item)}><Printer size={14}/> Réimprimer 1</button></article>)}{!history.length&&<p className="labelHistoryEmpty">Aucune étiquette imprimée pour le moment.</p>}</div></section>
  </div>;
}
