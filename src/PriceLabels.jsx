import React, { useEffect, useState } from 'react';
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
const demoBarcode = format => { if(format==='CODE128')return 'TEST00000001';const base=format==='EAN13'?'200000000000':'2000000';let sum=0,weight=3;for(let i=base.length-1;i>=0;i--,weight=weight===3?1:3)sum+=Number(base[i])*weight;return base+String((10-sum%10)%10); };
const labelLayout = ({ price, variantLabel, template, width, height, marginX, marginY }) => {
  const printableWidthMm = Math.max(1, +width - 2 * (+marginX || 0));
  const printableHeightMm = Math.max(1, +height - 2 * (+marginY || 0));
  const rows = template === 'caballero' ? [variantLabel, `Prix : ${money(price)}`].filter(Boolean) : [];
  const barcodeHeightMm = Math.min(printableHeightMm, Math.max(2.5, printableHeightMm * (rows.length ? .35 : .78)));
  const maxTextLength = Math.max(1, ...rows.map(text => String(text).length));
  const fontSizeMm = rows.length ? Math.max(1.2, Math.min(
    2.5,
    (printableHeightMm - barcodeHeightMm - .5) / (rows.length * 1.15),
    printableWidthMm / (maxTextLength * .58)
  )) : 0;
  return { printableWidthMm, barcodeHeightMm, fontSizeMm };
};
const barcodeModules = (barcode, barcodeFormat) => barcodeFormat === 'EAN13' ? 95 : barcodeFormat === 'EAN8' ? 67 : barcode.length * 11 + 35;
const htmlForLabel = ({ barcode, barcodeFormat, barcodePosition, template, price, variantLabel, width, height, gap, marginX, marginY }) => {
  const layout = labelLayout({ price, variantLabel, template, width, height, marginX, marginY });
  const widthScale = barcodeWidthScale(barcodePosition);
  const barcodeWidth = layout.printableWidthMm * widthScale * 96 / 25.4 / barcodeModules(barcode, barcodeFormat);
  const barcodeHeight = layout.barcodeHeightMm * 96 / 25.4;
  const position = safeBarcodePosition(barcodePosition);
  const justifyContent = ({ left: 'flex-start', center: 'center', right: 'flex-end' })[position];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(svg, barcode, { format: formats[barcodeFormat] || 'CODE128', displayValue: false, font: 'Arial', fontSize: 8, height: barcodeHeight, margin: 0, width: barcodeWidth, lineColor: '#111', background: '#fff' });
  const pageHeight = +height + (+gap || 0);
  const details = template === 'caballero' ? `${variantLabel ? `<div class="variant">${escapeHtml(variantLabel)}</div>` : ''}<div class="price">${escapeHtml(money(price))}</div>` : '';
  return `<!doctype html><html><meta charset="utf-8"><style>@page{size:${+width}mm ${pageHeight}mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;width:${+width}mm;height:${pageHeight}mm;background:#fff;color:#111;font-family:Arial,sans-serif}.label{width:${+width}mm;height:${+height}mm;padding:${+marginY}mm ${+marginX}mm;display:flex;flex-direction:column;align-items:center;justify-content:space-between;gap:.5mm;overflow:hidden;text-align:center;font-weight:700}.name,.price,.variant{font-size:${layout.fontSizeMm}mm;line-height:1.1;max-width:100%;overflow:hidden;white-space:nowrap;flex:0 0 auto}.barcode{height:${layout.barcodeHeightMm}mm;max-width:100%;width:100%;display:flex;align-items:center;justify-content:${justifyContent};flex:0 0 auto}.label svg{display:block;width:${widthScale * 100}%;height:100%;max-width:${widthScale * 100}%}</style><body><main class="label">${details}<div class="barcode">${new XMLSerializer().serializeToString(svg)}</div></main></body></html>`;
};
const readCall = async (action, data) => { const result = await window.pos.invoke(action, data); if (!result.ok) throw Error(result.error); return result.data; };

export default function PriceLabels({ notify, initialProductId }) {
  const [products,setProducts]=useState([]),[history,setHistory]=useState([]),[printers,setPrinters]=useState([]);
  const [productId,setProductId]=useState(''),[variantId,setVariantId]=useState(''),[barcodeFormat,setBarcodeFormat]=useState('CODE128'),[barcode,setBarcode]=useState('');
  const [template,setTemplate]=useState('caballero'),[barcodePosition,setBarcodePosition]=useState('center'),[copies,setCopies]=useState(1),[width,setWidth]=useState(30),[height,setHeight]=useState(15),[gap,setGap]=useState(2),[marginX,setMarginX]=useState(1),[marginY,setMarginY]=useState(1),[dpi,setDpi]=useState(203),[printer,setPrinter]=useState('');
  const [busy,setBusy]=useState(false),[barcodeError,setBarcodeError]=useState(''),[barcodeLoading,setBarcodeLoading]=useState(false),[previewHtml,setPreviewHtml]=useState('');
  const product=products.find(p=>String(p.id)===productId),variants=readVariants(product?.variants),variant=variants.find(v=>String(v.id)===variantId);
  const price=variant?.price??product?.price??0;
  const variantLabel=variant?[variant.size,variant.color].filter(Boolean).join(' / '):'';
  const code=barcode||(!product?demoBarcode(barcodeFormat):'');
  const previewWidth=+width||30,previewHeight=+height||15,previewGap=+gap||0;
  const previewScale=Math.min(8,440/previewWidth,300/previewHeight);

  useEffect(()=>{
    let live=true;
    Promise.all([readCall('products'),readCall('labelHistory')]).then(([list,items])=>{
      if(!live)return;setProducts(list);setHistory(items);
      const selected=list.find(p=>String(p.id)===String(initialProductId))||list[0];
      if(selected){const v=readVariants(selected.variants)[0];setProductId(String(selected.id));setVariantId(v?.id||'');setBarcode(v?.barcode||(!v?selected.barcode:'')||'');setBarcodeFormat(safeFormat(v?.barcode_format||selected.barcode_format));}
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
      setPreviewHtml(htmlForLabel({barcode:code,barcodeFormat,barcodePosition,template,price,variantLabel,width,height,gap,marginX,marginY}));
      setBarcodeError('');
    }catch(error){
      setPreviewHtml('');
      setBarcodeError(error.message||'Code invalide pour ce format.');
    }
  },[code,barcodeFormat,barcodePosition,price,variantLabel,template,width,height,gap,marginX,marginY]);

  async function refreshPrinters(){try{const list=await window.pos.printers();setPrinters(list);const selected=list.find(p=>p.isDefault)||list[0];setPrinter(selected?.name||'');}catch(error){notify(error.message);}}
  function chooseProduct(id){const item=products.find(p=>String(p.id)===String(id));const first=readVariants(item?.variants)[0];setProductId(item?String(item.id):'');setVariantId(first?.id||'');setBarcode(first?.barcode||item?.barcode||'');setBarcodeFormat(safeFormat(first?.barcode_format||item?.barcode_format));}
  async function chooseVariant(id){setVariantId(id);const selected=variants.find(v=>String(v.id)===String(id));setBarcode(selected?.barcode||'');setBarcodeFormat(safeFormat(selected?.barcode_format||product?.barcode_format));}
  async function changeFormat(value){const format=safeFormat(value);setBarcodeFormat(format);if(!product)return;setBusy(true);try{const code=variant?await readCall('ensureVariantBarcode',{productId:product.id,variantId:variant.id,format}):await readCall('ensureBarcode',{id:product.id,format});setBarcode(code);setProducts(rows=>rows.map(p=>String(p.id)!==String(product.id)?p:{...p,barcode:variant?p.barcode:code,barcode_format:variant?p.barcode_format:format,variants:variant?JSON.stringify(variants.map(v=>String(v.id)===String(variant.id)?{...v,barcode:code,barcode_format:format}:v)):p.variants}));}catch(error){notify(error.message);}finally{setBusy(false);}}

  async function printPayload(payload, isTest=false){
    if(!payload.barcode)return notify('Le produit ne possède pas de code-barres.');
    if(+payload.width<20||+payload.width>82||+payload.height<10||+payload.height>200||+payload.gap<0||+payload.marginX<0||+payload.marginY<0||+payload.marginX*2>=+payload.width||+payload.marginY*2>=+payload.height)return notify('Vérifie les dimensions et les marges.');
    if(![203,300,600].includes(+payload.dpi))return notify('Résolution invalide.');
    if(!isTest&&(!Number.isFinite(+payload.price)||+payload.price<0))return notify('Le prix est invalide.');
    setBusy(true);try{payload.html=payload.html||htmlForLabel(payload);await window.pos.printLabels(payload);const list=await readCall('labelHistory');setHistory(list);notify(isTest?'Étiquette de test envoyée.':'Étiquette envoyée à l’imprimante.');}catch(error){notify(error.message||'Impossible d’imprimer.');}finally{setBusy(false);}
  }
  async function printLabels(test=false){
    if(!product&&!test)return notify('Choisis un produit.');
    let savedCode=barcode;
    if(!test&&product){try{savedCode=variant?await readCall('ensureVariantBarcode',{productId:product.id,variantId:variant.id,format:barcodeFormat}):await readCall('ensureBarcode',{id:product.id,format:barcodeFormat});setBarcode(savedCode);}catch(error){return notify(error.message);}}
  const payload={productId:test?null:product?.id,productName:test?'TEST IMPRESSION':product?.name||'Produit',barcode:test?demoBarcode(barcodeFormat):savedCode,barcodeFormat,barcodePosition,template,price:test?0:price,brand:'CABALLERO',variantLabel:test?'':variantLabel,copies:test?1:+copies,width:+width,height:+height,gap:+gap,marginX:+marginX,marginY:+marginY,dpi:+dpi,printer};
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
        {variants.length>0&&<label>TAILLE / COULEUR<select value={variantId} onChange={event=>chooseVariant(event.target.value)}>{variants.map(item=><option key={item.id} value={item.id}>{[item.size,item.color].filter(Boolean).join(' / ')} — stock {item.stock}</option>)}</select></label>}
        <div className="labelFields three"><label>FORMAT DU CODE<select value={barcodeFormat} onChange={event=>changeFormat(event.target.value)}><option value="CODE128">Code 128</option><option value="EAN13">EAN-13</option><option value="EAN8">EAN-8</option></select></label><label>POSITION DU CODE<select value={barcodePosition} onChange={event=>setBarcodePosition(event.target.value)}><option value="left">À gauche</option><option value="center">Au centre</option><option value="right">À droite</option></select></label><label>STYLE DE L’ÉTIQUETTE<select value={template} onChange={event=>setTemplate(event.target.value)}><option value="caballero">Taille / couleur + prix + code</option><option value="barcode">Code-barres seul</option></select></label></div>
        <div className="labelCodeValue"><span>CODE ASSOCIÉ AU PRODUIT</span><b>{barcode||(barcodeLoading?'Génération du code-barres…':'Généré à l’impression')}</b></div>
        <h2>FORMAT ET IMPRESSION</h2>
        <div className="labelFields three dims"><label>LARGEUR (MM)<input type="number" min="20" max="82" step="0.1" value={width} onChange={e=>setWidth(e.target.value)}/></label><label>HAUTEUR (MM)<input type="number" min="10" max="200" step="0.1" value={height} onChange={e=>setHeight(e.target.value)}/></label><label>ÉCART (MM)<input type="number" min="0" max="20" step="0.1" value={gap} onChange={e=>setGap(e.target.value)}/></label></div>
        <div className="labelFields three dims"><label>MARGE GAUCHE/DROITE (MM)<input type="number" min="0" max="20" step="0.1" value={marginX} onChange={e=>setMarginX(e.target.value)}/></label><label>MARGE HAUT/BAS (MM)<input type="number" min="0" max="20" step="0.1" value={marginY} onChange={e=>setMarginY(e.target.value)}/></label><label>RÉSOLUTION (DPI)<select value={dpi} onChange={e=>setDpi(e.target.value)}><option value="203">203 DPI — RP80VI</option><option value="300">300 DPI</option><option value="600">600 DPI</option></select></label></div>
        <div className="labelFields two"><label>NOMBRE D’ÉTIQUETTES<input type="number" min="1" max="500" step="1" value={copies} onChange={e=>setCopies(e.target.value)}/><small>Le nombre imprimé est envoyé à l’imprimante.</small></label><label>IMPRIMANTE<div className="printerSelect"><select value={printer} onChange={e=>setPrinter(e.target.value)}><option value="">Boîte de dialogue Windows</option>{printers.map(item=><option key={item.name} value={item.name}>{item.name}{item.isDefault?' (par défaut)':''}</option>)}</select><button title="Actualiser les imprimantes" onClick={refreshPrinters}><RefreshCw size={15}/></button></div><small>RP80VI : mode étiquettes / TSPL requis.</small></label></div>
      </section>
      <section className="labelPreviewPanel">
        <h2>APERÇU AVANT IMPRESSION</h2>
        <div className="labelPreviewCanvas">
          <div className="labelRealPreview" style={{width:`${previewWidth*previewScale}px`,height:`${previewHeight*previewScale}px`}}>
            {previewHtml&&<iframe title="Aperçu réel de l’étiquette" srcDoc={previewHtml} sandbox="" scrolling="no" style={{width:`${previewWidth*96/25.4}px`,height:`${(previewHeight+previewGap)*96/25.4}px`,transform:`scale(${previewScale/(96/25.4)})`}}/>}
          </div>
          {!product&&<div className="labelEmpty"><Package size={25}/>Sélectionne un produit pour l’aperçu complet.</div>}
        </div>
        {barcodeError&&<p className="labelError">{barcodeError}</p>}
        <div className="labelDimensions">{width} × {height} MM · {formatName(barcodeFormat)} · {dpi} DPI · {copies} COPIE{+copies>1?'S':''}</div>
        <button className="labelPrintButton" disabled={busy||barcodeLoading||!product} onClick={()=>printLabels(false)}>{busy?<><LoaderCircle className="spin" size={17}/> IMPRESSION…</>:<><Printer size={17}/> IMPRIMER</>}</button>
        <button className="labelTestButton" disabled={busy} onClick={()=>printLabels(true)}>TEST IMPRESSION</button>
      </section>
    </div>
    <section className="labelHistoryPanel"><header><div><h2><Clock3 size={17}/> DERNIÈRES ÉTIQUETTES</h2><p>Les codes et réglages déjà envoyés, prêts à réimprimer.</p></div><button className="secondary" onClick={async()=>{try{setHistory(await readCall('labelHistory'));}catch(error){notify(error.message);}}}><RefreshCw size={14}/> Actualiser</button></header><div className="labelHistoryList">{history.map(item=><article key={item.id}><div><b>{item.product_name}</b><small>{item.barcode} · {formatName(item.barcode_format)} · {new Date(item.created_at).toLocaleString('fr-DZ')}</small></div><button className="secondary" disabled={busy} onClick={()=>reprint(item)}><Printer size={14}/> Réimprimer 1</button></article>)}{!history.length&&<p className="labelHistoryEmpty">Aucune étiquette imprimée pour le moment.</p>}</div></section>
  </div>;
}
