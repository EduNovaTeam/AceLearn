/** 服务端整型环境变量：缺失或非法时回退，并钳到 [minimum, maximum]。 */
export function envInt(name: string, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  return Math.max(minimum, Math.min(maximum, value));
}
