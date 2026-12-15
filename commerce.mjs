import {randomUUID} from 'node:crypto';
export const ADMIN_IDS = new Set([6405264671,8147223766]);
export const isAdmin = u => !!u&&!u.banned&&ADMIN_IDS.has(Number(u.telegram_id));
export const packs = Object.freeze([{lumo:100,stars:50},{lumo:250,stars:120},{lumo:600,stars:280},{lumo:1500,stars:650}]);
const botLink='https://t.me/BaleGram_Number_bot';
export const enabled=()=>process.env.BALE_STARS_ENABLED==='true';
const cleanNum=n=>String(n||'').replace(/\s/g,'');
const validNum=n=>/^\+\d{1,12}$/.test(n);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
export function commerce({db,tg,fail}){
 async function targetFor(input){
  const s=cleanNum(input);let rows;
  if(validNum(s)){const [n]=await db('bale_numbers?number=eq.'+encodeURIComponent(s)+'&select=owner_id');if(!n)throw fail('Номер не найден',404);rows=await db('bale_users?id=eq.'+n.owner_id)}
  else if(/^\d{1,16}$/.test(s)&&Number.isSafeInteger(Number(s)))rows=await db('bale_users?telegram_id=eq.'+s);
  else throw fail('Введите Telegram ID или внутренний номер с +');
  if(!rows.length)throw fail('Аккаунт не найден',404);return rows[0];
 }
 async function admin(a,b){
  if(!isAdmin(a))throw fail('Нет доступа',403);
  if(b.action==='dashboard'){
   const [log,orders]=await Promise.all([db('bale_admin_log?order=created_at.desc&limit=25&select=action,detail,created_at,actor_id,target_id'),db('bale_star_orders?status=in.(authorized,review)&order=created_at.desc&limit=25&select=id,kind,number,stars,status,created_at')]);
   return {log,orders};
  }
  const t=await targetFor(b.target??a.telegram_id);
  if(b.action==='inspect')return {target:{telegramId:t.telegram_id,isAdmin:isAdmin(t),name:t.display_name,username:t.username,banned:t.banned,balance:t.balance,premium:Date.parse(t.premium_until)>Date.now(),numbers:await db('bale_numbers?owner_id=eq.'+t.id+'&select=number,rarity,owner_badge&order=created_at.desc')}};
  if(b.action==='nft'){
   await db('rpc/bale_admin_issue_pig','POST',{p_actor:a.id,p_recipient:t.id});
  }else if(b.action==='number'){
   const n=cleanNum(b.number);if(!validNum(n)||!Number.isInteger(b.r)||b.r<0||b.r>3)throw fail('Номер: + и 1–12 цифр, редкость 0–3');
   await db('rpc/bale_issue_number','POST',{p_actor:a.id,p_owner:t.id,p_number:n,p_rarity:b.r,p_source:'admin'});
  }else if(b.action==='owner'){
   if(!isAdmin(t))throw fail('Owner доступен только номерам администратора',403);
   const n=cleanNum(b.number);if(!validNum(n)||typeof b.show!=='boolean')throw fail('Укажите номер и значение Owner');
   await db('rpc/bale_set_owner_badge','POST',{p_actor:a.id,p_owner:t.id,p_number:n,p_show:b.show});
  }else{
   if(!['lumo','premium','ban'].includes(b.action)||!Number.isSafeInteger(b.value))throw fail('Неверное действие');
   await db('rpc/bale_admin_change','POST',{p_actor:a.id,p_target:t.id,p_action:b.action,p_value:b.value});
  }
  return {done:true};
 }
 async function quote(a,b){
  if(!enabled())throw fail('Оплата Stars пока выключена. Обратитесь к администратору.',503);
  let order={id:randomUUID(),user_id:a.id,kind:b.kind};
  if(b.kind==='lumo'){const p=packs.find(p=>p.lumo===b.lumo);if(!p)throw fail('Пакет не найден');Object.assign(order,{stars:p.stars,amount_lumo:p.lumo});}
  else if(b.kind==='number'){const n=cleanNum(b.number);if(!validNum(n))throw fail('Неверный номер');const [item]=await db('bale_shop?number=eq.'+encodeURIComponent(n));if(!item)throw fail('Номер уже недоступен',409);const [owned]=await db('bale_numbers?number=eq.'+encodeURIComponent(n)+'&select=number');if(owned)throw fail('Номер уже занят',409);const [reserved]=await db('bale_star_orders?number=eq.'+encodeURIComponent(n)+'&status=eq.authorized&select=id&limit=1');if(reserved)throw fail('Номер зарезервирован',409);Object.assign(order,{number:n,stars:Number(item.price),amount_lumo:0});if(!Number.isSafeInteger(order.stars)||order.stars<1||order.stars>10000)throw fail('Цена не настроена');}
  else throw fail('Товар не найден');
  const recent=await db('bale_star_orders?user_id=eq.'+a.id+'&created_at=gt.'+encodeURIComponent(new Date(Date.now()-60000).toISOString())+'&select=id&limit=6');if(recent.length>=5)throw fail('Слишком много запросов',429);
  await db('bale_star_orders','POST',order);
  return {url:botLink+'?start=pay_'+order.id,stars:order.stars};
 }
 async function invoice(m,id){
  if(!uuid(id))return false;
  const [o]=await db('bale_star_orders?id=eq.'+id);
  const [u]=o?await db('bale_users?id=eq.'+o.user_id):[];
  if(!enabled()||!o||!u||u.banned||Number(u.telegram_id)!==m.from.id||o.status!=='pending'||Date.parse(o.created_at)<Date.now()-900000){await tg('sendMessage',{chat_id:m.chat.id,text:'Счёт недоступен. Откройте магазин Bale Gram снова.'});return true;}
  const title=o.kind==='lumo'?`${o.amount_lumo} Lumo`:'Номер '+o.number;
  await tg('sendInvoice',{chat_id:m.chat.id,title,description:o.kind==='lumo'?'Внутренняя валюта Bale Gram.':'Внутренний номер Bale Gram. Не является SIM-картой и не принимает сторонние SMS.',payload:'bale:'+o.id,currency:'XTR',prices:[{label:title,amount:o.stars}],start_parameter:'pay_'+o.id});return true;
 }
 async function checkout(q){
  let ok=false;try{const id=q.invoice_payload?.startsWith('bale:')?q.invoice_payload.slice(5):'';if(enabled()&&q.currency==='XTR'&&uuid(id)&&Number.isSafeInteger(q.total_amount))ok=await db('rpc/bale_star_authorize','POST',{p_order:id,p_telegram:q.from.id,p_stars:q.total_amount,p_checkout:q.id})===true}catch(e){console.error('Checkout:',e.message)}
  await tg('answerPreCheckoutQuery',{pre_checkout_query_id:q.id,ok,...(!ok?{error_message:'Заказ больше недоступен. Откройте магазин снова.'}:{})});
 }
 async function paid(m){
  const p=m.successful_payment,id=p.invoice_payload?.startsWith('bale:')?p.invoice_payload.slice(5):'';
  if(p.currency!=='XTR'||!uuid(id)||!p.telegram_payment_charge_id)throw fail('Invalid payment');
  // Process receipts even when new purchases have been switched off.
  const status=await db('rpc/bale_star_finish','POST',{p_order:id,p_telegram:m.from.id,p_stars:p.total_amount,p_charge:p.telegram_payment_charge_id});
  // Database transaction makes delivery idempotent even after a webhook retry.
  try{await tg('sendMessage',{chat_id:m.chat.id,text:status==='paid'?'Платёж подтверждён. Покупка доступна в Bale Gram.':`Платёж получен. Нужна проверка заказа ${id}. Напишите /paysupport.`})}catch(e){console.error('Payment notification:',e.message)}
 }
 return {admin,quote,invoice,checkout,paid};
}
