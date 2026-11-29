import { canonicalJson, digest, requireReference, requireSafeInteger } from "../domain/order-policy";
import type { DeletionTombstone, OperationsAlertCode, OperationsOptions } from "./types";

export class RetentionService {
  constructor(private readonly options: OperationsOptions, private readonly alert: (code: OperationsAlertCode) => Promise<void>) {}
  private now(): number { const now = this.options.clock(); requireSafeInteger(now, "server timestamp"); return now; }

  async requestDeletion(input: {orderId: string; scope: "draft" | "content"; expectedDraftVersion?: number}): Promise<{status: "pending" | "completed" | "rejected"; deletionId?: string}> {
    requireReference(input.orderId, "order reference");
    const order = await this.options.ledger.getOrder(input.orderId); if (!order) return {status: "rejected"};
    const pending = await this.options.db.prepare("SELECT id, scope FROM deletion_intents WHERE order_id = ? AND state = 'pending'").bind(order.id).first<{id: string; scope: string}>();
    if (pending) return pending.scope === input.scope ? {status: "pending", deletionId: pending.id} : {status: "rejected"};
    if (order.contentState === "deleted") return {status: "completed"};
    if (input.scope === "draft" && order.latestRevisionId !== null) return {status: "rejected"};
    const draft = input.scope === "draft" ? await this.options.ledger.getDraft(order.id) : null;
    if (input.scope === "draft" && !draft?.payload) return {status: "completed"};
    if (input.expectedDraftVersion !== undefined && draft?.version !== input.expectedDraftVersion) return {status: "rejected"};
    const generation = order.deletionGeneration + 1;
    const deletionId = `delete:${await digest(`${order.id}:${generation}:${input.scope}:${draft?.version ?? "all"}`)}`;
    const key = `deletion-intents/${deletionId}.json`;
    const proposed: DeletionTombstone = {version: 1, deletionId, orderId: order.id, scope: input.scope, draftVersion: draft?.version ?? null, generation, createdAt: this.now()};
    const body = canonicalJson(proposed);
    // The tombstone survives any D1 rollback and must exist before removal starts.
    await this.options.assets.put(key, body, {onlyIf: {etagDoesNotMatch: "*"}, httpMetadata: {contentType: "application/json"}, customMetadata: {sha256: await digest(body)}});
    const tombstone = await this.readTombstone(key);
    if (!tombstone || tombstone.orderId !== order.id || tombstone.scope !== input.scope || tombstone.generation !== generation) {
      await this.alert("deletion_uncertain"); return {status: "rejected"};
    }
    const accepted = await this.options.ledger.beginDeletion({orderId: order.id, deletionId, scope: input.scope, externalManifestRef: key,
      expectedGeneration: order.deletionGeneration, targetGeneration: generation, ...(draft ? {expectedDraftVersion: draft.version} : {}), requestedAt: tombstone.createdAt, now: this.now()});
    if (accepted.status === "rejected") return {status: "rejected"};
    await this.options.ports.revokeOrderAccess(order.id);
    return {status: "pending", deletionId};
  }

  private async readTombstone(key: string): Promise<DeletionTombstone | null> {
    if (!key.startsWith("deletion-intents/")) return null;
    const object = await this.options.assets.get(key); if (!object || object.size > 4096) return null;
    const body = await object.text(); if (await digest(body) !== object.customMetadata?.sha256) return null;
    try {
      const value: unknown = JSON.parse(body);
      if (typeof value !== "object" || value === null) return null;
      const record = value as Partial<DeletionTombstone>;
      if (record.version !== 1 || typeof record.orderId !== "string" || typeof record.deletionId !== "string"
        || !["draft", "content"].includes(String(record.scope)) || !Number.isSafeInteger(record.generation) || (record.generation ?? 0) < 1
        || !Number.isSafeInteger(record.createdAt) || (record.createdAt ?? -1) < 0) return null;
      if (record.scope === "content" ? record.draftVersion !== null : !Number.isSafeInteger(record.draftVersion) || (record.draftVersion ?? 0) < 1) return null;
      requireReference(record.orderId, "order reference"); requireReference(record.deletionId, "deletion reference");
      if (key !== `deletion-intents/${record.deletionId}.json`) return null;
      return record as DeletionTombstone;
    } catch { return null; }
  }

  async processDeletion(deletionId: string): Promise<{status: "completed" | "pending" | "rejected"; removed: number}> {
    const deletion = await this.options.ledger.getDeletion(deletionId);
    if (!deletion) return {status: "rejected", removed: 0};
    const tombstone = await this.readTombstone(deletion.externalManifestRef);
    if (!tombstone || tombstone.orderId !== deletion.orderId || tombstone.generation !== deletion.generation || tombstone.scope !== deletion.scope) {
      await this.alert("deletion_uncertain"); return {status: "rejected", removed: 0};
    }
    await this.options.ports.revokeOrderAccess(deletion.orderId);
    const uncertain = await this.options.db.prepare("SELECT COUNT(*) AS total FROM provider_attempts WHERE order_id = ? AND status IN ('in_flight','unknown')")
      .bind(deletion.orderId).first<{total: number}>();
    // Private stage receipts may be the only proof of an already-billed result. Keep them
    // inaccessible until reconciliation resolves every object-producing attempt.
    if (uncertain?.total) { await this.alert("deletion_uncertain"); return {status: "pending", removed: 0}; }
    let removed = 0;
    if (deletion.scope === "content") {
      const prefix = `orders/${deletion.orderId}/`;
      // Always start at the beginning. New late objects cannot hide behind an old list cursor.
      const page = await this.options.assets.list({prefix, limit: this.options.policy.objectPageSize});
      if (page.objects.length) {
        await this.options.assets.delete(page.objects.map((object) => object.key));
        removed = page.objects.length;
      }
      if (page.truncated) return {status: "pending", removed};
      const remaining = await this.options.assets.list({prefix, limit: 1});
      if (remaining.objects.length) return {status: "pending", removed};
    }
    if (deletion.state === "completed") return {status: "completed", removed};
    const complete = await this.options.ledger.completeDeletion({deletionId, objectsSwept: true, now: this.now()});
    if (complete.status === "rejected") return {status: "pending", removed};
    await this.options.db.prepare("UPDATE outbox_actions SET state = 'completed', updated_at = ? WHERE action_key = ?")
      .bind(this.now(), `delete:${deletionId}`).run();
    return {status: "completed", removed};
  }

  async scheduleDue(limit: number, assertLease?: () => Promise<void>): Promise<number> {
    const now = this.now(); const policy = this.options.policy;
    const progress = await this.options.db.prepare("SELECT cursor, next_run_at AS nextRunAt FROM maintenance_progress WHERE job = 'retention'").first<{cursor: string; nextRunAt: number}>();
    if (progress && progress.nextRunAt > now) return 0;
    const rows = (await this.options.db.prepare(`SELECT o.id FROM orders o LEFT JOIN drafts d ON d.order_id = o.id
      WHERE o.id > ? AND o.content_state = 'active' AND o.payment_ref IS NOT NULL
      AND ((o.initial_ready_at IS NOT NULL AND o.initial_ready_at + json_extract(o.policy_json, '$.accessWindowMs') - MIN(?,CAST(json_extract(o.policy_json,'$.accessWindowMs')/2 AS INTEGER)) <= ?)
        OR (o.initial_ready_at IS NULL AND (EXISTS (SELECT 1 FROM refund_obligations WHERE order_id = o.id) OR EXISTS (SELECT 1 FROM revisions WHERE order_id=o.id AND terminal_at IS NOT NULL)))
        OR (o.latest_revision_id IS NULL AND d.payload_json IS NOT NULL AND d.saved_at + ? - ? <= ?))
      ORDER BY o.id LIMIT ?`).bind(progress?.cursor ?? "",policy.accessExpiryNoticeMs, now, policy.draftRetentionMs, policy.draftNoticeMs, now, limit).all<{id: string}>()).results;
    for (const row of rows) {
      await assertLease?.();
      const order = await this.options.ledger.getOrder(row.id); if (!order) continue;
      if (order.initialReadyAt !== null) {
        const expiresAt=order.initialReadyAt+order.policy.accessWindowMs;
        if (expiresAt<=now) await this.requestDeletion({orderId:order.id,scope:'content'});
        else {
          const actionKey=`expiry:${order.id}`;
          await this.options.db.batch([
            this.options.db.prepare(`INSERT OR IGNORE INTO outbox_actions(action_key,order_id,kind,available_at,created_at,updated_at)
              SELECT ?,id,'notify_expiry',?,?,? FROM orders WHERE id=? AND content_state='active' AND initial_ready_at=?`)
              .bind(actionKey,now,now,now,order.id,order.initialReadyAt),
            this.options.db.prepare(`INSERT OR IGNORE INTO access_expiry_notices SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM outbox_actions WHERE action_key=?)`)
              .bind(order.id,expiresAt,now,actionKey,actionKey),
          ]);
        }
        continue;
      }
      if (order.initialReadyAt === null) {
        const terminal = await this.options.db.prepare(`SELECT MIN(decided_at) AS decidedAt FROM (
          SELECT terminal_at AS decided_at FROM revisions WHERE order_id = ? AND terminal_at IS NOT NULL
          UNION ALL SELECT created_at AS decided_at FROM refund_obligations WHERE order_id = ?)`)
          .bind(order.id, order.id).first<{decidedAt: number | null}>();
        if (terminal?.decidedAt !== null && terminal?.decidedAt !== undefined && terminal.decidedAt + policy.failedContentRetentionMs <= now) {
          await this.requestDeletion({orderId: order.id, scope: "content"}); continue;
        }
      }
      if (order.latestRevisionId !== null) continue;
      const draft = await this.options.ledger.getDraft(order.id); if (!draft?.payload) continue;
      const cutoff = draft.savedAt + policy.draftRetentionMs;
      if (cutoff - policy.draftNoticeMs > now) continue;
      const actionKey = `retention:${order.id}:${draft.version}`;
      await this.options.db.batch([
        this.options.db.prepare(`INSERT OR IGNORE INTO outbox_actions(action_key,order_id,kind,available_at,created_at,updated_at)
          SELECT ?, id, 'notify_retention', ?, ?, ? FROM orders WHERE id = ? AND latest_revision_id IS NULL
          AND EXISTS (SELECT 1 FROM drafts WHERE order_id = ? AND version = ? AND saved_at = ? AND payload_json IS NOT NULL)`)
          .bind(actionKey, now, now, now, order.id, order.id, draft.version, draft.savedAt),
        this.options.db.prepare(`INSERT INTO retention_notices(order_id,draft_version,cutoff_at,created_at,action_key)
          SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM outbox_actions WHERE action_key = ?)
          ON CONFLICT(order_id) DO UPDATE SET draft_version = excluded.draft_version, cutoff_at = excluded.cutoff_at,
            created_at = excluded.created_at, action_key = excluded.action_key WHERE retention_notices.draft_version <> excluded.draft_version`)
          .bind(order.id, draft.version, cutoff, now, actionKey, actionKey),
      ]);
      const notice = await this.options.db.prepare("SELECT created_at AS createdAt, draft_version AS draftVersion FROM retention_notices WHERE order_id = ?")
        .bind(order.id).first<{createdAt: number; draftVersion: number}>();
      if (cutoff <= now) {
        if (notice?.draftVersion === draft.version && notice.createdAt + policy.draftNoticeMs <= now) await this.requestDeletion({orderId: order.id, scope: "draft", expectedDraftVersion: draft.version});
        else await this.alert("retention_overdue");
      }
    }
    await this.options.db.prepare(`INSERT INTO maintenance_progress(job,cursor,next_run_at,completed_at) VALUES ('retention',?,?,?)
      ON CONFLICT(job) DO UPDATE SET cursor = excluded.cursor, next_run_at = excluded.next_run_at, completed_at = excluded.completed_at`)
      .bind(rows.length < limit ? "" : rows.at(-1)!.id, now + policy.reconcileDelayMs, this.now()).run();
    return rows.length;
  }

  /** Reapply out-of-snapshot tombstones only while all customer and production traffic is frozen. */
  async restoreDeletedDataPass(input: {restoreId: string; cursor?: string; limit?: number}): Promise<{status: "complete" | "pending" | "blocked"; cursor?: string; processed: number}> {
    requireReference(input.restoreId, "restore reference"); const limit = input.limit ?? 25;
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    if (!await this.options.ports.isTrafficFrozen()) { await this.alert("restore_blocked"); return {status: "blocked", processed: 0}; }
    const checkpointKey = `restore-checkpoints/${input.restoreId}.json`;
    const checkpoint = await this.options.assets.get(checkpointKey);
    if (checkpoint) {
      try {
        if (checkpoint.size > 4096) throw new Error("invalid_checkpoint");
        const body = await checkpoint.text(); const value = JSON.parse(body) as Record<string, unknown>;
        if (await digest(body) !== checkpoint.customMetadata?.sha256 || value.version !== 1 || value.restoreId !== input.restoreId
          || !Number.isSafeInteger(value.preparedAt) || Number(value.preparedAt) > this.now()) throw new Error("invalid_checkpoint");
      } catch { await this.alert("restore_blocked"); return {status: "blocked", processed: 0}; }
    } else {
      const money = await this.options.ports.reconcileExternalMoneyBeforeRestore();
      if (!money.complete) { await this.alert("restore_blocked"); return {status: "blocked", processed: 0}; }
      await this.options.ports.invalidateRestoredAuthority();
      const body = canonicalJson({version: 1, restoreId: input.restoreId, preparedAt: this.now()});
      await this.options.assets.put(checkpointKey, body, {httpMetadata: {contentType: "application/json", cacheControl: "private, no-store"}, customMetadata: {sha256: await digest(body)}});
    }
    const page = await this.options.assets.list({prefix: "deletion-intents/", limit, ...(input.cursor ? {cursor: input.cursor} : {})});
    let blocked = false; let processed = 0;
    for (const object of page.objects) {
      const tombstone = await this.readTombstone(object.key);
      if (!tombstone) { blocked = true; continue; }
      const order = await this.options.ledger.getOrder(tombstone.orderId);
      if (!order) { blocked = true; continue; }
      const draft = tombstone.scope === "draft" ? await this.options.ledger.getDraft(order.id) : null;
      if (tombstone.scope === "draft" && (order.latestRevisionId !== null || (draft && draft.version > tombstone.draftVersion!))) { processed++; continue; }
      const existing = await this.options.ledger.getDeletion(tombstone.deletionId);
      if (!existing && order.deletionGeneration >= tombstone.generation) { processed++; continue; }
      if (!existing) {
        const accepted = await this.options.ledger.beginDeletion({orderId: order.id, deletionId: tombstone.deletionId, scope: tombstone.scope,
          externalManifestRef: object.key, expectedGeneration: order.deletionGeneration, targetGeneration: tombstone.generation,
          ...(draft ? {expectedDraftVersion: draft.version} : {}), requestedAt: tombstone.createdAt, now: this.now()});
        if (accepted.status === "rejected") { blocked = true; continue; }
      }
      const result = await this.processDeletion(tombstone.deletionId);
      if (result.status !== "completed") blocked = true;
      else processed++;
    }
    if (blocked) { await this.alert("restore_blocked"); return {status: "blocked", processed, ...(input.cursor ? {cursor: input.cursor} : {})}; }
    return {status: page.truncated ? "pending" : "complete", processed, ...(page.truncated ? {cursor: page.cursor} : {})};
  }
}
