import test from 'node:test';import assert from 'node:assert/strict';import {messenger} from './messenger-api.mjs';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',c='33333333-3333-4333-8333-333333333333';
const fail=(m,status=400)=>Object.assign(Error(m),{status});
function mock(member=true){let calls=[];let run=messenger({fail,db:async(p,m,v)=>{calls.push([p,m,v]);if(p.startsWith('bale_sessions?'))return [{user_id:a}];if(p.startsWith('bale_users?id='))return [{id:a,telegram_id:123,banned:false,username:'abc',last_seen:new Date().toISOString()}];if(p.startsWith('bale_chat_members?'))return member?[{}]:[];if(p==='bale_messages')return [{id:c}];if(p.startsWith('bale_gifts?'))return [{owner_id:a}];if(p==='rpc/bale_v20_gift')return c;throw Error(p)}});return {calls,run:(op,body)=>run({op,token:'a'.repeat(64),...body},'test')}}
test('media requires membership',async()=>{let {run}=mock(false);await assert.rejects(run('send-media',{chat:c,kind:'photo',data:'data:image/jpeg;base64,YQ=='}),{status:403})});
test('media is stored by verified actor',async()=>{let {run,calls}=mock();await run('send-media',{chat:c,kind:'photo',data:'data:image/jpeg;base64,YQ==',sender_id:b});assert.equal(calls.at(-1)[2].sender_id,a)});
test('HTML attachments cannot be submitted as photo',async()=>{let {run}=mock();await assert.rejects(run('send-media',{chat:c,kind:'photo',data:'data:text/html;base64,YQ=='}))});
test('own listing remains in market',async()=>{let {run,calls}=mock();let j=await run('market',{});assert.equal(j.gifts[0].owner_id,a);assert.ok(!calls.at(-1)[0].includes('owner_id=neq'))});
test('gift sender is bound to session',async()=>{let {run,calls}=mock();await run('gift-v20',{kind:'lumo',amount:10,recipient:b,actor:b});assert.equal(calls.at(-1)[2].p_actor,a)});
test('verification requires admin',async()=>{let {run}=mock();await assert.rejects(run('verify-profile',{owner:b,verified:true}),{status:403})});
