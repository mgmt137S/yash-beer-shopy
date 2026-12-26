import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createWorker } from 'tesseract.js';
import { Camera, ScanLine, Upload, X, RotateCw, Crop, LoaderCircle, CheckCircle2, AlertTriangle, FileText, History, Plus, Trash2, RefreshCw } from 'lucide-react';

const money = value => '₹' + Number(value || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
import { moneyToNumber as numberFrom, cleanProductText as clean, parseSupplierBill as parseBill, calculatePurchaseCosts, validateSupplierPurchase } from './purchase-utils.js';

export function PurchaseBillScanner({supabase,products=[],isAdmin=false,onSaved=()=>{}}) {
  const [open,setOpen]=useState(false),[mode,setMode]=useState('menu'),[file,setFile]=useState(null),[preview,setPreview]=useState(''),[rotation,setRotation]=useState(0),[cropMargin,setCropMargin]=useState(2.5);
  const [busy,setBusy]=useState(false),[progress,setProgress]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [supplier,setSupplier]=useState(''),[invoiceNumber,setInvoiceNumber]=useState(''),[invoiceDate,setInvoiceDate]=useState(''),[documentType,setDocumentType]=useState('invoice'),[documentTypeVerified,setDocumentTypeVerified]=useState(false),[creditMemoStockReturnConfirmed,setCreditMemoStockReturnConfirmed]=useState(false);
  const [totalAmount,setTotalAmount]=useState(''),[additionalCharges,setAdditionalCharges]=useState('0'),[notes,setNotes]=useState(''),[rows,setRows]=useState([]),[history,setHistory]=useState([]);
  const [rawText,setRawText]=useState('');
  const inputRef=useRef(null),workerRef=useRef(null),canvasRef=useRef(null),reviewRef=useRef(null);
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview);if(workerRef.current)workerRef.current.terminate().catch(()=>{})},[preview]);
  const subtotal=useMemo(()=>rows.reduce((sum,row)=>sum+numberFrom(row.product_amount),0),[rows]);
  const validRows=rows.filter(row=>row.product_id && (Number(row.cases)>0 || Number(row.bottles)>0));
  const duplicateMatch=history.find(item=>clean(item.supplier)===clean(supplier)&&clean(item.invoice_number)===clean(invoiceNumber));
  const updateRow=(id,patch)=>setRows(current=>current.map(row=>{
    if(row.id!==id)return row;
    const next={...row,...patch};
    if(['cases','bottles','rate_per_case','product_id'].some(key=>Object.prototype.hasOwnProperty.call(patch,key))){
      const product=products.find(p=>p.id===next.product_id),capacity=Number(product?.case_capacity||0),rate=numberFrom(next.rate_per_case);
      if(capacity>0&&rate>0)next.product_amount=Number((rate*Number(next.cases||0)+(rate/capacity)*Number(next.bottles||0)).toFixed(2));
    }
    return next;
  }));
  const clearDraft=()=>{setFile(null);setPreview('');setRotation(0);setCropMargin(2.5);setSupplier('');setInvoiceNumber('');setInvoiceDate('');setDocumentType('invoice');setDocumentTypeVerified(false);setCreditMemoStockReturnConfirmed(false);setTotalAmount('');setAdditionalCharges('0');setNotes('');setRows([]);setRawText('');setError('');setNotice('');setProgress('')};
  const chooseFile=e=>{const selected=e.target.files?.[0];if(!selected)return;if(!selected.type.startsWith('image/')){setError('Please choose an image file.');return;}if(selected.size>15*1024*1024){setError('Image is too large. Choose a photo under 15 MB.');return;}if(preview)URL.revokeObjectURL(preview);setFile(selected);setPreview(URL.createObjectURL(selected));setRotation(0);setError('');setMode('capture');e.target.value='';};
  const getProcessedImage=async(crop=false)=>{
    if(!file)throw new Error('Choose or capture a bill photo first.');
    const image=new Image();image.src=preview;await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('Could not open this image.'))});
    const sideways=rotation%180!==0,canvas=document.createElement('canvas');
    const width=sideways?image.height:image.width,height=sideways?image.width:image.height;
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d');ctx.translate(width/2,height/2);ctx.rotate(rotation*Math.PI/180);ctx.drawImage(image,-image.width/2,-image.height/2);
    if(crop){const marginX=Math.round(width*cropMargin/100),marginY=Math.round(height*cropMargin/100),cropped=document.createElement('canvas');cropped.width=width-2*marginX;cropped.height=height-2*marginY;cropped.getContext('2d').drawImage(canvas,marginX,marginY,cropped.width,cropped.height,0,0,cropped.width,cropped.height);return await new Promise(resolve=>cropped.toBlob(resolve,'image/jpeg',.88));}
    return await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.88));
  };
  const rotate=()=>setRotation(value=>(value+90)%360);
  const getTableCrop = async blob => {
    const url=URL.createObjectURL(blob);
    try{
      const image=new Image();image.src=url;
      await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('Could not prepare the bill table crop.'))});
      // Focus on the printed product table rather than a large blank lower-page area.
      // This crop works across portrait and rotated landscape supplier bills.
      const sx=Math.round(image.width*.025),sy=Math.round(image.height*.26);
      const sw=Math.round(image.width*.95),sh=Math.round(image.height*.22);
      const canvas=document.createElement('canvas');canvas.width=3600;canvas.height=Math.round(3600*sh/sw);
      canvas.getContext('2d').drawImage(image,sx,sy,sw,sh,0,0,canvas.width,canvas.height);
      return await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
    }finally{URL.revokeObjectURL(url)}
  };
  const cropAndRecognize=async()=>{
    setBusy(true);setError('');setProgress('Preparing image locally…');
    try{
      const imageBlob=await getProcessedImage(true);
      setProgress('Reading bill on this device. The photo is not uploaded…');
      const worker=await createWorker('eng',1,{logger:m=>{if(m.status==='recognizing text')setProgress('Reading bill… '+Math.round((m.progress||0)*100)+'%')}});
      workerRef.current=worker;
      const fullResult=await worker.recognize(imageBlob);
      await worker.setParameters({tessedit_pageseg_mode:'6'});
      const tableBlob=await getTableCrop(imageBlob);
      const tableResult=await worker.recognize(tableBlob);
      const text=[fullResult.data?.text||'',tableResult.data?.text||''].filter(Boolean).join('\n[[TABLE OCR]]\n');
      setRawText(text);
      const parsed=parseBill(text,products);
      setSupplier(parsed.supplier);setInvoiceNumber(parsed.invoice_number);setInvoiceDate(parsed.invoice_date);
      setDocumentType(parsed.document_type);setDocumentTypeVerified(false);setTotalAmount(parsed.total_amount?String(parsed.total_amount):'');
      const sum=parsed.rows.reduce((a,r)=>a+Number(r.product_amount||0),0);
      setAdditionalCharges(parsed.additional_charges>0?String(parsed.additional_charges.toFixed(2)):(parsed.total_amount>sum?String((parsed.total_amount-sum).toFixed(2)):'0'));
      setRows(parsed.rows);setMode('review');
      setNotice(parsed.rows.length?'OCR finished. Review every field before confirming.':'Text was read, but no product rows were confidently detected. Add product lines manually.');
      await worker.terminate();workerRef.current=null;
    }catch(e){if(workerRef.current){await workerRef.current.terminate().catch(()=>{});workerRef.current=null;}setError(e?.message||'OCR could not read this photo. You can enter the bill manually.');setMode('review');}
    finally{setBusy(false);setProgress('')}
  };
  const addManualRow=()=>setRows(current=>[...current,{id:'manual-'+Date.now(),extracted_name:'',product_id:'',size_ml:'',cases:0,bottles:0,rate_per_case:0,product_amount:0,matched:false,confidence:'Manual entry — choose a product'}]);
  const loadHistory=async()=>{
    setBusy(true);setError('');
    try{const {data,error:dbError}=await supabase.from('purchase_invoices').select('*').order('invoice_date',{ascending:false}).limit(50);if(dbError)throw dbError;setHistory(data||[]);setMode('history');}
    catch(e){setError(e?.message||'Could not load purchase history.');}
    finally{setBusy(false)}
  };
  const confirm=async()=>{
    if(!isAdmin) return setError('Only Super Admin can confirm supplier purchases.');
    if(!supplier.trim()||!invoiceNumber.trim()||!invoiceDate) return setError('Supplier, invoice number and invoice date are required.');
    if(!documentTypeVerified) return setError('Check the original paper and confirm whether it is a Tax Invoice or Credit Memo before updating stock.');
    if(documentType==='credit_memo'&&!creditMemoStockReturnConfirmed) return setError('A Credit Memo reduces Godown stock. Confirm that these goods were physically returned to the supplier before continuing.');
    if(duplicateMatch) return setError('This supplier and invoice number already exist in Purchase History. Stock was not changed.');
    if(validRows.length!==rows.length) return setError('Match every product and enter its quantity before confirming. Unmatched rows cannot update stock.');
    const total=numberFrom(totalAmount),charges=numberFrom(additionalCharges);
    const validationErrors=validateSupplierPurchase({supplier,invoiceNumber,invoiceDate,rows,totalAmount:total,additionalCharges:charges,documentType});
    if(validationErrors.length) return setError(validationErrors[0]);
    const payload=validRows.map(row=>({product_id:row.product_id,size_ml:Number(row.size_ml),cases:Number(row.cases||0),bottles:Number(row.bottles||0),rate_per_case:numberFrom(row.rate_per_case),product_amount:numberFrom(row.product_amount)}));
    setBusy(true);setError('');
    try{
      const {data,error:rpcError}=await supabase.rpc('confirm_supplier_invoice_purchase',{
        p_supplier:supplier.trim(),p_invoice_number:invoiceNumber.trim(),p_invoice_date:invoiceDate,
        p_total_amount:total,p_additional_charges:charges,p_document_type:documentType,p_lines:payload,p_notes:notes
      });
      if(rpcError)throw rpcError;
      setNotice(documentType==='invoice'?'Purchase confirmed. Godown stock and purchase cost updated.':'Credit memo confirmed. Godown stock reduced; purchase cost was not changed.');
      await onSaved();clearDraft();setNotice(documentType==='invoice'?'Purchase confirmed. Godown stock and purchase cost updated.':'Credit memo confirmed. Godown stock reduced; purchase cost was not changed.');setMode('menu');
    }catch(e){setError(e?.message||'Purchase could not be saved. No partial stock update was committed.');}
    finally{setBusy(false)}
  };
  if(!isAdmin)return null;
  return <>
    <button type="button" className="secondary purchase-scan-trigger" onClick={()=>{setOpen(true);setMode('menu');setError('');supabase.from('purchase_invoices').select('*').order('invoice_date',{ascending:false}).limit(50).then(({data})=>setHistory(data||[]));}} title="Scan supplier bill"><ScanLine size={16}/><span>Scan Bill</span></button>
    {open&&<div className="purchase-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy){setOpen(false);clearDraft();}}}>
      <section className="purchase-modal" role="dialog" aria-modal="true" aria-label="Smart purchase entry">
        <div className="purchase-modal-head"><div><small>YASH BEER SHOP</small><h2>Smart Purchase Entry</h2></div><button className="icon-btn" onClick={()=>{setOpen(false);clearDraft()}} aria-label="Close"><X size={19}/></button></div>
        {error&&<div className="purchase-alert error"><AlertTriangle size={16}/>{error}</div>}
        {notice&&<div className="purchase-alert success"><CheckCircle2 size={16}/>{notice}</div>}
        {mode==='menu'&&<div className="purchase-menu">
          <button onClick={()=>{clearDraft();setMode('capture')}}><Camera/><span><b>Scan Supplier Bill</b><small>Take a photo or choose from gallery</small></span></button>
          <button onClick={loadHistory}><History/><span><b>Purchase History</b><small>Open previously confirmed supplier bills</small></span></button>
          <p>Photos are processed in your browser. They are not saved to Supabase.</p>
        </div>}
        {mode==='capture'&&<div className="purchase-capture">
          {!preview?<><div className="purchase-upload-zone"><Camera size={32}/><b>Capture supplier bill</b><span>Use your phone camera or select an existing photo.</span><button className="primary" onClick={()=>inputRef.current?.click()}><Camera size={17}/> Open Camera / Gallery</button></div></>:
          <><div className="purchase-image-wrap"><img src={preview} alt="Supplier bill preview" style={{transform:'rotate('+rotation+'deg)'}}/></div><div className="purchase-image-tools"><button className="secondary" onClick={rotate}><RotateCw size={16}/> Rotate</button><button className="secondary" onClick={()=>inputRef.current?.click()}><RefreshCw size={16}/> Retake / Change</button><button className="primary" disabled={busy} onClick={cropAndRecognize}>{busy?<LoaderCircle className="spin"/>:<ScanLine size={16}/>} Read Bill</button></div><label className="purchase-crop-control"><Crop size={15}/> Crop edges <input type="range" min="0" max="12" step="0.5" value={cropMargin} onChange={e=>setCropMargin(Number(e.target.value))}/><span>{cropMargin.toFixed(1)}%</span></label></>}
          <input ref={inputRef} hidden type="file" accept="image/*" capture="environment" onChange={chooseFile}/>
          {busy&&<p className="purchase-progress"><LoaderCircle className="spin" size={16}/>{progress}</p>}
          <p className="purchase-hint">Tip: keep the full invoice flat, bright and in focus. If OCR misses anything, you can type it manually.</p>
        </div>}
        {mode==='review'&&<div className="purchase-review" ref={reviewRef}>
          <div className="purchase-form-grid">
            <label>Supplier<input value={supplier} onChange={e=>setSupplier(e.target.value)} placeholder="Supplier name"/></label>
            <label>Invoice / Memo No.<input value={invoiceNumber} onChange={e=>setInvoiceNumber(e.target.value)} placeholder="Invoice number"/></label>
            <label>Date<input type="date" value={invoiceDate} onChange={e=>setInvoiceDate(e.target.value)}/></label>
            <label>Document type<select value={documentType} onChange={e=>{setDocumentType(e.target.value);setDocumentTypeVerified(false);setCreditMemoStockReturnConfirmed(false);}}><option value="invoice">Tax Invoice — add Godown stock</option><option value="credit_memo">Credit Memo — reduce Godown stock</option></select></label>
          </div>
          <label className="purchase-document-check"><input type="checkbox" checked={documentTypeVerified} onChange={e=>setDocumentTypeVerified(e.target.checked)}/> I checked the original paper and verified its document type.</label>
          {documentType==='credit_memo'&&<><div className="purchase-alert warning"><AlertTriangle size={16}/>Credit Memo mode reduces Godown stock for the quantities below. It does not change purchase cost. Only continue if these goods were physically returned to the supplier.</div><label className="purchase-document-check"><input type="checkbox" checked={creditMemoStockReturnConfirmed} onChange={e=>setCreditMemoStockReturnConfirmed(e.target.checked)}/> I confirm these quantities were physically returned and must be deducted from Godown stock.</label></>}
          <div className="purchase-lines-head"><div><b>Product lines</b><small>{rows.length} detected / entered · {validRows.length} matched</small></div><button className="secondary" onClick={addManualRow}><Plus size={15}/> Add product</button></div>
          <div className="purchase-table-wrap"><table className="purchase-table"><thead><tr><th>Product / Match</th><th>Size</th><th>Cases</th><th>Loose</th><th>Rate / Case</th><th>Amount</th><th></th></tr></thead><tbody>
            {rows.map(row=>{const product=products.find(p=>p.id===row.product_id);const capacity=Number(product?.case_capacity||0);const qty=Number(row.cases||0)*capacity+Number(row.bottles||0);const costs=calculatePurchaseCosts({productAmount:row.product_amount,additionalCharges,subtotal,quantity:qty,caseCapacity:capacity,ratePerCase:row.rate_per_case});return <tr key={row.id}>
              <td><select value={row.product_id} onChange={e=>{const p=products.find(x=>x.id===e.target.value);updateRow(row.id,{product_id:e.target.value,size_ml:p?.size_ml||row.size_ml,matched:!!p,confidence:p?'Manually matched':'Unmatched product'});}}><option value="">Unmatched — choose product</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.size_ml}ml</option>)}</select><small className={row.uncertain?'match-bad':row.product_id?'match-good':'match-bad'}>{row.confidence}</small><input value={row.extracted_name} onChange={e=>updateRow(row.id,{extracted_name:e.target.value,product_id:''})} placeholder="Bill product name / edit OCR text"/></td>
              <td><input className="tiny-number" type="number" value={row.size_ml} onChange={e=>updateRow(row.id,{size_ml:e.target.value})}/></td>
              <td><input className="tiny-number" type="number" min="0" value={row.cases} onChange={e=>updateRow(row.id,{cases:e.target.value})}/></td>
              <td><input className="tiny-number" type="number" min="0" value={row.bottles} onChange={e=>updateRow(row.id,{bottles:e.target.value})}/></td>
              <td><input className="tiny-number" type="number" min="0" step=".01" value={row.rate_per_case} onChange={e=>updateRow(row.id,{rate_per_case:e.target.value})}/></td>
              <td><input className="tiny-number" type="number" min="0" step=".01" value={row.product_amount} onChange={e=>updateRow(row.id,{product_amount:e.target.value})}/><small>{product&&capacity?'Basic '+money(costs.basicCase)+' / case · '+money(costs.basicBottle)+' / bottle · Landed '+money(costs.landedCase)+' / case · '+money(costs.landedBottle)+' / bottle':''}</small></td>
              <td><button className="icon-btn" onClick={()=>setRows(current=>current.filter(x=>x.id!==row.id))} aria-label="Remove line"><Trash2 size={15}/></button></td>
            </tr>})}
            {!rows.length&&<tr><td colSpan="7">No product lines detected. Add a product manually.</td></tr>}
          </tbody></table></div>
          <div className="purchase-cost-grid">
            <label>Product subtotal (₹)<input value={subtotal.toFixed(2)} readOnly/></label>
            <label>Additional charges (₹)<input type="number" min="0" step=".01" value={additionalCharges} onChange={e=>setAdditionalCharges(e.target.value)}/></label>
            <label>Final invoice amount (₹)<input type="number" min="0" step=".01" value={totalAmount} onChange={e=>setTotalAmount(e.target.value)}/></label>
          </div>
          {totalAmount&&Math.abs(numberFrom(totalAmount)-(subtotal+numberFrom(additionalCharges)))>1&&<div className="purchase-alert warning"><AlertTriangle size={16}/>Amounts do not balance yet. Correct product amounts or additional charges before confirming.</div>}<div className="purchase-cost-note">Landed unit cost = (product amount + proportionate additional charges) ÷ received bottles. Basic cost per case/bottle and landed cost are recalculated from the product's saved case capacity. Check taxes and charges before confirming.</div>
          <label className="purchase-notes-label">Notes / charge details<input value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Optional notes"/></label>
          {duplicateMatch&&<div className="purchase-alert error"><AlertTriangle size={16}/>Possible duplicate: this supplier and invoice number already exist.</div>}
          <div className="purchase-review-actions"><button className="secondary" onClick={()=>reviewRef.current?.scrollIntoView({behavior:'smooth',block:'start'})}>EDIT DETAILS</button><button className="primary" disabled={busy||!validRows.length||!!duplicateMatch||(documentType==='credit_memo'&&!creditMemoStockReturnConfirmed)} onClick={confirm}>{busy?<LoaderCircle className="spin"/>:<CheckCircle2 size={17}/>} Confirm &amp; Update Stock</button></div>
        </div>}
        {mode==='history'&&<div className="purchase-history"><div className="purchase-lines-head"><b>Purchase History</b><button className="secondary" onClick={loadHistory}><RefreshCw size={15}/> Refresh</button></div>{busy?<p>Loading…</p>:history.length?<div className="purchase-history-list">{history.map(item=><details key={item.id} className="purchase-history-item"><summary><div><b>{item.supplier}</b><small>{item.invoice_number} · {item.invoice_date} · {item.document_type==='credit_memo'?'Credit Memo':'Tax Invoice'}</small></div><strong>{money(item.total_amount)}</strong></summary><div className="purchase-history-detail">{(item.line_details||[]).map((line,index)=><div key={index}><b>{line.product_name} · {line.size_ml}ml</b><span>{line.cases} cases + {line.bottles} loose · {line.quantity_units} bottles</span><span>Rate/case: {money(line.rate_per_case)} · Product amount: {money(line.product_amount)} · Allocated charges: {money(line.allocated_charges)}</span><span>{line.landed_unit_cost==null?'Credit memo — no cost update':'Landed cost/bottle: '+money(line.landed_unit_cost)}</span></div>)}</div></details>)}</div>:<p className="purchase-hint">No confirmed purchase documents yet.</p>}<button className="secondary" onClick={()=>setMode('menu')}>Back</button></div>}
      </section>
    </div>}
  </>;
}
