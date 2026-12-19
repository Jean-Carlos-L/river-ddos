/**
 * Reemplaza cada secreto presente en `text` por `***`.
 * Los secretos vacíos o no string se ignoran. Se procesan primero los más
 * largos para que un secreto que contiene a otro quede totalmente oculto.
 * No usa expresiones regulares, así que los secretos no necesitan escape.
 *
 * @param {string} text
 * @param {Iterable<string | undefined | null>} [secrets]
 * @returns {string}
 */
export function redact(text, secrets = []) {
  let out = String(text ?? '');
  const list = [...secrets]
    .filter((s) => typeof s === 'string' && s.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of list) {
    out = out.split(secret).join('***');
  }
  return out;
}
