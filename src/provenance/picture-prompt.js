/**
 * A prompt that is only a picture. The person asked for something with it, so it is a prompt of
 * its own: left out, the work it led to would be told as the prompt before it. Only that a
 * picture is there is looked at, never the picture.
 */
export const IMAGE_ONLY_PROMPT = '[image]';

const PICTURE_TYPES = /^(image|input_image|image_url|local_image)$/i;
const isPicture = (p) => PICTURE_TYPES.test(String(p.type ?? '')) || /^image\//.test(String(p.inlineData?.mimeType ?? p.inline_data?.mime_type ?? p.fileData?.mimeType ?? ''));
const isEmptyText = (p) => (p.type === undefined || p.type === 'text' || p.type === 'input_text') && typeof p.text === 'string';

/**
 * Whether the parts of a message are one or more pictures and nothing else that says something.
 * A tool's result can hold a picture too: a message with any other part is not one.
 */
export function isPictureAlone(content) {
  const parts = Array.isArray(content) ? content.filter((p) => p && typeof p === 'object') : [];
  return parts.some(isPicture) && parts.every((p) => isPicture(p) || isEmptyText(p));
}
