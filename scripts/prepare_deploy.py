#!/usr/bin/env python3
"""Prepare reviewed private configuration for an explicit environment dispatch."""
import json
import os
from pathlib import Path
import sys
from validate_release import validate_evidence, validate_staging_config, validate_configuration_binding


def main():
    try:
        target = os.environ['SANTA_TARGET']
        if target not in ('staging', 'production'):
            raise ValueError('target')
        evidence = json.loads(os.environ['SANTA_RELEASE_EVIDENCE'])
        adult = json.loads(os.environ['SANTA_ADULT_CONFIG'])
        viewer = json.loads(os.environ['SANTA_VIEWER_CONFIG'])
        errors = validate_evidence(evidence, target, os.environ['SANTA_COMMIT'])
        errors += validate_staging_config(adult, viewer, target)
        errors += validate_configuration_binding(evidence, adult, viewer)
        if errors:
            print('Deployment blocked: ' + ', '.join(sorted(set(errors))), file=sys.stderr)
            return 1
        # Config paths are repository-relative and validated before Wrangler runs.
        # Existing remote resources/secrets and protected environments are prerequisites.
        for role, config in (('adult', adult), ('viewer', viewer)):
            destination = Path(f'.santa-{role}.private.json')
            descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w') as stream:
                json.dump(config, stream)
        print('Reviewed deployment configuration prepared; no credentials were logged.')
        return 0
    except (KeyError, ValueError, TypeError, OSError):
        print('Deployment blocked: private_configuration_unavailable', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
