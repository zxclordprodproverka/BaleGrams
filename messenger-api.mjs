import {randomInt,randomBytes,randomUUID,createHmac,createHash} from 'node:crypto';
const digest=x=>createHash('sha256').update(x).digest('hex');
const id=x=>{if(typeof x!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))throw Object.assign(Error('Некорректный ID'),{status:400});return x};
const pub=u=>({id:u.id,name:u.display_name||'Bale Gram',username:u.username,bio:u.bio});
const self=u=>({...pub(u),number:u.virtual_number,balance:u.balance,premium:Date.parse(u.premium_until)>Date.now()});
export function messenger({db,tg,subscribed,fail}){
 const otp=(i,c)=>createHmac('sha256',process.env.MESSENGER_OTP_SECRET||process.env.WEBHOOK_SECRET).update(i+':'+c).digest('hex');
 const limits=new Map();
 function limit(k,n,ms){const t=Date.now();if(limits.size>10000)for(const [key,v] of limits)if(v.until<t)limits.delete(key);let v=limits.get(k);if(!v||v.until<t){v={count:0,until:t+ms};limits.set(k,v)}if(++v.count>n)throw fail('Слишком много запросов. Попробуйте позже.',429)}
 return async function handle(b,ip){
 const op=b.op; if(op==='request'){
 limit('req:'+ip,20,3600000);const number=String(b.number||'').replace(/\s/g,'');if(!/^\+\d{1,12}$/.test(number))throw fail('Введите внутренний номер Bale Gram');
 const challenge=randomUUID(),code=String(randomInt(1000000)).padStart(6,'0');
 const [n]=await db('bale_numbers?number=eq.'+encodeURIComponent(number)+'&select=owner_id');
 if(n){const [u]=await db('bale_users?id=eq.'+id(n.owner_id));if(u&&!u.banned){try{await db('rpc/bale_messenger_challenge','POST',{p_user:u.id,p_id:challenge,p_digest:otp(challenge,code)});await tg('sendMessage',{chat_id:u.telegram_id,text:`Код входа в Bale Gram: ${code}\nДействует 5 минут. Не передавай код другим людям.`})}catch(e){console.error('Messenger challenge failed:',e.message)}}}
 return {challenge}; }
 if(op==='verify'){limit('verify:'+ip,60,3600000);const challenge=id(b.challenge),code=String(b.code||'');if(!/^\d{6}$/.test(code))throw fail('Введите 6 цифр');const token=randomBytes(32).toString('hex');const uId=await db('rpc/bale_messenger_verify','POST',{p_id:challenge,p_digest:otp(challenge,code),p_token:digest(token)});if(!uId)throw fail('Неверный или просроченный код',401);const [u]=await db('bale_users?id=eq.'+id(uId));if(!u||u.banned)throw fail('Нет доступа',403);return {token,user:self(u)};}
 if(!/^[a-f0-9]{64}$/.test(b.token||''))throw fail('Войдите в аккаунт',401);
 const hash=digest(b.token);const [s]=await db('bale_sessions?token_digest=eq.'+hash+'&revoked_at=is.null&expires_at=gt.'+encodeURIComponent(new Date().toISOString()));if(!s)throw fail('Сессия истекла',401);const [u]=await db('bale_users?id=eq.'+id(s.user_id));if(!u||u.banned)throw fail('Нет доступа',403);
 const me=u.id;
 const membership=async chat=>{const [m]=await db('bale_chat_members?chat_id=eq.'+id(chat)+'&user_id=eq.'+me);if(!m)throw fail('Нет доступа к чату',403);return m};
 if(op==='me')return {user:self(u)};
 if(op==='logout'){await db('bale_sessions?token_digest=eq.'+hash,'PATCH',{revoked_at:new Date().toISOString()});return {}}
 if(op==='profile'){const name=String(b.name||'').trim(),username=String(b.username||'').replace(/^@/,'').toLowerCase(),bio=String(b.bio||'');if(!name||name.length>60||!/^\w{3,32}$/.test(username)||bio.length>300)throw fail('Проверьте имя, username и описание');const [v]=await db('bale_users?id=eq.'+me,'PATCH',{display_name:name,username,bio});return {user:self(v)}}
 if(op==='search'){const q=String(b.query||'').replace(/^@/,'').toLowerCase();if(!/^\w{3,32}$/.test(q))throw fail('Введите username');return {users:(await db('bale_users?username=ilike.'+encodeURIComponent(q)+'&banned=eq.false&select=id,display_name,username,bio&limit=10')).map(pub)}}
 if(op==='direct'){const chat=await db('rpc/bale_messenger_direct','POST',{p_actor:me,p_other:id(b.user)});return {chat}}
 if(op==='chats'){const members=await db('bale_chat_members?user_id=eq.'+me+'&select=chat_id,bale_chats(id,title,kind)&limit=100');const chats=await Promise.all(members.map(async m=>{let c=m.bale_chats;if(c.kind==='direct'){const others=await db('bale_chat_members?chat_id=eq.'+c.id+'&user_id=neq.'+me+'&select=bale_users(id,display_name,username,bio)');c.peer=others[0]?.bale_users?pub(others[0].bale_users):null;c.title=c.peer?.name||'Чат'}const [last]=await db('bale_messages?chat_id=eq.'+c.id+'&deleted_at=is.null&order=created_at.desc&limit=1&select=body,created_at');return {...c,last}}));return {chats}}
 if(op==='messages'){await membership(b.chat);return {messages:(await db('bale_messages?chat_id=eq.'+id(b.chat)+'&deleted_at=is.null&order=created_at.desc,id.desc&limit=100&select=id,sender_id,body,created_at')).reverse()}}
 if(op==='send'){await membership(b.chat);limit('send:'+me,60,60000);const text=String(b.text||'').trim();if(!text||text.length>8000)throw fail('Сообщение пустое или слишком длинное');const [message]=await db('bale_messages','POST',{chat_id:id(b.chat),sender_id:me,body:text});return {message}}
 if(op==='gifts'){const owner=b.owner?id(b.owner):me;return {gifts:await db('bale_gifts?owner_id=eq.'+owner+(owner===me?'':'&shown_on_profile=eq.true')+'&select=id,serial,catalog_id,shown_on_profile,listing_price,created_at&order=serial.desc&limit=100')}}
 if(op==='catalog')return {items:await db('bale_gift_catalog?active=eq.true&select=id,title,collection,price,total_supply,issued_count')};
 if(op==='buy-gift'){return {gift:await db('rpc/bale_buy_pig','POST',{p_actor:me,p_recipient:b.recipient?id(b.recipient):me})}}
 if(op==='transfer-gift'){await db('rpc/bale_transfer_gift','POST',{p_actor:me,p_gift:id(b.gift),p_recipient:id(b.recipient)});return {}}
 if(op==='show-gift'||op==='list-gift'){let patch;if(op==='show-gift')patch={shown_on_profile:b.show===true};else{if(b.price!==null&&(!Number.isSafeInteger(b.price)||b.price<1||b.price>1e9))throw fail('Некорректная цена');patch={listing_price:b.price}}const rows=await db('bale_gifts?id=eq.'+id(b.gift)+'&owner_id=eq.'+me,'PATCH',patch);if(!rows.length)throw fail('Подарок не найден',404);return {}}
 if(op==='market')return {gifts:await db('bale_gifts?listing_price=not.is.null&owner_id=neq.'+me+'&select=id,serial,listing_price&limit=100')};
 if(op==='buy-listing'){if(!Number.isSafeInteger(b.price)||b.price<1)throw fail('Некорректная цена');await db('rpc/bale_buy_listing','POST',{p_actor:me,p_gift:id(b.gift),p_expected_price:b.price});return {}}
 throw fail('Not found',404);
 }
}
