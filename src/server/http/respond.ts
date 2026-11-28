/**
 * 响应信封：成功 `{"ok": true, ...}`，失败 `{"ok": false, "error": "<中文文案>"}`。
 */
export function ok(body: Record<string, unknown> = {}, init: ResponseInit = {}): Response {
  return json({ ok: true, ...body }, init);
}

export function fail(error: string, status: number, extra: Record<string, unknown> = {}, init: ResponseInit = {}): Response {
  return json({ ok: false, error, ...extra }, { ...init, status });
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { ...init, headers });
}
