import { apiRequest, getSessionToken } from './auth-service.js';

type Work = {id:string; reference:string; address:string; status:string};
type Address = {id:number; address:string; district:string; restoredAt:string|null};
type Outage = {id:string; title:string; addresses:Address[]};
type Handover = {id:number; body:string; author:string; time:string; canAccept:boolean; acceptedBy:string|null};
type Incident = {id:string; title:string; revision:number; closedAt:string|null; work:Work[]; outages:Outage[];
  reports:{reference:string; summary:string; address:string}[]; handovers:Handover[]};

export function mountIncidentRegister(section:HTMLElement, orders:()=>Work[], selected:()=>string) {
  const launch = section.querySelector<HTMLButtonElement>('#incident-register')!;
  const dialog = document.createElement('dialog');
  dialog.className = 'incident-register';
  dialog.innerHTML = `<header><h2>Incident register</h2><button type="button" aria-label="Close register">×</button></header>
    <div class="incident-layout"><aside><label>Incident<select name="incident" size="7"></select></label>
    <p data-suggest></p><form data-action="new"><label>New incident<input name="title" maxlength="160" required></label><button>Open incident</button></form></aside>
    <article><h3 data-title>Select an incident</h3><p data-count></p><div data-work></div>
    <form data-action="link"><label>Work order<select name="orderId"></select></label><button>Link order</button></form>
    <details><summary>Report an interruption</summary><form data-action="outage"><label>Interruption title<input name="title" required maxlength="120"></label>
    <label>Addresses, one per line<textarea name="addresses" rows="3"></textarea></label><label>Include a district<select name="district"></select></label><button>Record interruption</button></form></details>
    <div data-outages></div><details><summary>Calls and shift handovers</summary><div data-reports></div><div data-notes></div>
    <form data-action="handover"><label>Notes for the next shift<textarea name="note" required maxlength="2000"></textarea></label><button>Hand over</button></form></details>
    <button type="button" data-close-incident>Close incident</button></article></div>
    <footer><span role="status" aria-live="polite"></span><button type="button" data-refresh>Refresh register</button></footer>`;
  document.body.append(dialog);
  const select=dialog.querySelector<HTMLSelectElement>('[name=incident]')!;
  const orderSelect=dialog.querySelector<HTMLSelectElement>('[name=orderId]')!;
  const status=dialog.querySelector<HTMLElement>('[role=status]')!;
  const node=(selector:string)=>dialog.querySelector<HTMLElement>(selector)!;
  let current:Incident|null=null, generation=0, busy=false, selectedLinked=false;
  function option(value:string, text:string) { return new Option(text,value); }
  function line(parent:HTMLElement, text:string) {
    const row=document.createElement('p'); row.textContent=text; parent.append(row); return row;
  }
  function action(parent:HTMLElement,text:string,data:Record<string,unknown>) {
    const button=document.createElement('button'); button.type='button'; button.textContent=text;
    button.onclick=()=>void submit(data); parent.append(button);
  }
  function draw(record:Incident|null) {
    current=record;
    node('article').hidden=!record;
    if (!record) return;
    node('[data-title]').textContent=record.title;
    const affected=record.outages.flatMap(o=>o.addresses);
    node('[data-count]').textContent=[record.closedAt?'Closed':'Open',record.work.length+' work order'+(record.work.length===1?'':'s'),affected.filter(a=>!a.restoredAt).length+' awaiting restoration'].join(' · ');
    const work=node('[data-work]'), outages=node('[data-outages]'), notes=node('[data-notes]'), reports=node('[data-reports]');
    for (const el of [work,outages,notes,reports]) el.replaceChildren();
    record.work.forEach(w=>line(work,w.reference+' · '+w.address+' · '+w.status));
    const available=orders().filter(w=>!record.work.some(item=>item.id===w.id));
    orderSelect.replaceChildren(...available.map(w=>option(w.id,w.reference+' · '+w.address)));
    if (available.some(w=>w.id===selected())) orderSelect.value=selected();
    node('[data-action=link]').hidden=!available.length || !!record.closedAt;
    record.outages.forEach(o=>{
      const group=document.createElement('details');
      const head=document.createElement('summary'); head.textContent=o.title+' · '+o.addresses.filter(a=>a.restoredAt).length+'/'+o.addresses.length+' restored';
      group.append(head); outages.append(group);
      o.addresses.forEach(a=>{
        const row=line(group,[a.district,a.address].filter(Boolean).join(' · '));
        if (a.restoredAt) row.append(' · restored '+new Date(a.restoredAt).toLocaleString());
        else action(row,'Restore address',{action:'restore',addressId:a.id});
      });
    });
    record.reports.forEach(r=>line(reports,r.reference+' · '+r.address+' · '+r.summary));
    record.handovers.forEach(h=>{
      const row=line(notes,h.author+' · '+new Date(h.time).toLocaleString()+' · '+h.body);
      if (h.acceptedBy) row.append(' · accepted by '+h.acceptedBy);
      else if (h.canAccept && !record.closedAt) action(row,'Accept handover',{action:'accept',handoverId:h.id});
    });
    node('[data-action=outage]').hidden=!!record.closedAt;
    node('[data-action=handover]').hidden=!!record.closedAt;
    node('[data-close-incident]').hidden=!!record.closedAt;
  }
  async function load(id=select.value) {
    const token=++generation;
    try {
      const list=await apiRequest('/api/incidents?order='+encodeURIComponent(selected()));
      if (token!==generation) return;
      selectedLinked=!!list.linked;
      select.replaceChildren(...list.items.map((r:Incident)=>option(r.id,(r.closedAt?'Closed · ':'')+r.title)));
      dialog.querySelector<HTMLSelectElement>('[name=district]')!.replaceChildren(option('','Individual addresses only'),...list.districts.map((d:string)=>option(d,d)));
      node('[data-suggest]').textContent=list.candidates.length && !list.linked ? 'Same service address: '+list.candidates.map((r:Incident)=>r.title).join(', ') : '';
      if (!id) id=list.linked || list.candidates[0]?.id || '';
      if (list.items.some((r:Incident)=>r.id===id)) select.value=id;
      else if (select.options.length) select.selectedIndex=0;
      const record=select.value?await apiRequest('/api/incidents/'+select.value):null;
      if (token===generation) {draw(record);status.textContent=record?'':'Open an incident to begin.';}
    } catch(error) {if(token===generation) status.textContent=String(error instanceof Error?error.message:error);}
  }
  async function submit(body:Record<string,unknown>,form?:HTMLFormElement) {
    if (busy) return;
    const create=body.action==='new', id=current?.id;
    if (!create && !id) return;
    busy=true; select.disabled=true; status.textContent='Saving…';
    try {
      const record=await apiRequest('/api/incidents'+(create?'':'/'+id),{method:'POST',body:JSON.stringify({...body,revision:current?.revision})});
      form?.reset(); if(form?.dataset.action==='outage') form.closest('details')!.open=false; await load(record.id); status.textContent='Saved.';
    } catch(error) {status.textContent=String(error instanceof Error?error.message:error);}
    finally {busy=false;select.disabled=false;}
  }
  dialog.querySelectorAll<HTMLFormElement>('form').forEach(form=>form.onsubmit=e=>{
    e.preventDefault(); const body:Record<string,unknown>=Object.fromEntries(new FormData(form));
    body.action=form.dataset.action;
    if (body.action==='outage') body.addresses=String(body.addresses).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    if (body.action==='new' && selected() && !selectedLinked) body.orderId=selected();
    void submit(body,form);
  });
  select.onchange=()=>{draw(null);void load();};
  node('[data-refresh]').onclick=()=>void load();
  node('[data-close-incident]').onclick=()=>void submit({action:'close'});
  node('header button').onclick=()=>dialog.close();
  launch.onclick=()=>{dialog.showModal();void load('');};
  return ()=>{launch.hidden=!getSessionToken();};
}
