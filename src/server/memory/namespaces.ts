/** 单用户命名空间：沿用 nw-user-<id> / -sess-<sessionId> 口径，本地固定用户 id 为 1。 */
export const LOCAL_USER_ID = 1;
export const LOCAL_ROOT_NAMESPACE = 'nw-user-1';

export function profileUserId(userId: number): string {
  return `nw-user-${Math.trunc(userId)}`;
}

export function profileSessionId(userId: number, chatSessionId: number | string): string {
  return `${profileUserId(userId)}-sess-${chatSessionId}`;
}

export function canonicalProfileUserId(value: string): string {
  const text = String(value ?? '').trim();
  const index = text.indexOf('-sess-');
  return index === -1 ? text : text.slice(0, index);
}

export function sessionProfileUserId(root: string, chatSessionId: number | string): string {
  return `${canonicalProfileUserId(root)}-sess-${chatSessionId}`;
}

export function numericUserId(profileUserIdValue: string): number {
  const match = /^nw-user-(\d+)$/.exec(canonicalProfileUserId(profileUserIdValue));
  if (!match) return 0;
  const parsed = Number.parseInt(match[1] ?? '', 10);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

export function isRootProfileNamespace(value: string): boolean {
  const text = String(value ?? '');
  return text.length > 0 && !text.includes('-sess-');
}
