/** Count Go's compact JSON representation, including HTML escapes and negative zero. */
export function goJsonBytes(value: unknown): number {
  let negativeZeros = 0;
  const encoded = JSON.stringify(value, (_key, child: unknown) => {
    if (Object.is(child, -0)) negativeZeros++;
    return child;
  });
  const escaped = encoded.replace(
    /[<>&\u2028\u2029]/g,
    (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  return new TextEncoder().encode(escaped).byteLength + negativeZeros;
}
