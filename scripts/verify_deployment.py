#!/usr/bin/env python3
"""Verify the two deployed origins and viewer binding while sales stay disabled."""
import json
from pathlib import Path
import sys
import urllib.error
import urllib.request
from validate_release import valid_origin


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def read_json(opener, url, expected_status=200):
    try:
        response = opener.open(urllib.request.Request(url, headers={'Accept':'application/json'}), timeout=15)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        body = response.read(8193)
        if response.status != expected_status or len(body)>8192:
            raise ValueError('response_unverified')
        value = json.loads(body)
        if not isinstance(value,dict):
            raise ValueError('response_unverified')
        return value


def check_deployment(config, opener):
    if not isinstance(config,dict) or not isinstance(config.get('vars'),dict):
        raise ValueError('configuration')
    variables=config['vars']
    if variables.get('LIVE_SALES_ENABLED') != 'false':
        raise ValueError('sales_must_remain_disabled')
    adult,viewer=variables.get('ADULT_ORIGIN'),variables.get('VIEWER_ORIGIN')
    if not valid_origin(adult) or not valid_origin(viewer) or adult==viewer:
        raise ValueError('origins')
    for origin,service in ((adult,'adult-api'),(viewer,'viewer')):
        if read_json(opener,origin+'/health') != {'status':'ok','service':service}:
            raise ValueError('health')
    if read_json(opener,adult+'/api/config').get('salesEnabled') is not False:
        raise ValueError('sales_must_remain_disabled')
    # An anonymous 401 from the named gateway verifies the actual service binding
    # without creating a session, touching a customer package or exposing a token.
    if read_json(opener,viewer+'/api/presentation',401).get('error')!='invitation_required':
        raise ValueError('viewer_binding')


def main():
    try:
        config=json.loads(Path('.santa-adult.private.json').read_text())
        check_deployment(config,urllib.request.build_opener(NoRedirect()))
        print('Both origins and the viewer gateway respond; checkout remains disabled. Release acceptance and activation are separate.')
        return 0
    except (OSError, KeyError, TypeError, ValueError, urllib.error.URLError):
        print('Post-deploy verification failed: health_or_sales_state_unverified',file=sys.stderr)
        return 1


if __name__=='__main__':
    raise SystemExit(main())
