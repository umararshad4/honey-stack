export function dateControl(id='date'){
 if(!/^[A-Za-z][A-Za-z0-9_-]*$/.test(id))throw new TypeError('Use a unique alphanumeric date field ID');
 return `<button type="button" class="gbtn" id="${id}-trigger" popovertarget="${id}-pop">Choose date</button><div popover class="sa-popover sa-glass-surface" id="${id}-pop" aria-label="Choose a date"><div id="${id}-grid"></div></div>`;
}
export function bindDatePicker(scope,selected,onPick,{id='date',initialDate=new Date()}={}){
 const find=suffix=>scope.querySelector('#'+CSS.escape(id+'-'+suffix));
 const trigger=find('trigger'),popup=find('pop'),grid=find('grid');
 let cursor;
 const monthName=new Intl.DateTimeFormat('en-GB',{month:'long',year:'numeric'});
 const dateString=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
 function paint(focus=false){
   const previousMonth=grid.dataset.month;grid.dataset.month=String(cursor.getFullYear()*12+cursor.getMonth());
   const y=cursor.getFullYear(),m=cursor.getMonth(),offset=(new Date(y,m,1).getDay()+6)%7;
   const length=new Date(y,m+1,0).getDate(),days=Array.from({length},(_,i)=>{
    const d=new Date(y,m,i+1),iso=dateString(d);return `<button type="button" data-pick="${iso}" aria-label="${iso}" aria-pressed="${iso===selected()}" tabindex="${i+1===cursor.getDate()?0:-1}">${i+1}</button>`}).join('');
   grid.innerHTML=`<div class="calhead"><button type="button" class="gbtn" data-month="-1" aria-label="Previous month">‹</button><strong aria-live="polite">${monthName.format(cursor)}</strong><button type="button" class="gbtn" data-month="1" aria-label="Next month">›</button></div><div class="pickdates" role="group" aria-label="Calendar days">${['Mo','Tu','We','Th','Fr','Sa','Su'].map(s=>'<span>'+s+'</span>').join('')}${'<i></i>'.repeat(offset)}${days}</div>`;
   if(previousMonth && previousMonth!==grid.dataset.month && !matchMedia('(prefers-reduced-motion: reduce)').matches){
     const direction=Number(grid.dataset.month)>Number(previousMonth)?1:-1;
     grid.querySelector('.pickdates').animate([{opacity:.65,transform:'translateX('+direction*6+'px)'},{opacity:1,transform:'none'}],{duration:140,easing:'ease-out'});
   }
   if(focus)grid.querySelector('[data-pick][tabindex="0"]').focus();
 }
 popup.addEventListener('toggle',()=>{if(popup.matches(':popover-open')){const iso=selected();cursor=iso?new Date(iso+'T12:00:00'):new Date(initialDate);paint(true)}});
 grid.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
   if(b.dataset.month){cursor=new Date(cursor.getFullYear(),cursor.getMonth()+Number(b.dataset.month),1,12);paint();grid.querySelector('[data-month="'+b.dataset.month+'"]').focus()}
   if(b.dataset.pick){onPick(b.dataset.pick);popup.hidePopover();trigger.focus()}
 });
 grid.addEventListener('keydown',e=>{if(!e.target.matches('[data-pick]'))return;
   const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];if(!delta)return;e.preventDefault();cursor=new Date(e.target.dataset.pick+'T12:00:00');cursor.setDate(cursor.getDate()+delta);paint(true)});
}
