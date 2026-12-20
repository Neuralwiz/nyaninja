const CHAT_IMAGE_LIMIT = 1_200_000;
const CHAT_IMAGE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
/** Journal restore may return assistant text up to 12_000 characters. */
export const HISTORY_CONTENT_LIMIT = 12_000;

export { CHAT_IMAGE, CHAT_IMAGE_LIMIT };

export function validChatImage(value) {
  if (typeof value !== 'string' || value.length > CHAT_IMAGE_LIMIT * 1.4) return false;
  const match = CHAT_IMAGE.exec(value);
  if (!match) return false;
  const bytes = Math.floor(match[2].length * 3 / 4) - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0);
  return bytes > 0 && bytes <= CHAT_IMAGE_LIMIT;
}

export function validHistoryContent(content) {
  if (typeof content === 'string') return content.length <= HISTORY_CONTENT_LIMIT;
  if (!Array.isArray(content) || content.length > 2) return false;
  return content.every(item => item && typeof item === 'object' &&
    ((item.type === 'input_text' && typeof item.text === 'string' && item.text.length <= HISTORY_CONTENT_LIMIT) ||
     (item.type === 'input_image' && validChatImage(item.image_url))));
}

export function chatEvent(controller, type, data, sequence) {
  controller.enqueue(new TextEncoder().encode(
    'id: ' + sequence + '\nevent: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n'
  ));
}

export function chatSseResponse(stream, extraHeaders = {}) {
  return new Response(stream, { status: 200, headers: {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-store, no-transform',
    'connection': 'keep-alive',
    'x-accel-buffering': 'no',
    ...extraHeaders
  }});
}
