/** 记忆流水线的进程内调度器：恢复扫描 + 会话写入后的即时唤醒。 */
import type { Db } from '@/server/db';
import { envInt } from '@/server/config';
import type { SettingsStore } from '@/server/settings';
import { createMemoryCompletion, type MemoryCompletion } from './completion';
import { LOCAL_ROOT_NAMESPACE } from './namespaces';
import { processProfileConsolidation } from './phase2';
import { runPhase1ForUser, scanEligibleSessions } from './phase1';
import { enqueueIfSelectionChanged, listRecoverableJobs } from './jobs';

export class MemoryWorker {
  private timer?: NodeJS.Timeout;
  private scanning = false;
  private running = false;
  private lastWake = 0;
  private readonly completion: MemoryCompletion;

  constructor(private readonly db: Db, private readonly settings: SettingsStore) {
    this.completion = createMemoryCompletion(settings);
  }

  /** 写路径唤醒：节流窗口内重复调用直接跳过（DB 作业仍在）。 */
  wake(): boolean {
    if (!this.settings.get().capabilities.memory) return false;
    const minInterval = envInt('PROFILE_MEMORY_WAKE_MIN_INTERVAL_SECONDS', 60, 1, 3600) * 1000;
    const now = Date.now();
    if (now - this.lastWake < minInterval || this.running) return false;
    this.lastWake = now;
    void this.run();
    return true;
  }

  /** 一次恢复扫描：可恢复作业 + 最近会话，再跑两阶段。 */
  async scan(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      if (!this.settings.get().capabilities.memory) return;
      const jobLimit = envInt('PROFILE_MEMORY_RECOVERY_JOB_LIMIT', 500, 1, 5000);
      const selectionLimit = envInt('PROFILE_MEMORY_PHASE2_INPUT_LIMIT', 32, 1, 500);
      const retentionDays = envInt('PROFILE_MEMORY_RETENTION_DAYS', 365, 0, 3650);
      const hasJobs = listRecoverableJobs(this.db, jobLimit).length > 0;
      const maintenance = enqueueIfSelectionChanged(this.db, LOCAL_ROOT_NAMESPACE, { limit: selectionLimit, retentionDays });
      const eligible = scanEligibleSessions(this.db, LOCAL_ROOT_NAMESPACE, { limit: 1 });
      if (hasJobs || maintenance.outcome === 'enqueued' || eligible.length) await this.run();
    } catch (error) {
      console.warn(`[memory] recovery scan failed: ${(error as Error).message}`);
    } finally {
      this.scanning = false;
    }
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (!this.settings.get().capabilities.memory) return;
      await runPhase1ForUser(this.db, LOCAL_ROOT_NAMESPACE, this.completion);
      await processProfileConsolidation(this.db, LOCAL_ROOT_NAMESPACE, { completion: this.completion });
    } catch (error) {
      console.warn(`[memory] worker failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** 启动恢复扫描器（幂等）；测试可以不启动。 */
  start(): void {
    if (this.timer) return;
    const enabled = !['0', 'false', 'no', 'off'].includes(
      (process.env['PROFILE_MEMORY_RECOVERY_SCANNER_ENABLED'] ?? '1').trim().toLowerCase(),
    );
    if (!enabled) return;
    const interval = envInt('PROFILE_MEMORY_RECOVERY_INTERVAL_SECONDS', 60, 5, 3600) * 1000;
    void this.scan();
    this.timer = setInterval(() => { void this.scan(); }, interval);
    this.timer.unref();
  }

  /** 停止调度器；不打断正在跑的作业，但不留下定时器。 */
  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.scanning = false;
  }
}
