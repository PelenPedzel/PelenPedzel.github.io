const API = "https://api.loostra.com/api/v1";
const EVENTS = ["order.in_production","order.shipped","order.tracking_updated","order.delivered","order.cancelled","order.payment_failed"];
const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,PUT,OPTIONS", "access-control-allow-headers": "content-type" };

function json(data, status=200) { return new Response(JSON.stringify(data), {status, headers:{...cors,"content-type":"application/json; charset=utf-8","cache-control":"no-store"}}); }
function envReady(env) { if (!env.LOOSTRA_API_KEY) throw new Error("Missing LOOSTRA_API_KEY secret"); }
async function loostra(env, path, init={}) {
  envReady(env);
  const response = await fetch(API+path, { ...init, headers: { "X-API-Key": env.LOOSTRA_API_KEY, "content-type":"application/json", ...(init.headers||{}) }});
  const body = await response.json().catch(()=>({message:"Non-JSON response",data:null,errors:null}));
  if (!response.ok) {
    const e = new Error(body?.message || `Loostra HTTP ${response.status}`);
    e.status=response.status; e.body=body; throw e;
  }
  return body;
}
function admin(request, env) {
  // Protect /admin routes with Cloudflare Access. Configure Access to inject this identity header.
  const email=request.headers.get("cf-access-authenticated-user-email");
  return Boolean(email && env.ADMIN_EMAIL && email.toLowerCase()===env.ADMIN_EMAIL.toLowerCase());
}
function safeExternalId(id) { return String(id).slice(0,100); }
function asArray(data) { if(Array.isArray(data)) return data; for(const k of ["products","items","results"]) if(Array.isArray(data?.[k])) return data[k]; return []; }
// Strip partner-only pricing/rates before catalog data can be returned to the public storefront.
function publicCatalogValue(value) {
  if(Array.isArray(value)) return value.map(publicCatalogValue);
  if(value && typeof value==="object") {
    const out={};
    for(const [k,v] of Object.entries(value)) {
      if(/^(cost|price|prices|shippingRates|shippingRate|margin|wholesale)$/i.test(k)) continue;
      out[k]=publicCatalogValue(v);
    }
    return out;
  }
  return value;
}
async function catalog(env, url) {
  const limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit")||100)));
  const language=url.searchParams.get("language")||"en", country=url.searchParams.get("country")||"PL", currency=url.searchParams.get("currency")||"PLN";
  let offset=0, all=[], pages=0;
  while(pages++<100) {
    const q=new URLSearchParams({limit:String(limit),offset:String(offset),language,country,currency});
    const result=await loostra(env,`/partner/products?${q}`);
    const page=asArray(result.data); all.push(...page);
    if(page.length<limit) break;
    offset+=page.length;
  }
  return all;
}
function required(v, name) { if(typeof v!=="string" || !v.trim()) throw new Error(`Missing ${name}`); return v.trim(); }
function validateSubmission(body) {
  const customer=body?.customer||{}, recipient=body?.recipient||{};
  required(customer.name,"customer.name"); required(customer.email,"customer.email");
  for(const k of ["name","addressLine1","city","postalCode","countryCode"]) required(recipient[k],`recipient.${k}`);
  if(!Array.isArray(body.items)||!body.items.length||body.items.length>100) throw new Error("items must contain 1–100 entries");
  for(const item of body.items) {
    if(!item.sku && !(item.productId && item.variantId)) throw new Error("Each item needs sku or productId+variantId");
    if(!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>100) throw new Error("quantity must be 1–100");
    if(!Array.isArray(item.files)||!item.files.length||item.files.length>20) throw new Error("Each item needs 1–20 print files");
    for(const f of item.files) {
      if(!f.url || !/^https:\/\//i.test(f.url) || !(f.printAreaId||f.printArea)) throw new Error("Print files require HTTPS url and printAreaId or printArea");
    }
  }
  return {customer,recipient,items:body.items,shippingMethod:body.shippingMethod||"Standard"};
}
function orderPayload(order) {
  const parsed=JSON.parse(order.items_json);
  return {externalId:safeExternalId(order.external_id),shippingMethod:parsed.shippingMethod,recipient:JSON.parse(order.recipient_json),items:parsed.items};
}
function hex(bytes){return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join("");}
function constantTimeEqual(a,b) { if(a.length!==b.length) return false; let x=0; for(let i=0;i<a.length;i++) x|=a.charCodeAt(i)^b.charCodeAt(i); return x===0; }
export async function verifyLoostraSignature(rawBody, timestamp, signature, secret) {
  if(!timestamp || !signature || !secret || !/^v1=[0-9a-f]{64}$/i.test(signature)) return false;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const digest=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(`${timestamp}.${rawBody}`));
  return constantTimeEqual(signature.toLowerCase(),`v1=${hex(digest)}`);
}
async function handleWebhook(request,env) {
  if(!env.LOOSTRA_WEBHOOK_SECRET) return json({error:"Webhook secret not configured"},500);
  const raw=await request.text(), ts=request.headers.get("X-Loostra-Timestamp"), sig=request.headers.get("X-Loostra-Signature");
  if(!(await verifyLoostraSignature(raw,ts,sig,env.LOOSTRA_WEBHOOK_SECRET))) return json({error:"Invalid signature"},401);
  const delivery=request.headers.get("X-Loostra-Delivery-Id"), event=request.headers.get("X-Loostra-Event")||"unknown";
  if(!delivery) return json({error:"Missing delivery id"},400);
  const payload=JSON.parse(raw);
  const ins=await env.DB.prepare("INSERT OR IGNORE INTO loostra_deliveries(delivery_id,event_name,payload_json) VALUES(?,?,?)").bind(delivery,event,raw).run();
  if(ins.meta.changes) {
    const externalId=payload.externalId||payload.order?.externalId;
    const map={"order.in_production":"in_production","order.shipped":"shipped","order.delivered":"delivered","order.cancelled":"cancelled","order.payment_failed":"payment_failed"};
    if(externalId && map[event]) await env.DB.prepare("UPDATE loostra_orders SET status=?,loostra_response_json=?,updated_at=datetime('now') WHERE external_id=?").bind(map[event],JSON.stringify(payload),externalId).run();
  }
  // Ack unknown event names too; delivery dedupe makes retries harmless.
  return json({received:true,duplicate:!ins.meta.changes});
}
async function route(request,env) {
  const url=new URL(request.url), path=url.pathname;
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
  if(path==="/api/loostra/webhook" && request.method==="POST") return handleWebhook(request,env);
  if(path==="/api/loostra/health" && request.method==="GET") return json(await loostra(env,"/partner/me"));
  if(path==="/api/loostra/catalog" && request.method==="GET") return json({data:publicCatalogValue(await catalog(env,url)),errors:null,message:"Catalog loaded"});
  if(path==="/api/loostra/products" && request.method==="GET") {
    const id=required(url.searchParams.get("id"),"product id");
    return json(await loostra(env,`/partner/products/${encodeURIComponent(id)}`));
  }
  if(path==="/api/loostra/orders" && request.method==="POST") {
    let body; try{body=validateSubmission(await request.json());}catch(e){return json({error:e.message},400);}
    const id=crypto.randomUUID(), externalId=`LDS777-${id}`;
    await env.DB.prepare("INSERT INTO loostra_orders(id,external_id,status,customer_name,customer_email,recipient_json,items_json) VALUES(?,?,?,?,?,?,?)")
      .bind(id,externalId,"review",body.customer.name,body.customer.email,JSON.stringify(body.recipient),JSON.stringify({shippingMethod:body.shippingMethod,items:body.items})).run();
    return json({message:"Order request queued for owner approval",data:{id,externalId,status:"review"},errors:null},202);
  }
  if(path.startsWith("/api/loostra/admin/")) {
    if(!admin(request,env)) return json({error:"Cloudflare Access authorization required"},401);
    if(path==="/api/loostra/admin/orders" && request.method==="GET") {
      const r=await env.DB.prepare("SELECT id,external_id,status,customer_name,customer_email,recipient_json,items_json,created_at FROM loostra_orders ORDER BY created_at DESC LIMIT 100").all();
      return json({data:r.results,errors:null});
    }
    const match=path.match(/^\/api\/loostra\/admin\/orders\/([\w-]+)\/approve$/);
    if(match && request.method==="POST") {
      const row=await env.DB.prepare("SELECT * FROM loostra_orders WHERE id=? AND status='review'").bind(match[1]).first();
      if(!row) return json({error:"Order not found or already reviewed"},404);
      const payload=orderPayload(row);
      try {
        const response=await loostra(env,"/partner/orders",{method:"POST",body:JSON.stringify(payload)});
        await env.DB.prepare("UPDATE loostra_orders SET status='submitted',loostra_response_json=?,updated_at=datetime('now') WHERE id=?").bind(JSON.stringify(response),row.id).run();
        return json({data:response,message:"Approved and submitted",errors:null});
      } catch(e) {
        const status=e.status===402?"payment_failed":"review";
        await env.DB.prepare("UPDATE loostra_orders SET status=?,loostra_response_json=?,updated_at=datetime('now') WHERE id=?").bind(status,JSON.stringify(e.body||{message:e.message}),row.id).run();
        return json({message:e.message,data:null,errors:e.body||{status:e.status}},e.status||502);
      }
    }
    if(path==="/api/loostra/admin/webhook" && request.method==="PUT") {
      const body=await request.json(); required(body.url,"url");
      if(!/^https:\/\//.test(body.url)) return json({error:"Webhook URL must use HTTPS"},400);
      const result=await loostra(env,"/partner/webhook",{method:"PUT",body:JSON.stringify({url:body.url,events:body.events||EVENTS})});
      // Loostra returns whsec once. Operator must immediately save it as LOOSTRA_WEBHOOK_SECRET in Worker secrets.
      return json({message:"Subscription configured. Save returned signing secret as LOOSTRA_WEBHOOK_SECRET immediately.",data:result.data,errors:null});
    }
  }
  return json({error:"Not found"},404);
}
export default { fetch(request,env) { return route(request,env).catch(e=>json({message:e.message,data:null,errors:e.body||null},e.status||500)); } };
export { validateSubmission, orderPayload };
