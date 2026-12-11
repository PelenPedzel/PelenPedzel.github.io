import {describe,it,expect} from "vitest";
import {verifyLoostraSignature,validateSubmission,orderPayload} from "./worker.js";

async function makeSig(raw,ts,secret){
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const b=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(ts+"."+raw));
  return "v1="+[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
describe("Loostra webhook HMAC",()=>{
  it("accepts valid raw-body signature",async()=>{const raw='{"event":"order.shipped"}',ts="1730000000",secret="whsec_test";expect(await verifyLoostraSignature(raw,ts,await makeSig(raw,ts,secret),secret)).toBe(true);});
  it("rejects altered body and signature",async()=>{const raw='{"x":1}',ts="123",secret="whsec_test",sig=await makeSig(raw,ts,secret);expect(await verifyLoostraSignature('{"x":2}',ts,sig,secret)).toBe(false);expect(await verifyLoostraSignature(raw,ts,"v1=bad",secret)).toBe(false);});
});
describe("order mapping validation",()=>{
  it("accepts SKU-based item and validates required recipient/print file",()=>{
    const body={customer:{name:"Test",email:"test@example.com"},recipient:{name:"Test",addressLine1:"Street 1",city:"Poznan",postalCode:"60-001",countryCode:"PL"},items:[{sku:"SKU-1",quantity:1,files:[{printAreaId:"front",url:"https://cdn.example/design.png"}]}]};
    expect(validateSubmission(body).shippingMethod).toBe("Standard");
  });
  it("rejects missing variant identifier",()=>{
    const body={customer:{name:"Test",email:"x@y.test"},recipient:{name:"T",addressLine1:"a",city:"b",postalCode:"c",countryCode:"PL"},items:[{quantity:1,files:[{printArea:"front",url:"https://x.test/a.png"}]}]};
    expect(()=>validateSubmission(body)).toThrow(/sku or productId/);
  });
  it("maps stored review record into API payload",()=>{
    const row={external_id:"LDS777-123",recipient_json:JSON.stringify({name:"A",addressLine1:"B",city:"C",postalCode:"D",countryCode:"PL"}),items_json:JSON.stringify({shippingMethod:"Express",items:[{sku:"S1",quantity:2,retailPrice:"99.00",files:[{printAreaId:"front",url:"https://x.test/a.png"}]}]})};
    expect(orderPayload(row)).toEqual({externalId:"LDS777-123",shippingMethod:"Express",recipient:{name:"A",addressLine1:"B",city:"C",postalCode:"D",countryCode:"PL"},items:[{sku:"S1",quantity:2,retailPrice:"99.00",files:[{printAreaId:"front",url:"https://x.test/a.png"}]}]});
  });
});
