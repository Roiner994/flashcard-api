export async function parseUpload(c, field) {
  let body;
  try { body = await c.req.parseBody(); } catch { return { error: 'bad_upload', status: 400 }; }
  const file = body[field];
  if (!(file instanceof File)) return { error: 'bad_upload', status: 400 };
  if (file.size > 4 * 1024 * 1024) return { error: 'too_large', status: 413 };
  return { file, buffer: Buffer.from(await file.arrayBuffer()), body };
}
