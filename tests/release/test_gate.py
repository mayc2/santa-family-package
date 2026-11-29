"""Release gates must not convert local fixtures into approval for live customers."""
from datetime import datetime, timezone
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("release_gate", Path(__file__).parents[2] / "scripts/validate_release.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
NOW = datetime(2026, 11, 28, tzinfo=timezone.utc)
SHA = "a" * 40


class ReleaseGateTests(unittest.TestCase):
    def evidence(self, target="production"):
        names = gate.GATES if target == "production" else ("account", "syntheticTestBudget", "resourceIsolation", "testProviders")
        return {"schemaVersion": 1, "target": target, "commitSha": SHA, "reviewedAt": "2026-11-28T00:00:00Z",
                "configurationDigests": {"adult":"c"*64,"viewer":"d"*64},
                "maximumTestSpendMinor": 100, "approvals": {name: {"approved": True, "evidenceRef": "synthetic-proof", "reviewerRef": "synthetic-reviewer"} for name in names},
                "criteria": [{"id": criterion, "status": "passed", "commitSha": SHA, "evidenceRef": "synthetic-proof", "environment": "staging"} for criterion in gate.CRITERIA],
                "branchProtectionVerified": True, "externalMonitorVerified": True}

    def test_missing_and_stale_evidence_fail_closed(self):
        self.assertTrue(gate.validate_evidence({}, "production", SHA, NOW))
        evidence = self.evidence()
        evidence["reviewedAt"] = "2025-11-28T00:00:00Z"
        self.assertIn("review_expired_or_future", gate.validate_evidence(evidence, "production", SHA, NOW))

    def test_local_success_cannot_substitute_for_staging_acceptance(self):
        evidence = self.evidence()
        evidence["criteria"][0]["environment"] = "local"
        self.assertIn("acceptance_not_proven:A01", gate.validate_evidence(evidence, "production", SHA, NOW))

    def test_failed_blocked_duplicate_or_missing_scenario_never_passes(self):
        for status in ("failed", "blocked", "not_executed"):
            evidence = self.evidence()
            evidence["criteria"][3]["status"] = status
            self.assertIn("acceptance_not_proven:A04", gate.validate_evidence(evidence, "production", SHA, NOW))
        evidence = self.evidence()
        evidence["criteria"][-1] = evidence["criteria"][0]
        self.assertIn("acceptance_inventory_incomplete", gate.validate_evidence(evidence, "production", SHA, NOW))

    def test_exact_commit_and_explicit_review_records_are_required(self):
        evidence = self.evidence()
        evidence["approvals"]["childData"]["approved"] = "true"
        self.assertTrue(gate.validate_evidence(evidence, "production", "b" * 40, NOW))

    def test_staging_budget_and_isolation_approval_are_not_inferred(self):
        evidence = self.evidence("staging")
        self.assertEqual(gate.validate_evidence(evidence, "staging", SHA, NOW), [])
        evidence["maximumTestSpendMinor"] = 0
        self.assertIn("test_budget_required", gate.validate_evidence(evidence, "staging", SHA, NOW))

    def test_only_complete_current_evidence_passes_production_validation(self):
        self.assertEqual(gate.validate_evidence(self.evidence(), "production", SHA, NOW), [])


if __name__ == "__main__":
    unittest.main()
