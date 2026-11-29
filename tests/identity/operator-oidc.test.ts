import {beforeAll,describe,expect,it} from "vitest";
import {createConfiguredOperatorAccess,OidcOperatorAssertionVerifier,type OperatorAuthConfiguration} from "../../src/identity/operator-oidc";
import {verifyOperatorPrincipal} from "../../src/identity/operator";
import type {ProviderFetch} from "../../src/providers/http";

const START=Date.UTC(2026,10,28,12);
const NOW=Math.floor(START/1_000);
const configuration:OperatorAuthConfiguration={schemaVersion:1,approvalRef:"fixture-operator-review",
  issuer:"https://identity.example.invalid/tenant",audience:"https://adult.example.invalid/operator",jwksUrl:"https://identity.example.invalid/tenant/keys",
  allowedSubjects:["fixture-operator"],allowedClientIds:["fixture-operator-client"],requiredAcr:"urn:fixture:verified-mfa",requiredScope:"santa:operator",
  maxTokenLifetimeSeconds:120,maxAuthenticationAgeSeconds:120,jwksCacheSeconds:30,clockSkewSeconds:5};
let keyPair:CryptoKeyPair;let otherPair:CryptoKeyPair;let publicKey:JsonWebKey;

function encode(bytes:Uint8Array):string {
  return btoa(Array.from(bytes,byte=>String.fromCharCode(byte)).join("")).replace(/=+$/, "").replace(/\+/g,"-").replace(/\//g,"_");
}
function encoded(value:unknown):string{return encode(new TextEncoder().encode(JSON.stringify(value)));}
function claims(changes:Record<string,unknown>={}){return {iss:configuration.issuer,aud:configuration.audience,sub:"fixture-operator",client_id:"fixture-operator-client",
  jti:"fixture-jwt-id",scope:"santa:operator",acr:configuration.requiredAcr,amr:["pwd","mfa"],iat:NOW,auth_time:NOW-10,exp:NOW+120,...changes};}
async function token(payload:Record<string,unknown>=claims(),header:Record<string,unknown>={},privateKey?:CryptoKey):Promise<string>{
  const input=`${encoded({alg:"RS256",typ:"at+jwt",kid:"fixture-key",...header})}.${encoded(payload)}`;
  const signature=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",privateKey??keyPair.privateKey,new TextEncoder().encode(input));
  return `${input}.${encode(new Uint8Array(signature))}`;
}
function fixture(options:{document?:unknown;fetcher?:ProviderFetch;changes?:Partial<OperatorAuthConfiguration>}={}){
  const clock={now:START};const requests:{input:string;init:RequestInit|undefined}[]=[];
  const fetcher:ProviderFetch=options.fetcher??(async(input,init)=>{
    requests.push({input:String(input),init});return new Response(JSON.stringify(options.document??{keys:[{...publicKey,kid:"fixture-key",alg:"RS256",use:"sig"}]}),{headers:{"content-type":"application/json"}});
  });
  const verifier=new OidcOperatorAssertionVerifier({...configuration,...options.changes},{fetcher,clock:()=>clock.now});
  return {clock,requests,verifier};
}

beforeAll(async()=>{
  const algorithm={name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"};
  keyPair=await crypto.subtle.generateKey(algorithm,true,["sign","verify"]) as CryptoKeyPair;
  otherPair=await crypto.subtle.generateKey(algorithm,true,["sign","verify"]) as CryptoKeyPair;
  const exported=await crypto.subtle.exportKey("jwk",keyPair.publicKey);
  if(exported instanceof ArrayBuffer)throw new Error("Expected a fixture JWK");
  publicKey=exported;
});

describe("configured operator assertion verification",()=>{
  it("constructs no authority without complete explicit private configuration",()=>{
    let called=false;const fetcher:ProviderFetch=async()=>{called=true;throw new Error("fixture-network");};
    expect(createConfiguredOperatorAccess({APP_MODE:"production"},{fetcher})).toBeUndefined();
    expect(createConfiguredOperatorAccess({APP_MODE:"synthetic",OPERATOR_AUTH_CONFIG:JSON.stringify(configuration)},{fetcher})).toBeUndefined();
    for(const changed of [{jwksUrl:"https://unapproved.example.invalid/keys"},{issuer:"http://identity.example.invalid"},{maxTokenLifetimeSeconds:3_600},{allowedSubjects:[]},{requiredAcr:""}]){
      expect(createConfiguredOperatorAccess({APP_MODE:"production",OPERATOR_AUTH_CONFIG:JSON.stringify({...configuration,...changed})},{fetcher})).toBeUndefined();
    }
    expect(called).toBe(false);
  });

  it("builds the configured production policy and verifier without a construction-time request",async()=>{
    let requests=0;
    const access=createConfiguredOperatorAccess({APP_MODE:"production",OPERATOR_AUTH_CONFIG:JSON.stringify(configuration)},
      {clock:()=>START,fetcher:async()=>{requests++;return new Response(JSON.stringify({keys:[{...publicKey,kid:"fixture-key"}]}));}});
    expect(access).toBeDefined();expect(requests).toBe(0);
    expect(await verifyOperatorPrincipal(await token(),access!.verifier,access!.policy,START)).toEqual({role:"operator",subject:"fixture-operator"});
    expect(requests).toBe(1);expect(Object.isFrozen(access!.policy.allowedSubjects)).toBe(true);
  });

  it("verifies the approved key, audience, actor, client, scope and fresh MFA without transmitting the assertion",async()=>{
    const context=fixture();const assertion=await token();const verified=await context.verifier.verify(assertion);
    expect(verified).toEqual({subject:"fixture-operator",issuer:configuration.issuer,audience:configuration.audience,expiresAt:START+110_000,mfaVerified:true});
    expect(context.requests).toHaveLength(1);
    expect(context.requests[0]?.input).toBe(configuration.jwksUrl);
    expect(context.requests[0]?.init?.redirect).toBe("error");
    expect(JSON.stringify(context.requests)).not.toContain(assertion);
    const headers=new Headers(context.requests[0]?.init?.headers);expect(headers.has("authorization")).toBe(false);expect(headers.has("cookie")).toBe(false);
    expect(await verifyOperatorPrincipal(assertion,context.verifier,{mode:"production",issuer:configuration.issuer,audience:configuration.audience,allowedSubjects:configuration.allowedSubjects},START))
      .toEqual({role:"operator",subject:"fixture-operator"});
    expect(context.requests).toHaveLength(1);
  });

  it.each([
    {alg:"none"},{alg:"HS256"},{typ:"JWT"},{jku:"https://untrusted.example.invalid/keys"},
    {jwk:{kty:"RSA"}},{x5u:"https://untrusted.example.invalid/cert"},{crit:["b64"],b64:false},{kid:"../../key"},
  ])("rejects token-type, algorithm and token-directed-key confusion before fetching: %j",async(header)=>{
    const context=fixture();expect(await context.verifier.verify(await token(claims(),header))).toBeNull();expect(context.requests).toHaveLength(0);
  });

  it.each([
    {iss:"https://another.example.invalid"},{aud:"another-resource"},{aud:[configuration.audience,"another-resource"]},
    {sub:"ordinary-purchaser"},{client_id:"customer-client"},{scope:"purchase:read"},{acr:"unreviewed-strength"},
    {amr:["otp"]},{auth_time:NOW-121},{auth_time:NOW+1},{iat:NOW+6},{exp:NOW},{exp:NOW+121},{nbf:NOW+6},{jti:null},
  ])("denies a correctly signed token with insufficient or inconsistent claims: %j",async(changed)=>{
    const context=fixture();expect(await context.verifier.verify(await token(claims(changed)))).toBeNull();expect(context.requests).toHaveLength(0);
  });

  it("verifies the signature rather than trusting parsed MFA and allowlist claims",async()=>{
    const context=fixture();expect(await context.verifier.verify(await token(claims(),{},otherPair.privateKey))).toBeNull();
    const original=await token();const parts=original.split(".");parts[1]=encoded(claims({jti:"tampered-id"}));
    expect(await context.verifier.verify(parts.join("."))).toBeNull();
    expect(await context.verifier.verify(original+"=")).toBeNull();
    expect(await context.verifier.verify("x".repeat(12_001))).toBeNull();
  });

  it("does not let refreshed issuance make old MFA recent",async()=>{
    const context=fixture();context.clock.now+=110_000;
    const refreshed=await token(claims({iat:NOW+110,exp:NOW+230,auth_time:NOW-10}));
    expect(await context.verifier.verify(refreshed)).toBeNull();
    const renewed=await token(claims({iat:NOW+110,exp:NOW+230,auth_time:NOW+109}));
    expect(await context.verifier.verify(renewed)).not.toBeNull();
  });

  it("rechecks expiry after the key fetch and treats the exact freshness boundary as expired",async()=>{
    const clock={now:START};
    const verifier=new OidcOperatorAssertionVerifier(configuration,{clock:()=>clock.now,fetcher:async()=>{
      clock.now=START+110_000;return new Response(JSON.stringify({keys:[{...publicKey,kid:"fixture-key"}]}));
    }});
    expect(await verifier.verify(await token())).toBeNull();
  });

  it("single-flights concurrent key fetches and does not refresh once per unknown key ID",async()=>{
    let calls=0;let resolveFetch:(response:Response)=>void=()=>{};
    const gate=new Promise<Response>(resolve=>{resolveFetch=resolve;});
    const context=fixture({fetcher:async()=>{calls++;return gate;}});
    const assertion=await token();const first=context.verifier.verify(assertion);const second=context.verifier.verify(assertion);
    resolveFetch(new Response(JSON.stringify({keys:[{...publicKey,kid:"fixture-key"}]})));
    const result=await Promise.all([first,second]);expect(result.every(Boolean)).toBe(true);expect(calls).toBe(1);
    for(const kid of ["unpublished-one","unpublished-two"]){expect(await context.verifier.verify(await token(claims(),{kid}))).toBeNull();}
    expect(calls).toBe(1);
  });

  it("fails closed instead of using stale keys when refresh fails",async()=>{
    let calls=0;const clock={now:START};
    const verifier=new OidcOperatorAssertionVerifier(configuration,{clock:()=>clock.now,fetcher:async()=>{
      calls++;return calls===1?new Response(JSON.stringify({keys:[{...publicKey,kid:"fixture-key"}]})):new Response("unavailable",{status:503});
    }});
    const assertion=await token();expect(await verifier.verify(assertion)).not.toBeNull();
    clock.now+=31_000;expect(await verifier.verify(assertion)).toBeNull();expect(await verifier.verify(assertion)).toBeNull();expect(calls).toBe(2);
  });

  it("accepts a rotated approved key only after a bounded cache refresh",async()=>{
    const alternate=await crypto.subtle.exportKey("jwk",otherPair.publicKey);
    if(alternate instanceof ArrayBuffer)throw new Error("Expected a fixture JWK");
    let count=0;const clock={now:START};
    const verifier=new OidcOperatorAssertionVerifier(configuration,{clock:()=>clock.now,fetcher:async()=>{
      count++;return new Response(JSON.stringify({keys:[count===1?{...publicKey,kid:"fixture-key"}:{...alternate,kid:"rotated-key"}]}));
    }});
    expect(await verifier.verify(await token())).not.toBeNull();
    const next=await token(claims(),{kid:"rotated-key"},otherPair.privateKey);
    expect(await verifier.verify(next)).toBeNull();clock.now+=30_000;
    expect(await verifier.verify(next)).not.toBeNull();expect(await verifier.verify(await token())).toBeNull();expect(count).toBe(2);
  });

  it("rejects ambiguous, weak, private and inappropriate signing keys",async()=>{
    const key={...publicKey,kid:"fixture-key"};const assertion=await token();
    for(const keys of [[key,key],[{...key,e:"Aw"}],[{...key,n:"AQAB"}],[{...key,d:"private"}],[{...key,alg:"HS256"}],[{...key,use:"enc"}],[{...key,key_ops:["encrypt"]}]]){
      expect(await fixture({document:{keys}}).verifier.verify(assertion)).toBeNull();
    }
  });

  it("bounds key responses and rejects redirect responses",async()=>{
    const assertion=await token();
    const oversized=fixture({fetcher:async()=>new Response(JSON.stringify({keys:[],padding:"x".repeat(33_000)}))});
    expect(await oversized.verifier.verify(assertion)).toBeNull();
    expect(await fixture({fetcher:async()=>new Response(null,{status:302,headers:{location:"https://untrusted.example.invalid"}})}).verifier.verify(assertion)).toBeNull();
  });
});
