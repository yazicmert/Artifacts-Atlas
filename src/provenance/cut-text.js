/** The first `max` letters of a text, never ending inside one: an emoji is two in JavaScript, and half of one shows as a box. */
export const cutText = (text, max) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
