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
  private running?: Promise<void>;
  private controller?: AbortController;
  private stopped = false;
  private wakeAgain = false;
  private lastWake = 0;
  private readonly completion: MemoryCompletion;

  constructor(private readonly db: Db, private readonly settings: SettingsStore) {
    this.completion = createMemoryCompletion(settings);
  }

  /** 写路径唤醒：节流窗口内重复调用直接跳过（DB 作业仍在）。 */
  wake(): boolean {
    if (this.stopped || !this.settings.get().capabilities.memory) return false;
    if (this.running) {
      this.wakeAgain = true;
      return false;
    }
    const minInterval = envInt('PROFILE_MEMORY_WAKE_MIN_INTERVAL_SECONDS', 60, 1, 3600) * 1000;
    const now = Date.now();
    if (now - this.lastWake < minInterval) return false;
    this.lastWake = now;
    void this.run();
    return true;
  }

  /** 一次恢复扫描：可恢复作业 + 最近会话，再跑两阶段。 */
  async scan(): Promise<void> {
    if (this.stopped || this.scanning || this.running) return;
    this.scanning = true;
    try {
      if (!this.settings.get().capabilities.memory) return;
      const jobLimit = envInt('PROFILE_MEMORY_RECOVERY_JOB_LIMIT', 500, 1, 5000);
      const selectionLimit = envInt('PROFILE_MEMORY_PHASE2_INPUT_LIMIT', 32, 1, 500);
      const retentionDays = envInt('PROFILE_MEMORY_RETENTION_DAYS', 365, 0, 3650);
      this.db.run(`DELETE FROM memory_jobs WHERE kind = 'phase1'
        AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.id = memory_jobs.source_session_id)`);
      const hasJobs = listRecoverableJobs(this.db, jobLimit).length > 0;
      const maintenance = enqueueIfSelectionChanged(this.db, LOCAL_ROOT_NAMESPACE, { limit: selectionLimit, retentionDays });
      if (hasJobs || maintenance.outcome === 'enqueued' || scanEligibleSessions(this.db, LOCAL_ROOT_NAMESPACE, { limit: 1 }).length) {
        await this.run();
      }
    } catch (error) {
      console.warn(`[memory] recovery scan failed: ${(error as Error).message}`);
    } finally {
      this.scanning = false;
    }
  }

  private run(): Promise<void> {
    if (this.running) return this.running;
    this.controller = new AbortController();
    this.running = this.process(this.controller.signal).finally(() => {
      this.running = undefined;
      this.controller = undefined;
    });
    return this.running;
  }

  private async process(signal: AbortSignal): Promise<void> {
    const enabled = () => !signal.aborted && this.settings.get().capabilities.memory;
    try {
      do {
        this.wakeAgain = false;
        if (!enabled()) return;
        if (this.settings.resolve('memoryExtract')) {
          await runPhase1ForUser(this.db, LOCAL_ROOT_NAMESPACE, this.completion, { signal, enabled });
        }
        if (!enabled()) return;
        // 未配置整理模型时不反复创建无法执行的运行记录和大份选择快照。
        if (this.db.get("SELECT 1 FROM memory_jobs WHERE kind = 'phase2' AND user_id = ?", [LOCAL_ROOT_NAMESPACE])
          && this.settings.resolve('memoryConsolidate')) {
          await processProfileConsolidation(this.db, LOCAL_ROOT_NAMESPACE, { completion: this.completion, signal, enabled });
        }
      } while (this.wakeAgain);
    } catch (error) {
      console.warn(`[memory] worker failed: ${(error as Error).message}`);
    }
  }

  /** 启动恢复扫描器（幂等）；测试可以不启动。 */
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    const enabled = !['0', 'false', 'no', 'off'].includes(
      (process.env['PROFILE_MEMORY_RECOVERY_SCANNER_ENABLED'] ?? '1').trim().toLowerCase(),
    );
    if (!enabled) return;
    const interval = envInt('PROFILE_MEMORY_RECOVERY_INTERVAL_SECONDS', 60, 5, 3600) * 1000;
    void this.scan();
    this.timer = setInterval(() => { void this.scan(); }, interval);
    this.timer.unref();
  }

  /** 关闭记忆只暂停本批；扫描器保留，以便重新开启后恢复。 */
  pause(): void {
    this.controller?.abort();
  }

  /** 先让在途任务释放租约和心跳，再允许宿主关闭数据库。 */
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.pause();
    await this.running;
  }
}
