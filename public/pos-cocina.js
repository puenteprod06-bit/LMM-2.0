function renderKitchen(){
  const area=window._kitchenAreaFilter||"todas",status=window._kitchenStatusFilter||"all";
  let orders=S.orders.filter(o=>"delivered"!==o.status&&"cancelled"!==o.status);
  "all"!==status&&(orders=orders.filter(o=>o.status===status));
  orders.sort((a,b)=>a.createdAt-b.createdAt);

  const areaItems=S.orders.filter(o=>"delivered"!==o.status&&"cancelled"!==o.status)
    .flatMap(o=>(o.items||[]).filter(i=>{
      const a=(i.area||"cocina").toLowerCase();
      return "todas"===area||a===area;
    }));
  const count=st=>areaItems.filter(i=>(i.status||"pending")===st).length;

  let html=`
    <div class="kds-console">
      <div class="kds-console__brand">
        <span class="material-symbols-rounded kds-console__icon">cooking</span>
        <div class="kds-console__titles">
          <span class="kds-console__eyebrow">Flujo de preparación</span>
          <span class="kds-console__title">Cocina / Bar</span>
        </div>
        <span class="kds-console__scope">${areaItems.length} ítems en área</span>
      </div>
      <div class="kds-console__metrics">
        <div class="kds-console__metric kds-console__metric--pending"><strong>${count("pending")}</strong><span>Pendientes</span></div>
        <div class="kds-console__metric kds-console__metric--preparing"><strong>${count("preparing")}</strong><span>En fuego</span></div>
        <div class="kds-console__metric kds-console__metric--ready"><strong>${count("ready")}</strong><span>Listos</span></div>
      </div>
      <div class="kds-console__filters">
        <div class="kds-filter">
          <span class="kds-filter__label">Área de despacho</span>
          <div class="kds-filter__row">
            <button class="kds-area-btn ${"todas"===area?"is-active":""}" onclick="window._kitchenAreaFilter='todas'; render()">
              <span class="material-symbols-rounded">inventory_2</span> TODAS
            </button>
            <button class="kds-area-btn kds-area-btn--cocina ${"cocina"===area?"is-active":""}" onclick="window._kitchenAreaFilter='cocina'; render()">
              <span class="material-symbols-rounded">skillet</span> COCINA
            </button>
            <button class="kds-area-btn kds-area-btn--bar ${"bar"===area?"is-active":""}" onclick="window._kitchenAreaFilter='bar'; render()">
              <span class="material-symbols-rounded">local_bar</span> BAR
            </button>
          </div>
        </div>
        <div class="kds-filter">
          <span class="kds-filter__label">Estado de comanda</span>
          <div class="kds-filter__row kds-filter__row--status">
            <button class="kds-status-btn ${"all"===status?"is-active":""}" onclick="window._kitchenStatusFilter='all'; render()">TODOS</button>
            <button class="kds-status-btn ${"pending"===status?"is-active":""}" onclick="window._kitchenStatusFilter='pending'; render()">PENDIENTES</button>
            <button class="kds-status-btn ${"preparing"===status?"is-active":""}" onclick="window._kitchenStatusFilter='preparing'; render()"><span class="material-symbols-rounded">skillet</span> EN FUEGO</button>
            <button class="kds-status-btn ${"ready"===status?"is-active":""}" onclick="window._kitchenStatusFilter='ready'; render()"><span class="material-symbols-rounded">check_circle</span> LISTOS</button>
          </div>
        </div>
      </div>
    </div>
  `;

  if(0===orders.length){
    html+=`<div class="kitchen-empty-state kds-empty"><span class="material-symbols-rounded">filter_alt_off</span><h3>Sin comandas en este filtro</h3><p>Los pedidos activos aparecen acá en cuanto se envían a preparar.</p></div>`;
  }else{
    html+=`<div class="kitchen-grid kds-grid">`;
    orders.forEach(o=>{
      const items=o.items.filter(i=>{
        const a=(i.area||"cocina").toLowerCase();
        return "todas"===area||a===area;
      });
      if(0===items.length)return;

      const mins=Math.floor((Date.now()-o.createdAt)/6e4);
      const table=S.tables.find(t=>t.id===o.tableId);
      const placeHtml="dine-in"===o.type
        ? `<span class="kds-card__place-label">Mesa</span><strong class="kds-card__table-num">${escapeHtml(String(table?.numero||o.tableId||"-"))}</strong>`
        : o.type.toUpperCase();
      const pendingCount=items.filter(i=>"pending"===(i.status||"pending")).length;
      const preparingCount=items.filter(i=>"preparing"===i.status).length;
      const readyCount=items.filter(i=>"ready"===i.status).length;
      const collapsed=(window._kitchenCardCollapsed||{})[o.id]||!1;
      const hasBar=items.some(i=>"bar"===(i.area||"cocina").toLowerCase());

      let bulk="";
      if(pendingCount>0){
        bulk=`<button class="kds-bulk kds-bulk--prep" onclick="bulkUpdateKitchenStatus(${o.id}, '${area}', 'preparing')"><span class="material-symbols-rounded">skillet</span> PREPARAR TODO (${pendingCount})</button>`;
      }else if(preparingCount>0){
        bulk=`<button class="kds-bulk kds-bulk--ready" onclick="bulkUpdateKitchenStatus(${o.id}, '${area}', 'ready')"><span class="material-symbols-rounded">check_circle</span> LISTO TODO (${preparingCount})</button>`;
      }

      html+=`
        <article class="kitchen-card kds-card ${hasBar?"kds-card--bar":"kds-card--cocina"} ${mins>15?"kds-blink":""}">
          <span class="kds-card__rail"></span>
          <header class="kitchen-card-header ${o.status} kds-card__header" onclick="window._kitchenCardCollapsed=window._kitchenCardCollapsed||{}; window._kitchenCardCollapsed[${o.id}]=!window._kitchenCardCollapsed[${o.id}]; render()">
            <div class="kds-card__id">
              <span class="kds-card__num">#${o.id}</span>
              <span class="kds-card__place">${placeHtml}</span>
            </div>
            <div class="kds-card__headmeta">
              ${collapsed?`<span class="kds-card__summary">${items.length} items · ${readyCount}✓</span>`:""}
              <span class="timer kds-card__timer" style="margin:0">${mins}m</span>
              <span class="material-symbols-rounded kds-card__chevron">${collapsed?"expand_more":"expand_less"}</span>
            </div>
          </header>
          ${collapsed?"":`
          <div class="kitchen-card-body kds-card__body">
            ${items.map(i=>{
              const st=i.status||"pending";
              let action="";
              if("pending"===st){
                action=`<button class="ki-btn ki-btn-prep kds-item__btn kds-item__btn--prep" title="Preparar" onclick="updateItemStatus(${o.id}, ${i.id}, 'preparing')"><span class="material-symbols-rounded">skillet</span></button>`;
              }else if("preparing"===st){
                action=`<button class="ki-btn ki-btn-ready kds-item__btn kds-item__btn--ready" title="Listo" onclick="updateItemStatus(${o.id}, ${i.id}, 'ready')"><span class="material-symbols-rounded">check_circle</span></button>`;
              }else if("ready"===st){
                action='<button class="ki-btn ki-btn-done kds-item__btn kds-item__btn--done" title="Hecho" disabled><span class="material-symbols-rounded">done_all</span></button>';
              }
              const isBar="bar"===(i.area||"cocina").toLowerCase();
              return `
                <div class="kitchen-item ki-item-${st} kds-item kds-item--${st}">
                  <div class="kds-item__main ${"ready"===st?"is-ready":""}">
                    <span class="ki-qty kds-item__qty">${i.qty}</span>
                    <div class="kds-item__copy">
                      <span class="ki-name kds-item__name">${escapeHtml(i.name)}</span>
                      ${i.note?`<div class="kds-item__note">📝 ${escapeHtml(i.note)}</div>`:""}
                    </div>
                    <span class="badge ${isBar?"badge-blue":"badge-orange"} kds-item__area ${isBar?"kds-item__area--bar":"kds-item__area--cocina"}">${(i.area||"cocina").toUpperCase()}</span>
                  </div>
                  <div class="kds-item__actions">
                    ${"preparing"===st?'<span class="pulse-dot kds-item__pulse" style="background:#3498db"></span>':""}
                    ${action}
                  </div>
                </div>`;
            }).join("")}
          </div>
          <footer class="kitchen-card-footer kds-card__footer">
            <button class="kds-cancel" title="Cancelar pedido" onclick="confirmDialog('Cancelar Pedido','¿Seguro que querés cancelar este pedido?',()=>updOrderSt(${o.id},'cancelled'),{danger:true,confirmText:'Sí, cancelar'})"><span class="material-symbols-rounded">close</span></button>
            ${bulk}
          </footer>
          `}
        </article>`;
    });
    html+=`</div>`;
  }
  document.getElementById("content").innerHTML=html;
}
async function bulkUpdateKitchenStatus(e,t,n){try{(await fetch("/api/orders/update-bulk-items",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({orderId:e,area:t,status:n})})).ok&&("ready"===n&&POSSoundManager.play("orderReady"),await syncAppData(),render())}catch(e){console.error("Error masivo:",e)}}async function updateItemStatus(e,t,n){try{if((await fetch("/api/orders/update-item-status",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({itemId:t,status:n})})).ok){"ready"===n&&POSSoundManager.play("orderReady"),await syncAppData();const t=S.orders.find(t=>t.id===e);t.items.every(e=>"ready"===e.status)&&(await fetch("/api/orders/update-status",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:e,status:"ready"})}),await syncAppData()),render()}}catch(e){console.error("Error al actualizar item:",e)}}async function confirmLiberarMesa(e){const t=S.tables.find(t=>t.id===e);if(!t)return;const n=S.orders.filter(t=>t.tableId===e&&"delivered"!==t.status&&"cancelled"!==t.status),a=n.length>0;if(a&&"function"==typeof checkPermission){if(!await checkPermission("cancelar_orden"))return}const i=a?`¿Cancelar ${n.length} comanda(s) y liberar la Mesa <strong>${t.numero||t.id}</strong>?<br><small style="opacity:.75">Esta acción requiere PIN de supervisor.</small>`:`¿Liberar la Mesa <strong>${t.numero||t.id}</strong>?<br><small style="opacity:.75">No hay comandas activas.</small>`;confirmDialog("🏳️ Liberar Mesa",i,async()=>{try{if(a){if("function"==typeof verifySupervisorPin){if(!await verifySupervisorPin())return toast("❌ PIN incorrecto o cancelado","error")}for(const e of n)await fetch("/api/orders/update-status",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:e.id,status:"cancelled"})})}const e={...t,status:"free",waiterId:null,waiterName:null,openedAt:null,guests:null};await fetch("/api/tables/save",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(e)}),closeModal(),await syncAppData(),toast(`✅ Mesa ${t.numero||t.id} liberada correctamente`)}catch(e){toast("Error al conectar con el servidor","error")}},{danger:!0,confirmText:a?"Sí, cancelar y liberar":"Sí, liberar"})}async function updOrderSt(e,t){const n=S.orders.find(t=>t.id===e);if(n)try{await fetch("/api/orders/update-status",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:e,status:t})}),"cancelled"!==t&&"delivered"!==t||n.tableId&&n.tableId!==CAJA_TABLE_ID&&await setTableStatus(n.tableId,"free"),await syncAppData(),render(),toast(`Pedido #${e} actualizado`)}catch(e){toast("Error al actualizar estado","error")}}function openChargeFromKitchen(e){const t=S.orders.find(t=>t.id===e);if(!t)return;if(t.paymentMethod||"delivered"===t.status)return void printReceipt(t,0);const n=t.total;let a="";if(S.config.payMethods.cash&&(a+='<option value="cash">💵 Efectivo</option>'),S.config.payMethods.card&&(a+='<option value="card">💳 Tarjeta</option>'),S.config.payMethods.transfer&&(a+='<option value="transfer">📱 Transferencia</option>'),!a)return toast("No hay métodos de pago habilitados","error");openModal("Cobrar Pedido #"+e,`\n    <div style="margin-bottom:12px; font-size:0.9rem">\n        <strong>Pedido #${t.id}</strong> — ${(()=>{const e=S.tables.find(e=>e.id===t.tableId);return"dine-in"===t.type?"Mesa "+(e?.numero||t.tableId||"-"):"takeaway"===t.type?"Para Llevar":"Delivery"})()}\n    </div>\n    <div style="max-height:150px; overflow-y:auto; background:var(--bg3); padding:10px; border-radius:8px; margin-bottom:10px">\n        ${t.items.map(e=>`<div style="display:flex;justify-content:space-between;padding:2px 0;font-size:.8rem"><span>${e.qty}x ${escapeHtml(e.name)}</span><span>${fmt(e.lineTotal)}</span></div>`).join("")}\n    </div>\n    <div style="text-align:center; margin-bottom:16px; background:var(--bg3); padding:15px; border-radius:12px; border: 1px solid var(--accent-glow)">\n        <div class="report-label" style="font-size:0.7rem">TOTAL FINAL A COBRAR</div>\n        <div class="report-number" id="kds-final-total" style="color:var(--accent); font-size:1.8rem">${fmt(n)}</div>\n        <div id="kds-comm-note" style="font-size:0.75rem; font-weight:700; margin-top:4px"></div>\n    </div>\n    <div class="form-group">\n        <label>Método de Pago</label>\n        <select id="kpay-method" onchange="updateKitchenCommission(${n})">\n            ${a}\n        </select>\n    </div>\n    <div class="form-group">\n        <label>Monto Recibido</label>\n        <input type="number" id="kpay-recv" value="${n}" min="0" step="0.01" oninput="updateKitchenChange()">\n    </div>\n    <div id="kpay-chg" style="text-align:center; font-size:1rem; font-weight:700; color:var(--green); min-height:1.2em"></div>\n  `,`\n    <button class="btn btn-secondary" onclick="closeModal()">Cancelar</button>\n    <button class="btn btn-success" onclick="confirmKitchenPayment(${e}, ${n})"><span class="material-symbols-rounded">check_circle</span> Confirmar Cobro</button>\n  `),setTimeout(()=>updateKitchenCommission(n),50)}function updateKitchenCommission(e){const t=document.getElementById("kpay-method").value,n=S.config.commissions[t]||0,a=e*(n/100),i=e+a;document.getElementById("kds-final-total").textContent=fmt(i),document.getElementById("kpay-recv").value=i.toFixed(2);const o=document.getElementById("kds-comm-note");o.innerHTML=a>0?`<span style="color:var(--red)">+ ${fmt(a)} (Comisión ${n}%)</span>`:'<span style="color:var(--green)">Sin recargos</span>',updateKitchenChange()}function updateKitchenChange(){const e=document.getElementById("kds-final-total").textContent.replace(S.config.currency,"").replace(/\./g,"").replace(",",".").trim(),t=parseFloat(e)||0,n=(parseFloat(document.getElementById("kpay-recv").value.replace(",","."))||0)-t,a=document.getElementById("kpay-chg");n<0?(a.textContent="Monto insuficiente",a.style.color="var(--red)"):(a.textContent=`Cambio: ${fmt(n)}`,a.style.color="var(--green)")}async function confirmKitchenPayment(e,t){const n=document.getElementById("kpay-method").value,a=document.getElementById("kpay-recv").value.replace(",","."),i=parseFloat(a)||0,o=t*((S.config.commissions[n]||0)/100),s=t+o;if(i<s&&"cash"===n)return toast("Falta dinero para completar el cobro","error");try{const t=S.orders.find(t=>t.id===e);if(!t)return;{const __pk=await fetch("/api/orders/pay",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:e,method:n,total:s,commission:o})});if(!__pk.ok){const __ek=await __pk.json().catch(()=>({}));throw new Error((__ek&&__ek.error)||"No se pudo registrar el cobro")}}t.tableId&&t.tableId!==CAJA_TABLE_ID&&await setTableStatus(t.tableId,"free");const a="cash"===n?i-s:0;closeModal(),await syncAppData(),render(),toast(`Cobro #${e} exitoso`),setTimeout(()=>{const n={...t},i=a;window._lastKitchenOrder=n,window._lastKitchenChange=i,openModal("✅ Cobro Confirmado",`\n              <div style="text-align:center; padding:20px 10px">\n                <div style="font-size:3rem; margin-bottom:12px">💰</div>\n                <div style="font-weight:800; font-size:1.1rem; margin-bottom:6px">Pedido #${e} cobrado</div>\n                <div style="color:var(--text3); font-size:0.85rem; margin-bottom:20px">Total: <strong style="color:var(--accent)">${fmt(s)}</strong></div>\n                <button class="btn btn-primary w-full" onclick="(function(){ var t=window._lastKitchenOrder, c=window._lastKitchenChange; closeModal(); _autoImprimirTicket(t,c); })()">\n                  <span class="material-symbols-rounded">print</span> Imprimir Ticket\n                </button>\n              </div>\n            `,'<button class="btn btn-secondary" onclick="closeModal()">Cerrar sin imprimir</button>')},150)}catch(e){console.error(e),toast("Error al procesar pago","error")}}function processKitchenPayment(e,t){const n=document.getElementById("kpay-method").value,a=+document.getElementById("kpay-recv").value;if("cash"===n&&a<t)return toast("Monto insuficiente","error");const i=S.orders.find(t=>t.id===e);if(!i)return;if(i.status="delivered",i.paymentMethod=n,i.paidAt=now(),"takeaway"===i.type||"delivery"===i.type)updateCajaStatus();else if(i.tableId){const e=S.tables.find(e=>e.id===i.tableId);e&&!e.isCaja&&(e.status="free",e.orderId=null,e.openedAt=null)}const o="cash"===n?a-t:0;closeModal(),saveState(),render(),addNotif("💰",`Cobro #${i.id}: ${fmt(t)}`,"success"),toast(`Cobro #${i.id} — ${fmt(t)}`,"success"),printReceipt(i,o)}function isKitchenMode(){return location.search.includes("mode=kitchen")}function renderKDS(){document.body.innerHTML=`<div style="background:var(--bg);min-height:100vh;padding:20px">\n    <div style="display:flex;justify-content:space-between;align-items:center;padding:16px 20px;background:var(--bg2);border-radius:var(--radius);margin-bottom:20px">\n      <h1 style="font-size:1.3rem;background:linear-gradient(135deg,#e8edf5,var(--accent3));-webkit-background-clip:text;-webkit-text-fill-color:transparent">🧠 COCINA — ${S.config.name}</h1>\n      <div style="display:flex;gap:16px;align-items:center">\n        <div style="background:var(--bg3);padding:8px 16px;border-radius:8px;text-align:center"><div style="font-size:1.5rem;font-weight:800" id="kp">0</div><div style="font-size:.7rem;color:var(--text2)">PENDIENTES</div></div>\n        <div style="background:var(--bg3);padding:8px 16px;border-radius:8px;text-align:center"><div style="font-size:1.5rem;font-weight:800" id="kpr">0</div><div style="font-size:.7rem;color:var(--text2)">PREPARANDO</div></div>\n        <div style="background:var(--bg3);padding:8px 16px;border-radius:8px;text-align:center"><div style="font-size:1.5rem;font-weight:800" id="kr">0</div><div style="font-size:.7rem;color:var(--text2)">LISTOS</div></div>\n        <span id="clock" style="font-size:1.1rem;font-weight:700;color:var(--text2)"></span>\n      </div>\n    </div>\n    <div class="kitchen-grid" id="kds-grid"></div>\n  </div><div class="toast-container" id="toast-container"></div>`,updKDS(),setInterval(updKDS,3e3),kCh&&(kCh.onmessage=e=>{"new_order"===e.data.type&&(loadState(),updKDS(),playSound(),toast("Nuevo pedido!","warning"))})}function updKDS(){loadState();const e=S.orders.filter(e=>"pending"===e.status||"preparing"===e.status||"ready"===e.status).sort((e,t)=>e.createdAt-t.createdAt);$("kp")&&($("kp").textContent=e.filter(e=>"pending"===e.status).length),$("kpr")&&($("kpr").textContent=e.filter(e=>"preparing"===e.status).length),$("kr")&&($("kr").textContent=e.filter(e=>"ready"===e.status).length);const t=$("kds-grid");t&&(t.innerHTML=0===e.length?'<div style="text-align:center;padding:80px;color:var(--text3);grid-column:1/-1"><div style="font-size:4rem;margin-bottom:12px">👨‍🍳</div><h2>Esperando...</h2></div>':e.map(e=>{const t=Math.floor((now()-e.createdAt)/6e4),n=S.tables.find(t=>t.id===e.tableId),a="dine-in"===e.type?"MESA "+(n?.numero||e.tableId||"-"):"takeaway"===e.type?"🥡 LLEVAR":"🛵 DELIVERY";return`<div class="kitchen-card ${t>15?"kds-blink":""}"><div class="kitchen-card-header ${e.status}" style="font-size:1.1rem"><span>#${e.id} · ${a}</span><span class="timer" style="font-size:1rem;${t>20?"color:var(--red)":""}">${t}min</span></div>\n      <div class="kitchen-card-body" style="font-size:1rem">${e.items.map(e=>`<div class="kitchen-item" style="padding:10px 0"><span><span class="ki-qty" style="font-size:1rem;padding:4px 12px">${e.qty}</span> ${escapeHtml(e.emoji||"")} <strong>${escapeHtml(e.name)}</strong></span>${e.note?`<span style="color:var(--accent)">📝 ${escapeHtml(e.note)}</span>`:""}</div>`).join("")}</div>\n      <div class="kitchen-card-footer" style="padding:12px 16px">\n        ${"pending"===e.status?`<button class="btn btn-primary" style="font-size:1rem;padding:12px" onclick="kdsUpd(${e.id},'preparing')"><span class="material-symbols-rounded">skillet</span> PREPARAR</button><button class="btn btn-success" style="padding:12px" onclick="kdsChargeModal(${e.id})"><span class="material-symbols-rounded">credit_card</span> COBRAR</button><button class="btn btn-danger" style="padding:12px" onclick="kdsUpd(${e.id},'cancelled')">❌</button>`:""}\n        ${"preparing"===e.status?`<button class="btn btn-success" style="font-size:1rem;padding:12px" onclick="kdsUpd(${e.id},'ready()"><span class="material-symbols-rounded">check_circle</span> LISTO</button><button class="btn btn-primary" style="padding:12px" onclick="kdsChargeModal(${e.id})"><span class="material-symbols-rounded">credit_card</span> COBRAR</button>`:""}\n        ${"ready"===e.status?`<button class="btn btn-success" style="padding:12px" onclick="kdsChargeModal(${e.id})"><span class="material-symbols-rounded">credit_card</span> COBRAR</button>`:""}\n      </div></div>`}).join(""))}function kdsUpd(e,t){const n=S.orders.find(t=>t.id===e);n&&(n.status=t,saveState(),broadcast("status_update",{orderId:e,status:t}),playSound(),updKDS(),toast({preparing:"Preparando #"+e,ready:"#"+e+" LISTO!",delivered:"Entregado",cancelled:"Cancelado"}[t],"success"))}function kdsChargeModal(e){loadState();const t=S.orders.find(t=>t.id===e);if(!t)return;const n=t.total,a=document.createElement("div");a.style.cssText="position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:9999;display:flex;align-items:center;justify-content:center",a.innerHTML=`<div style="background:var(--bg2);padding:28px;border-radius:16px;width:360px;max-width:95vw">\n    <h3 style="margin-bottom:16px">💳 Cobrar Pedido #${t.id}</h3>\n    <div style="font-size:2rem;font-weight:800;color:var(--accent);text-align:center;margin-bottom:16px">$ ${n.toLocaleString("es-AR",{minimumFractionDigits:2})}</div>\n    <div style="margin-bottom:12px"><label style="font-size:.85rem;color:var(--text2)">Método</label><select id="kds-pay-m" style="width:100%;padding:10px;background:var(--bg3);border:1px solid var(--bg4);color:var(--text);border-radius:8px;margin-top:4px"><option value="cash">Efectivo</option><option value="card">Tarjeta</option><option value="transfer">Transferencia</option></select></div>\n    <div style="margin-bottom:12px"><label style="font-size:.85rem;color:var(--text2)">Recibido</label><input type="number" id="kds-recv" value="${n}" min="0" style="width:100%;padding:10px;background:var(--bg3);border:1px solid var(--bg4);color:var(--text);border-radius:8px;margin-top:4px" oninput="const c=this.value-${n};document.getElementById('kds-chg').textContent=c>=0?'Cambio: $'+c.toFixed(2):'Insuficiente';document.getElementById('kds-chg').style.color=c>=0?'var(--green)':'var(--red)'"></div>\n    <div id="kds-chg" style="text-align:center;font-weight:700;color:var(--green);margin-bottom:16px"></div>\n    <div style="display:flex;gap:8px"><button onclick="this.closest('[style*=fixed]').remove()" style="flex:1;padding:12px;background:var(--bg4);color:var(--text);border:none;border-radius:8px;cursor:pointer;font-size:1rem">Cancelar</button>\n    <button onclick="const m=document.getElementById('kds-pay-m').value;const r=+document.getElementById('kds-recv').value;if(m==='cash'&&r<${n}){alert('Monto insuficiente');return;}loadState();const o=S.orders.find(x=>x.id===${e});if(o){o.status='delivered';o.paymentMethod=m;if(o.type==='takeaway'||o.type==='delivery'){updateCajaStatus();}else if(o.tableId){const t=S.tables.find(x=>x.id===o.tableId);if(t&&!t.isCaja){t.status='free';t.orderId=null;t.openedAt=null;}}saveState();fetch('/api/orders/pay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:o.id,method:m,total:Number(o.total)||0})}).catch(function(){toast('Error al registrar cobro','error');});}this.closest('[style*=fixed]').remove();updKDS();" style="flex:1;padding:12px;background:var(--green);color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:1rem;font-weight:700"><span class="material-symbols-rounded">check_circle</span> COBRAR</button></div>\n  </div>`,document.body.appendChild(a)}function openKitchenDisplay(){const e=window.location.origin+"/index.html?mode=kitchen";window.open(e,"kitchenDisplay","width=1280,height=800,menubar=no,toolbar=no,location=no,status=no,scrollbars=yes")||toast("⚠️ Habilitá las ventanas emergentes en el navegador/Electron","error")}function renderKitchenDisplay(){window.render=function(){renderKitchen()};window.syncAppData;window.syncAppData=async function(){try{const e=await Promise.all([fetch("/api/orders"),fetch("/api/tables"),fetch("/api/config")]),t=await e[0].json(),n=await e[1].json(),a=await e[2].json();S.orders=t,S.tables=n,a&&a.restaurant_name&&(S.config.name=a.restaurant_name,S.config.taxRate=Number(a.taxRate)||0,S.config.currency=a.currency||"$",a.payMethods&&(S.config.payMethods=a.payMethods),a.commissions&&(S.config.commissions=a.commissions))}catch(e){console.warn("[KD] syncAppData error:",e.message)}};const e=document.getElementById("sidebar"),t=document.querySelector(".topbar");function n(){const e=document.getElementById("kd-clock");e&&(e.textContent=(new Date).toLocaleString("es-AR",{weekday:"short",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}))}function a(){const e=document.getElementById("kd-rest-name");e&&S.config&&S.config.name&&(e.textContent=S.config.name)}function i(){const e=S.orders.filter(e=>"pending"===e.status||"preparing"===e.status||"ready"===e.status),t=document.getElementById("kd-pending"),n=document.getElementById("kd-preparing"),a=document.getElementById("kd-ready");t&&(t.textContent=e.filter(e=>"pending"===e.status).length),n&&(n.textContent=e.filter(e=>"preparing"===e.status).length),a&&(a.textContent=e.filter(e=>"ready"===e.status).length)}async function o(){try{const[e,t,n]=await Promise.all([fetch("/api/orders").then(e=>e.json()),fetch("/api/tables").then(e=>e.json()),fetch("/api/config").then(e=>e.json())]);S.orders=e,S.tables=t,n&&n.restaurant_name&&(S.config.name=n.restaurant_name,S.config.taxRate=n.taxRate||0,S.config.currency=n.currency||"$"),a(),i(),renderKitchen()}catch(e){console.warn("[KD] Error sincronizando:",e.message)}}if(e&&(e.style.display="none"),t&&(t.style.display="none"),document.body.style.cssText="margin:0;padding:0;background:var(--bg);overflow:hidden",document.body.innerHTML=`
    <div id="kitchen-display-wrapper" class="kds-display">
      <header class="kds-display__header">
        <div class="kds-display__brand">
          <span class="material-symbols-rounded kds-display__brand-icon">cooking</span>
          <div>
            <span class="kds-display__eyebrow">Pantalla de preparación</span>
            <h1>COCINA / BAR — <span id="kd-rest-name">Restaurante</span></h1>
          </div>
        </div>
        <div class="kds-display__stats">
          <div class="kds-display__stat kds-display__stat--pending"><strong id="kd-pending">0</strong><span>Pendientes</span></div>
          <div class="kds-display__stat kds-display__stat--preparing"><strong id="kd-preparing">0</strong><span>En fuego</span></div>
          <div class="kds-display__stat kds-display__stat--ready"><strong id="kd-ready">0</strong><span>Listos</span></div>
          <span id="kd-clock" class="kds-display__clock"></span>
        </div>
      </header>
      <div id="kd-filters" class="kds-display__filters"></div>
      <div id="content" class="kds-display__content"></div>
    </div>
    <div class="toast-container" id="toast-container"></div>
  `,n(),setInterval(n,3e4),a(),i(),renderKitchen(),o(),setInterval(o,4e3),"undefined"!=typeof io)try{const e=io(window.location.origin);e.on("data_updated",()=>o()),e.on("new_order",()=>{o(),"function"==typeof playSound&&playSound()})}catch(e){}}window._kitchenAreaFilter="todas";
// v2.3.1 — Actualizar timers de cocina en tiempo real (cada 60s, sin re-render)
(function () {
  let _kitchenTimerTick = null;

  function _startKitchenTimers() {
    if (_kitchenTimerTick) clearInterval(_kitchenTimerTick);
    _kitchenTimerTick = setInterval(function () {
      // Solo correr si el panel de cocina está activo en el DOM
      const grid = document.querySelector('.kitchen-grid');
      if (!grid) return;

      grid.querySelectorAll('.kitchen-card').forEach(function (card) {
        // Obtener orderId desde el botón de cancelar del footer
        const cancelBtn = card.querySelector('[onclick*="updOrderSt"]');
        if (!cancelBtn) return;
        const m = (cancelBtn.getAttribute('onclick') || '').match(/updOrderSt\((\d+)/);
        if (!m) return;
        const orderId = parseInt(m[1]);
        const order = S.orders.find(function (o) { return o.id === orderId; });
        if (!order) return;

        const mins = Math.floor((Date.now() - order.createdAt) / 60000);
        const timerEl = card.querySelector('.timer');
        if (!timerEl) return;

        timerEl.textContent = mins + 'm';
        // Alerta visual si supera 20 min
        timerEl.style.color = mins > 20 ? 'var(--red)' : '';
        // kds-blink en la card si supera 15 min
        card.classList.toggle('kds-blink', mins > 15);
      });
    }, 60000);
  }

  // Arrancar timers cada vez que se llama a renderKitchen
  const _origRenderKitchen = window.renderKitchen;
  window.renderKitchen = function () {
    _origRenderKitchen.apply(this, arguments);
    _startKitchenTimers();
  };
})();