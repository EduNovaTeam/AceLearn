/**
 * JSON 请求体：只接受 application/json 或 *+json 媒体类型（跨站 HTML 表单无法发出这类请求），
 * 解析失败或不是对象时返回 null。
 */
export async function readJsonObject(request: Request, maxBytes = 64 * 1024): Promise<Record<string, unknown> | null> {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json' && !/^application\/[a-z0-9.+-]+\+json$/.test(mediaType)) return null;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  let raw: string;
  try { raw = await request.text(); } catch { return null; }
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
