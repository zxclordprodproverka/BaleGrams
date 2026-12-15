import {isAdmin,packs,enabled} from './commerce.mjs';
import {randomInt,randomBytes,randomUUID,createHmac,createHash,createCipheriv,createDecipheriv} from 'node:crypto';
// AES-GCM envelope for own Bale Gram login codes, never third-party codes.
const inboxKey=()=>createHash('sha256').update('bale-inbox-v2:'+ (process.env.MESSENGER_OTP_SECRET||process.env.WEBHOOK_SECRET)).digest();
export function sealCode(code,challenge){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',inboxKey(),iv);c.setAAD(Buffer.from(challenge));return Buffer.concat([iv,c.update(code,'utf8'),c.final(),c.getAuthTag()]).toString('hex')}
export function openCode(box,challenge){const v=Buffer.from(box,'hex'),c=createDecipheriv('aes-256-gcm',inboxKey(),v.subarray(0,12));c.setAAD(Buffer.from(challenge));c.setAuthTag(v.subarray(-16));return Buffer.concat([c.update(v.subarray(12,-16)),c.final()]).toString('utf8')}
const digest=x=>createHash('sha256').update(x).digest('hex');
const id=x=>{if(typeof x!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))throw Object.assign(Error('Некорректный ID'),{status:400});return x};
const pub=u=>({id:u.id,name:u.display_name||'Bale Gram',username:u.username,bio:u.bio,birthday:u.birthday||null,number:u.share_number?u.virtual_number:null,lastSeen:u.share_activity?u.last_seen:null,verified:!!u.verified,banner:u.banner_path||null,avatar:/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(u.avatar_path||'')?u.avatar_path:null});
const self=u=>({...pub(u),number:u.virtual_number,shareNumber:!!u.share_number,shareActivity:u.share_activity!==false,balance:u.balance,premium:Date.parse(u.premium_until)>Date.now(),isAdmin:isAdmin(u),starsEnabled:enabled()});
export function messenger({db,tg,subscribed,fail,shop}){
 const otp=(i,c)=>createHmac('sha256',process.env.MESSENGER_OTP_SECRET||process.env.WEBHOOK_SECRET).update(i+':'+c).digest('hex');
 const limits=new Map();
 function limit(k,n,ms){const t=Date.now();if(limits.size>10000)for(const [key,v] of limits)if(v.until<t)limits.delete(key);let v=limits.get(k);if(!v||v.until<t){v={count:0,until:t+ms};limits.set(k,v)}if(++v.count>n)throw fail('Слишком много запросов. Попробуйте позже.',429)}
 return async function handle(b,ip){
 const op=b.op; if(op==='request'){
 limit('req:'+ip,20,3600000);const number=String(b.number||'').replace(/\s/g,'');if(!/^\+\d{1,12}$/.test(number))throw fail('Введите внутренний номер Bale Gram');
 const mode=b.mode==='register'?'register':'login';
 const [n]=await db('bale_numbers?number=eq.'+encodeURIComponent(number)+'&select=owner_id');
 if(!n)throw fail('Номер не найден. Получите номер у бота.',404);
 const [u]=await db('bale_users?id=eq.'+id(n.owner_id));if(!u||u.banned)throw fail('Аккаунт недоступен',403);
 if(mode==='login'&&!u.username)throw fail('Аккаунт не найден. Сначала зарегистрируйтесь.',404);
 if(mode==='register'&&u.username)throw fail('Аккаунт уже существует. Выберите вход.',409);
 const challenge=randomUUID(),code=String(randomInt(1000000)).padStart(6,'0');
 await db('rpc/bale_messenger_challenge_v3','POST',{p_user:u.id,p_number:number,p_id:challenge,p_digest:otp(challenge,code),p_cipher:sealCode(code,challenge)});
 const site=(process.env.PUBLIC_URL||(process.env.RAILWAY_PUBLIC_DOMAIN?'https://'+process.env.RAILWAY_PUBLIC_DOMAIN:'')).replace(/\/$/,'');
 // Notification only; code itself is available exclusively inside authenticated Mini App.
 try{await tg('sendMessage',{chat_id:u.telegram_id,text:'Пришёл код для '+number+' в Bale Gram. Откройте входящие в Mini App. Код действует 5 минут.',reply_markup:{inline_keyboard:[[{text:'Открыть входящие',web_app:{url:site+'/?number='+encodeURIComponent(number)}}]]}})}catch(e){console.error('Bale notification failed:',e.message)}
 return {challenge}; }
 if(op==='verify'){limit('verify:'+ip,60,3600000);const challenge=id(b.challenge),code=String(b.code||'');if(!/^\d{6}$/.test(code))throw fail('Введите 6 цифр');const token=randomBytes(32).toString('hex');const uId=await db('rpc/bale_messenger_verify','POST',{p_id:challenge,p_digest:otp(challenge,code),p_token:digest(token)});if(!uId)throw fail('Неверный или просроченный код',401);const [u]=await db('bale_users?id=eq.'+id(uId));if(!u||u.banned)throw fail('Нет доступа',403);return {token,user:self(u)};}
 if(!/^[a-f0-9]{64}$/.test(b.token||''))throw fail('Войдите в аккаунт',401);
 const hash=digest(b.token);const [s]=await db('bale_sessions?token_digest=eq.'+hash+'&revoked_at=is.null&expires_at=gt.'+encodeURIComponent(new Date().toISOString()));if(!s)throw fail('Сессия истекла',401);const [u]=await db('bale_users?id=eq.'+id(s.user_id));if(!u||u.banned)throw fail('Нет доступа',403);
 const me=u.id;
 const membership=async chat=>{const [m]=await db('bale_chat_members?chat_id=eq.'+id(chat)+'&user_id=eq.'+me);if(!m)throw fail('Нет доступа к чату',403);return m};
 if(['me','chats','messages','send'].includes(op)&&(!u.last_seen||Date.now()-Date.parse(u.last_seen)>60000)){u.last_seen=new Date().toISOString();await db('bale_users?id=eq.'+me,'PATCH',{last_seen:u.last_seen})}if(op==='me')return {user:self(u)};
 if(op==='packs')return {packs,enabled:enabled()};
 if(op==='checkout')return shop.quote(u,b);
 if(op==='admin')return shop.admin(u,b);
 if(op==='wallet-log')return {entries:await db('bale_wallet_log?user_id=eq.'+me+'&select=delta,reason,created_at&order=created_at.desc&limit=30')};
 if(op==='logout'){await db('bale_sessions?token_digest=eq.'+hash,'PATCH',{revoked_at:new Date().toISOString()});return {}}
 if(op==='profile'){const name=String(b.name||'').trim(),username=String(b.username||'').replace(/^@/,'').toLowerCase(),bio=String(b.bio||'');if(!name||name.length>60||!/^\w{3,32}$/.test(username)||bio.length>300)throw fail('Проверьте имя, username и описание');const patch={display_name:name,username,bio};if(b.birthday!==undefined){if(b.birthday!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(b.birthday))throw fail('Некорректная дата');patch.birthday=b.birthday}if(typeof b.shareNumber==='boolean')patch.share_number=b.shareNumber;if(typeof b.shareActivity==='boolean')patch.share_activity=b.shareActivity;if(b.banner!==undefined){if(typeof b.banner!=='string'||b.banner.length>180000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.banner))throw fail('Некорректный баннер');patch.banner_path=b.banner}if(b.avatar!==undefined){if(typeof b.avatar!=='string'||b.avatar.length>120000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.avatar))throw fail('Некорректное фото');patch.avatar_path=b.avatar}const [v]=await db('bale_users?id=eq.'+me,'PATCH',patch);return {user:self(v)}}
 if(op==='search'){const q=String(b.query||'').replace(/^@/,'').toLowerCase();if(!/^\w{3,32}$/.test(q))throw fail('Введите username');return {users:(await db('bale_users?username=ilike.'+encodeURIComponent(q)+'&banned=eq.false&select=id,display_name,username,bio,avatar_path,birthday,virtual_number,share_number,share_activity,last_seen,verified,banner_path&limit=10')).map(pub)}}
 if(op==='direct'){const chat=await db('rpc/bale_messenger_direct','POST',{p_actor:me,p_other:id(b.user)});return {chat}}
 if(op==='chats'){const members=await db('bale_chat_members?user_id=eq.'+me+'&select=chat_id,bale_chats(id,title,kind)&limit=100');const chats=await Promise.all(members.map(async m=>{let c=m.bale_chats;if(c.kind==='direct'){const others=await db('bale_chat_members?chat_id=eq.'+c.id+'&user_id=neq.'+me+'&select=bale_users(id,display_name,username,bio,avatar_path,birthday,virtual_number,share_number,share_activity,last_seen,verified,banner_path)');c.peer=others[0]?.bale_users?pub(others[0].bale_users):null;c.title=c.peer?.name||'Чат'}const [last]=await db('bale_messages?chat_id=eq.'+c.id+'&deleted_at=is.null&order=created_at.desc&limit=1&select=body,created_at');return {...c,last}}));return {chats}}
 if(op==='messages'){await membership(b.chat);return {messages:(await db('bale_messages?chat_id=eq.'+id(b.chat)+'&deleted_at=is.null&order=created_at.desc,id.desc&limit=100&select=id,sender_id,body,created_at,attachment_name,attachment_kind,event_data')).reverse()}}
 if(op==='attachment'){await membership(b.chat);const [m]=await db('bale_messages?chat_id=eq.'+id(b.chat)+'&id=eq.'+id(b.message)+'&deleted_at=is.null&select=attachment_path');if(!m?.attachment_path)throw fail('Вложение не найдено',404);return {data:m.attachment_path}}
 if(op==='send-media'){await membership(b.chat);limit('media:'+me,12,60000);const kind=String(b.kind),data=String(b.data||''),name=String(b.name||'file').slice(0,180),text=String(b.text||'').slice(0,8000);if(!['photo','video','file','voice','round'].includes(kind)||data.length>7000000||!/^data:(?:image\/(?:jpeg|png|webp|gif)|video\/(?:mp4|webm|quicktime)|audio\/(?:mpeg|ogg|webm|mp4|wav)|application\/octet-stream);base64,[A-Za-z0-9+/=]+$/.test(data))throw fail('Файл не поддерживается или превышает 5 МБ');if(kind==='photo'&&!data.startsWith('data:image/'))throw fail('Некорректное фото');if(['video','round'].includes(kind)&&!data.startsWith('data:video/'))throw fail('Некорректное видео');if(kind==='voice'&&!data.startsWith('data:audio/'))throw fail('Некорректное аудио');const [message]=await db('bale_messages','POST',{chat_id:id(b.chat),sender_id:me,body:text,attachment_path:data,attachment_name:name,attachment_kind:kind});return {message}}
 if(op==='gift-v20'){let kind=String(b.kind);if(!['lumo','premium','nft'].includes(kind))throw fail('Некорректный подарок');return {chat:await db('rpc/bale_v20_gift','POST',{p_actor:me,p_recipient:id(b.recipient),p_kind:kind,p_amount:kind==='lumo'?Number(b.amount):0,p_gift:kind==='nft'?id(b.gift):null,p_note:String(b.note||'').slice(0,300)})}}
 if(op==='verify-profile'){if(!isAdmin(u))throw fail('Нет доступа',403);await db('bale_users?id=eq.'+id(b.owner),'PATCH',{verified:b.verified===true});await db('bale_admin_log','POST',{actor_id:me,target_id:b.owner,action:'verified',detail:{verified:b.verified===true}});return {}}
 if(op==='share-theme'){await membership(b.chat);const wall=String(b.wall||'');if(wall.length>600000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(wall))throw fail('Некорректные обои');const [message]=await db('bale_messages','POST',{chat_id:id(b.chat),sender_id:me,body:'Предложение обоев',event_data:{kind:'theme',wall,sender:u.display_name}});return {message}}
 if(op==='send'){await membership(b.chat);limit('send:'+me,60,60000);const text=String(b.text||'').trim();if(!text||text.length>8000)throw fail('Сообщение пустое или слишком длинное');const [message]=await db('bale_messages','POST',{chat_id:id(b.chat),sender_id:me,body:text});return {message}}
 if(op==='public-profile'){const [v]=await db('bale_users?id=eq.'+id(b.owner)+'&banned=eq.false&select=id,display_name,username,bio,avatar_path,birthday,virtual_number,share_number,share_activity,last_seen,verified,banner_path');if(!v)throw fail('Профиль не найден',404);return {user:pub(v)}}
 if(op==='gifts'){const owner=b.owner?id(b.owner):me;return {gifts:await db('bale_gifts?owner_id=eq.'+owner+(owner===me?'':'&shown_on_profile=eq.true')+'&select=id,serial,catalog_id,shown_on_profile,listing_price,created_at&order=serial.desc&limit=100')}}
 if(op==='catalog')return {items:await db('bale_gift_catalog?active=eq.true&select=id,title,collection,price,total_supply,issued_count,attributes')};
 if(op==='buy-gift'){return {gift:await db('rpc/bale_buy_pig','POST',{p_actor:me,p_recipient:b.recipient?id(b.recipient):me})}}
 if(op==='transfer-gift'){await db('rpc/bale_transfer_gift','POST',{p_actor:me,p_gift:id(b.gift),p_recipient:id(b.recipient)});return {}}
 if(op==='show-gift'||op==='list-gift'){let patch;if(op==='show-gift')patch={shown_on_profile:b.show===true};else{if(b.price!==null&&(!Number.isSafeInteger(b.price)||b.price<1||b.price>1e9))throw fail('Некорректная цена');patch={listing_price:b.price}}const rows=await db('bale_gifts?id=eq.'+id(b.gift)+'&owner_id=eq.'+me,'PATCH',patch);if(!rows.length)throw fail('Подарок не найден',404);return {}}
 if(op==='market')return {gifts:await db('bale_gifts?listing_price=not.is.null&select=id,owner_id,serial,listing_price,catalog_id,bale_users!bale_gifts_owner_id_fkey(username)&limit=100')};
 if(op==='buy-listing'){if(!Number.isSafeInteger(b.price)||b.price<1)throw fail('Некорректная цена');await db('rpc/bale_buy_listing','POST',{p_actor:me,p_gift:id(b.gift),p_expected_price:b.price});return {}}
 throw fail('Not found',404);
 }
}
