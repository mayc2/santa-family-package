#!/usr/bin/env python3
"""Exercise both already-running local Workers with disposable synthetic data only."""
from pathlib import Path
from urllib.request import build_opener, HTTPCookieProcessor, HTTPRedirectHandler, Request
from urllib.error import HTTPError
from urllib.parse import urlsplit
from http.cookiejar import CookieJar
import hashlib
import json
import time
import uuid
import re

LOCAL_ORIGINS = {"http://localhost:8787", "http://localhost:8788"}
MAX_RESPONSE_BYTES = 4 * 1024 * 1024


class SmokeError(Exception):
    """A closed diagnostic; request bodies, cookies and server errors stay private."""


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        raise SmokeError("redirect_refused")

project=Path(__file__).resolve().parents[1]
checks=[]
stage='configuration'

def check(name,value):
    if not value: raise AssertionError(name)
    checks.append(name)

class Client:
    def __init__(self, origin):
        if origin not in LOCAL_ORIGINS:
            raise SmokeError("local_origin_required")
        self.origin=origin
        self.opener=build_opener(NoRedirects(), HTTPCookieProcessor(CookieJar()))
        self.csrf=None
    def call(self,path,method='GET',body=None,extra=None,csrf=True):
        if not re.fullmatch(r"/(?:[A-Za-z0-9_.~-]+/)*[A-Za-z0-9_.~-]*", path) or any(part in (".", "..") for part in path.split("/")):
            raise SmokeError("local_path_required")
        headers={'Accept':'application/json','Cache-Control':'no-store'}
        if method not in ('GET','HEAD'):
            headers.update({'Origin':self.origin,'Content-Type':'application/json'})
            if csrf and self.csrf: headers['x-csrf-token']=self.csrf
        if extra: headers.update(extra)
        request=Request(self.origin+path,data=None if body is None else json.dumps(body).encode(),headers=headers,method=method)
        try:
            response=self.opener.open(request,timeout=40)
        except HTTPError as error:
            response=error
        with response:
            if response.geturl() != self.origin + path:
                raise SmokeError("unexpected_response_origin")
            data=response.read(MAX_RESPONSE_BYTES + 1)
            if len(data) > MAX_RESPONSE_BYTES:
                raise SmokeError("response_too_large")
            return response.status,dict(response.headers),data
    def json(self,path,method='GET',body=None):
        status,headers,data=self.call(path,method,body)
        parsed=json.loads(data)
        if status>=400 or not isinstance(parsed, dict):
            raise SmokeError('json_request_failed')
        return parsed

def main() -> int:
    global checks, stage
    checks = []
    stage = "configuration"
    adult=Client('http://localhost:8787')
    viewer=Client('http://localhost:8788')
    anonymous=Client('http://localhost:8787')

    try:
        for surface in (adult,viewer):
            code,headers,body=surface.call('/')
            headers={key.lower():value for key,value in headers.items()}
            text=body.decode()
            check('static document served as HTML',code==200 and headers.get('content-type','').startswith('text/html'))
            check('static document never leaks referrers',headers.get('referrer-policy')=='no-referrer')
            policy=headers.get('content-security-policy','')
            check('CSP permits only self-hosted scripts',"script-src 'self'" in policy and "unsafe-inline" not in policy and "unsafe-eval" not in policy)
            check('CSP blocks framing',"frame-ancestors 'none'" in policy)
            check('static markup has no inline code',not re.search(r'<style\b|\son\w+=|<script(?![^>]*\bsrc=)',text,re.I))
            for asset in ('/app.js','/styles.css'):
                status,asset_headers,data=surface.call(asset)
                check('isolated local UI bundle readable',status==200 and len(data)>100)
            check('unknown API never falls back to HTML',surface.call('/api/not-a-route')[0]==404)
        configuration=adult.json('/api/config')
        check('synthetic sales only',configuration['mode']=='synthetic' and configuration['syntheticOnly'] is True and configuration['salesEnabled'])
        check('no initial adult principal',adult.json('/api/session')['principal'] is None)
        check('viewer storefront API absent',viewer.call('/api/config')[0]==404)
        stage='checkout'
        checkout=adult.json('/api/checkout','POST',{'email':f'fixture-{uuid.uuid4().hex[:12]}@example.invalid','attemptKey':str(uuid.uuid4())})
        order=checkout['orderId']
        check('fixture checkout uses only adult origin',urlsplit(checkout['checkoutUrl']).netloc=='localhost:8787')
        adult.json('/api/fixtures/checkout/pay','POST',{'orderId':order})
        returned=adult.json('/api/checkout/return','POST',{'orderId':order})
        adult.csrf=returned['csrfToken']
        check('verified return establishes scoped checkout session',returned['principal']['role']=='checkout')
        check('session secret not exposed in JSON','token' not in returned and 'token' not in returned['principal'])
        stage='authority'
        path='/api/orders/'+order
        authority=adult.json(path+'/authority')
        check('explicit authority notice required',authority['required'] and not authority['accepted'] and authority['policy']['method']=='synthetic-fixture')
        adult.json(path+'/authority','POST',{'policyVersion':authority['policy']['version'],'confirmed':True})
        check('authority confirmation persisted',adult.json(path+'/authority')['accepted'])
        children=[{'displayName':'Winter Finch','interest':'paper stars','achievement':'helping a friend'}, {'displayName':'River Snow','interest':'winter birds'}]
        draft={'expectedVersion':0,'authorityConfirmed':True,'children':children}
        check('draft mutation rejects missing CSRF',adult.call(path+'/draft','PATCH',draft,csrf=False)[0]==403)
        check('draft mutation rejects foreign origin',adult.call(path+'/draft','PATCH',draft,extra={'Origin':'https://unrelated.invalid'})[0]==403)
        stage='helper'
        invitation=adult.json(path+'/invitations','POST',{})
        helper=Client('http://localhost:8787')
        grant=helper.json('/api/helper/claim','POST',{'token':urlsplit(invitation['url']).fragment})
        helper.csrf=grant['csrfToken']
        check('helper receives only helper role',grant['principal']['role']=='helper')
        check('helper cannot read financial status',helper.call(path+'/refund')[0] in (401,403,404))
        check('helper cannot export purchaser data',helper.call('/api/account/rights','POST',{'kind':'export','orderId':order})[0] in (401,403,404))
        adult.json(path+'/sharing/revoke','POST',{'capabilityId':invitation['capabilityId']})
        check('helper session revoked with invitation',helper.call(path)[0] in (401,403,404))
        stage='personalization'
        saved=adult.json(path+'/draft','PATCH',draft)
        check('draft saved once',saved['draft']['version']==1)
        check('identical draft retry preserves saved version',adult.json(path+'/draft','PATCH',draft)['draft']['version']==1)
        stale={**draft,'children':[{'displayName':'Changed Fixture'}]}
        check('stale draft cannot overwrite different content',adult.call(path+'/draft','PATCH',stale)[0]==409)
        submit={'expectedDraftVersion':1,'submissionKey':str(uuid.uuid4())}
        revision=adult.json(path+'/submit','POST',submit)
        replay=adult.json(path+'/submit','POST',submit)
        check('submission replay keeps revision and deadline',replay['revision']['id']==revision['revision']['id'] and replay['revision']['deadlineAt']==revision['revision']['deadlineAt'])
        stage='native_workflow'
        status=None
        for _ in range(45):
            status=adult.json(path)
            if len(status['assets'])==6: break
            time.sleep(1)
        check('native workflow published six validated assets',status is not None and len(status['assets'])==6 and status['order']['fulfillmentState']=='ready')
        check('checkout session excludes financial fields','amountMinor' not in status['order'] and 'refundState' not in status['order'])
        stage='adult_assets'
        for asset in status['assets']:
            code,headers,body=adult.call(asset['url'])
            headers={key.lower():value for key,value in headers.items()}
            check('authorized asset readable',code==200)
            check('authorized asset never publicly cached','no-store' in headers.get('cache-control',''))
            if asset['kind'].endswith('_pdf'):
                check('actual PDF bytes returned',body.startswith(b'%PDF-') and headers.get('content-type','').startswith('application/pdf'))
            else:
                check('actual MP3 fixture returned',len(body)==120168 and hashlib.sha256(body).hexdigest()=='bde3443e4bc67ea4ded15f9b83b26190ed461a6db7d61cf79b53efd44a4e2425')
                code,range_headers,segment=adult.call(asset['url'],extra={'Range':'bytes=0-99'})
                check('audio range requests supported',code==206 and len(segment)==100)
            check('anonymous asset access denied',anonymous.call(asset['url'])[0] in (401,403,404))
        stage='presentation'
        share=adult.json(path+'/presentation','POST',{})
        check('presentation uses separate origin',urlsplit(share['url']).netloc=='localhost:8788')
        check('unredeemed viewer has no package',viewer.call('/api/presentation')[0] in (401,403,404))
        redeem=viewer.json('/api/presentation/redeem','POST',{'token':urlsplit(share['url']).fragment})
        check('viewer redemption is explicit',redeem.get('opened') is True)
        family=viewer.json('/api/presentation')
        check('viewer manifest has exactly two children',len(family['children'])==2)
        check('viewer manifest excludes commerce keys',not any(key in json.dumps(family) for key in ('amountMinor','currency','checkout','receipt','refund')))
        for child in family['children']:
            for key in ('letterUrl','certificateUrl','audioUrl'):
                code,headers,body=viewer.call(child[key])
                check('viewer authorized asset readable',code==200)
        stage='revocation'
        adult.json(path+'/sharing/revoke','POST',{'capabilityId':share['capabilityId']})
        check('revocation invalidates current viewer session',viewer.call('/api/presentation')[0] in (401,403,404))
        check('revocation denies old asset route',viewer.call(family['children'][0]['letterUrl'])[0] in (401,403,404,410))
        check('checkout session cannot request financial help',adult.call(path+'/help','POST',{})[0] in (401,403,404))
        report={'status':'passed','surface':'actual local adult and viewer Workers with D1/R2/Workflow bindings','synthetic_only':True,'checks':checks,'checks_count':len(checks),'browser_status':'not exercised by HTTP smoke','provider_mode':'deterministic synthetic adapters','not_exercised':['browser rendering and interactive UI','mailbox OTP through real transport','live payment/email/generation providers']}
        evidence=project/'artifacts'/'verification'
        evidence.mkdir(parents=True,exist_ok=True)
        (evidence/'local-http-flow.json').write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps(report))
        return 0
    except Exception:
        print(json.dumps({'status':'failed','stage':stage,'code':'local_http_check_failed','checks_completed':len(checks)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
