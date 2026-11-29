#!/usr/bin/env python3
"""Fail-closed validation of private deployment/release evidence; no network calls."""
import argparse
import hashlib
import ipaddress
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

GATES = ("entity", "childData", "providers", "quality", "identity", "capacity", "operations", "release")
CRITERIA = tuple(f"A{index:02}" for index in range(1, 36))


def valid_origin(value):
    try:
        url = urlsplit(value)
        if url.hostname:
            try:
                ipaddress.ip_address(url.hostname)
                return False
            except ValueError:
                pass
        return (url.scheme == "https" and bool(url.hostname) and "." in url.hostname and value == "https://" + url.hostname and not url.username and not url.password
                and not url.path and not url.query and not url.fragment and not url.hostname.endswith((".invalid", ".example"))
                and url.hostname not in {"localhost", "example.com", "example.org", "example.net"})
    except (TypeError, ValueError):
        return False


def validate_evidence(evidence, target, expected_commit, now=None):
    """Return bounded diagnostic codes only; never print private configuration."""
    errors = []
    now = now or datetime.now(timezone.utc)
    if not isinstance(evidence, dict):
        return ["evidence_object_required"]
    if evidence.get("schemaVersion") != 1 or evidence.get("target") != target:
        errors.append("evidence_version_or_target")
    if not re.fullmatch(r"[a-f0-9]{40}", expected_commit or "") or evidence.get("commitSha") != expected_commit:
        errors.append("commit_mismatch")
    try:
        reviewed = datetime.fromisoformat(evidence["reviewedAt"].replace("Z", "+00:00"))
        age = (now - reviewed).total_seconds()
        if not 0 <= age <= 7 * 24 * 3600:
            errors.append("review_expired_or_future")
    except (KeyError, TypeError, ValueError, AttributeError):
        errors.append("review_timestamp_required")
    approvals = evidence.get("approvals", {})
    if not isinstance(approvals, dict):
        approvals = {}
    digests = evidence.get("configurationDigests", {})
    if not isinstance(digests, dict) or any(not re.fullmatch(r"[a-f0-9]{64}", str(digests.get(role, ""))) for role in ("adult", "viewer")):
        errors.append("reviewed_configuration_digests_required")
    required = ("account", "syntheticTestBudget", "resourceIsolation", "testProviders") if target == "staging" else GATES
    for gate in required:
        record = approvals.get(gate)
        if not isinstance(record, dict) or record.get("approved") is not True or not record.get("evidenceRef") or not record.get("reviewerRef"):
            errors.append(f"approval_required:{gate}")
    if target == "staging":
        budget = evidence.get("maximumTestSpendMinor")
        if type(budget) is not int or budget <= 0:
            errors.append("test_budget_required")
    else:
        rows = evidence.get("criteria")
        if not isinstance(rows, list):
            rows = []
        mapping = {row.get("id"): row for row in rows if isinstance(row, dict) and isinstance(row.get("id"), str)}
        if len(rows) != 35 or set(mapping) != set(CRITERIA):
            errors.append("acceptance_inventory_incomplete")
        for criterion in CRITERIA:
            row = mapping.get(criterion, {})
            if row.get("status") != "passed" or row.get("commitSha") != expected_commit or not row.get("evidenceRef") or row.get("environment") != "staging":
                errors.append(f"acceptance_not_proven:{criterion}")
        if evidence.get("branchProtectionVerified") is not True or evidence.get("externalMonitorVerified") is not True:
            errors.append("repository_or_monitor_gate")
    return errors


def config_digest(configuration):
    return hashlib.sha256(json.dumps(configuration, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def validate_configuration_binding(evidence, adult, viewer):
    digests = evidence.get("configurationDigests", {}) if isinstance(evidence, dict) else {}
    if not isinstance(digests, dict):
        return ["reviewed_configuration_mismatch"]
    return [] if all(digests.get(role) == config_digest(config) for role, config in (("adult", adult), ("viewer", viewer))) else ["reviewed_configuration_mismatch"]


def validate_staging_config(adult, viewer, target="staging"):
    errors = []
    if not isinstance(adult, dict) or not isinstance(viewer, dict):
        return ["config_objects_required"]
    variables = adult.get("vars", {})
    if not isinstance(variables, dict):
        return ["config_variables_required"]
    if variables.get("APP_MODE") != target or variables.get("LIVE_SALES_ENABLED") != "false":
        errors.append("deployment_mode_required")
    public_keys = {"APP_MODE", "ADULT_ORIGIN", "VIEWER_ORIGIN", "LIVE_SALES_ENABLED"}
    if set(variables) - public_keys:
        errors.append("private_settings_must_use_worker_secrets")
    if not valid_origin(variables.get("ADULT_ORIGIN")) or not valid_origin(variables.get("VIEWER_ORIGIN")) or variables.get("ADULT_ORIGIN") == variables.get("VIEWER_ORIGIN"):
        errors.append("distinct_https_origins_required")
    for role, config, main in (("adult", adult, "src/worker-api/index.ts"), ("viewer", viewer, "src/viewer-worker/index.ts")):
        allowed_keys = {"$schema", "name", "main", "account_id", "compatibility_date", "compatibility_flags", "workers_dev", "preview_urls", "send_metrics", "assets", "vars", "d1_databases", "r2_buckets", "workflows", "services", "triggers", "observability", "rules", "routes"}
        if set(config) - allowed_keys:
            errors.append(f"unexpected_configuration_field:{role}")
        if config.get("main") != main or not str(config.get("name", "")).endswith("-" + target):
            errors.append(f"staging_identity_required:{role}")
        if config.get("workers_dev") is not False or config.get("preview_urls") is not False:
            errors.append(f"public_preview_disabled:{role}")
        if config.get("build") or config.get("env") or config.get("unsafe"):
            errors.append(f"unsupported_deployment_configuration:{role}")
        assets = config.get("assets")
        if assets != {"directory": f"./dist/{role}", "binding": "ASSETS", "run_worker_first": True}:
            errors.append(f"restricted_static_assets_required:{role}")
        if config.get("send_metrics") is not False:
            errors.append(f"cli_metrics_disabled:{role}")
        expected_origin = variables.get("ADULT_ORIGIN" if role == "adult" else "VIEWER_ORIGIN")
        expected_host = urlsplit(expected_origin).hostname if isinstance(expected_origin,str) else None
        if config.get("routes") != [{"pattern": expected_host, "custom_domain": True}] or not expected_host:
            errors.append(f"exact_reviewed_domain_required:{role}")
        if not re.fullmatch(r"[a-f0-9]{32}", str(config.get("account_id", ""))):
            errors.append(f"explicit_account_required:{role}")
        telemetry = config.get("observability", {})
        if not isinstance(telemetry, dict) or not isinstance(telemetry.get("logs"), dict) or telemetry.get("redact_query_string") is not True or telemetry["logs"].get("invocation_logs") is not False:
            errors.append(f"telemetry_privacy_required:{role}")
    if adult.get("account_id") != viewer.get("account_id"):
        errors.append("service_binding_account_mismatch")
    databases = adult.get("d1_databases", [])
    buckets = adult.get("r2_buckets", [])
    if not isinstance(databases, list) or len(databases) != 1 or not isinstance(databases[0], dict) or databases[0].get("binding") != "ORDER_DB" or not str(databases[0].get("database_name", "")).endswith("-" + target):
        errors.append("isolated_staging_database_required")
    elif not re.fullmatch(r"[a-f0-9-]{36}", str(databases[0].get("database_id", ""))) or databases[0].get("migrations_dir") != "migrations":
        errors.append("explicit_database_and_migrations_required")
    if not isinstance(buckets, list) or len(buckets) != 1 or not isinstance(buckets[0], dict) or buckets[0].get("binding") != "PACKAGE_ASSETS" or not str(buckets[0].get("bucket_name", "")).endswith("-" + target):
        errors.append("isolated_staging_bucket_required")
    services = viewer.get("services", [])
    if not isinstance(services, list) or len(services) != 1 or services[0] != {"binding": "PRESENTATION", "service": adult.get("name"), "entrypoint": "PresentationGateway"}:
        errors.append("restricted_viewer_binding_required")
    for resource in ("d1_databases", "r2_buckets", "workflows", "queues", "kv_namespaces", "ai"):
        if viewer.get(resource):
            errors.append(f"viewer_binding_forbidden:{resource}")
    if viewer.get("vars") != {"APP_MODE":target,"ADULT_ORIGIN":variables.get("ADULT_ORIGIN"),"VIEWER_ORIGIN":variables.get("VIEWER_ORIGIN")}:
        errors.append("viewer_configuration_scope")
    workflows = adult.get("workflows")
    if not isinstance(workflows,list) or len(workflows)!=1 or not isinstance(workflows[0],dict) or workflows[0].get("binding")!="FULFILLMENT" or workflows[0].get("class_name")!="FamilyFulfillment" or not str(workflows[0].get("name", "")).endswith("-"+target):
        errors.append("fulfillment_binding_required")
    if adult.get("triggers") != {"crons":["* * * * *"]}:
        errors.append("independent_maintenance_schedule_required")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--target", choices=("staging", "production"), required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--adult-config", type=Path)
    parser.add_argument("--viewer-config", type=Path)
    args = parser.parse_args()
    try:
        evidence = json.loads(args.evidence.read_text())
        errors = validate_evidence(evidence, args.target, args.commit)
        if not args.adult_config or not args.viewer_config:
            errors.append("deployment_configuration_required")
        else:
            adult, viewer = json.loads(args.adult_config.read_text()), json.loads(args.viewer_config.read_text())
            errors.extend(validate_staging_config(adult, viewer, args.target))
            errors.extend(validate_configuration_binding(evidence, adult, viewer))
    except (OSError, ValueError, TypeError):
        errors = ["evidence_or_configuration_unreadable"]
    if errors:
        print("Release blocked: " + ", ".join(sorted(set(errors))), file=sys.stderr)
        return 1
    print(f"Verified {args.target} evidence for the requested commit. No deployment performed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
