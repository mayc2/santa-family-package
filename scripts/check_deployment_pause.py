#!/usr/bin/env python3
"""Read-only pre-migration verification of the currently deployed sales pause."""
import json
from pathlib import Path
import subprocess
import sys


def query(command):
    result = subprocess.run(['node','node_modules/wrangler/bin/wrangler.js','d1','execute','ORDER_DB','--remote',
                             '--config','.santa-adult.private.json','--json','--command',command],
                            capture_output=True,text=True,check=True,timeout=30)
    decoded=json.loads(result.stdout)
    if not isinstance(decoded,list) or len(decoded)!=1 or decoded[0].get('success') is not True or not isinstance(decoded[0].get('results'),list):
        raise ValueError('query_unverified')
    return decoded[0]['results']


def check_pause(config, read=query):
    if config.get('vars',{}).get('APP_MODE')!='production':
        return
    tables=read("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('orders','admission_control') ORDER BY name")
    names={row.get('name') for row in tables}
    # A fresh isolated database has no payable order or admission state. Any
    # partial/unknown existing application schema must be reviewed explicitly.
    if not names:
        return
    if names!={'orders','admission_control'}:
        raise ValueError('partial_application_schema')
    rows=read('SELECT sales_paused FROM admission_control WHERE id=1')
    if rows!=[{'sales_paused':1}]:
        raise ValueError('current_sales_not_paused')


def main():
    try:
        check_pause(json.loads(Path('.santa-adult.private.json').read_text()))
        print('Current production admission is paused or the approved database is unused.')
        return 0
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        print('Deployment blocked: current_admission_unverified',file=sys.stderr)
        return 1


if __name__=='__main__':
    raise SystemExit(main())
